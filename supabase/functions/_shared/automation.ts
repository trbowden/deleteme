// Automated sign-in runs: checks before anything starts, and the hand-off to the runner
// (a Cloudflare Worker using Browser Run; see runner/). Nothing destructive runs without a
// valid approval for that exact site, action and recipe version.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { notify } from "./notify.ts";
import { logEvent } from "./events.ts";
import { workDomain } from "./browser-agent.ts";

export type AutoAction = "remove_data" | "export_data" | "change_password" | "delete_account";

export const ACTION_FOR_CHOICE: Record<string, AutoAction | undefined> = {
  delete: "delete_account",
  remove_data: "remove_data",
  keep_secure: "change_password",
};

export const ACTION_WORDS: Record<AutoAction, string> = {
  remove_data: "remove your personal data from",
  export_data: "download your data from",
  change_password: "change the password on",
  delete_account: "delete your account on",
};

export interface QueueResult {
  ok: boolean;
  run_item_id?: string;
  tier?: "automated" | "assisted" | "letter";
  reason?: string;
}

export async function monthlyRunsLeft(admin: SupabaseClient, userId: string): Promise<number> {
  const { data: on } = await admin.rpc("has_feature", { p_user: userId, p_feature: "automation_runs" });
  if (!on) return 0;
  const { data: lim } = await admin.rpc("feature_limit", { p_user: userId, p_feature: "automation_runs" });
  if (lim == null) return Infinity;
  const start = new Date();
  start.setUTCDate(1);
  start.setUTCHours(0, 0, 0, 0);
  const { count } = await admin.from("run_items").select("id", { count: "exact", head: true })
    .eq("user_id", userId).eq("tier", "automated").gte("queued_at", start.toISOString());
  return Math.max(0, Number(lim) - (count ?? 0));
}

async function needsYou(admin: SupabaseClient, userId: string, account: { id: string; site_name: string }, reason: string, text: string, runId?: string, tier: "automated" | "assisted" = "assisted", action = "delete_account"): Promise<QueueResult> {
  const { data: item } = await admin.from("run_items").insert({
    run_id: runId ?? null, user_id: userId, account_id: account.id, action, tier, status: "needs_you", needs_you_reason: reason,
  }).select("id").single();
  await admin.from("accounts").update({ status: "needs_you", status_reason: text }).eq("id", account.id);
  await notify(admin, userId, { kind: "needs_you", title: `${account.site_name} needs you`, body: text, link: `/accounts/${account.id}`, urgent: reason !== "assisted" });
  return { ok: false, run_item_id: item?.id, tier, reason: `${account.site_name}: ${text}` };
}

export async function queueAutomation(
  admin: SupabaseClient,
  userId: string,
  accountId: string,
  opts: { runId?: string; unattended: boolean; delaySeconds?: number },
): Promise<QueueResult> {
  const { data: account } = await admin.from("accounts").select("id, site_name, domain, chosen_action, unattended_ok, has_password")
    .eq("id", accountId).eq("user_id", userId).maybeSingle();
  if (!account) return { ok: false, reason: "Account not found" };
  const action = ACTION_FOR_CHOICE[account.chosen_action];
  if (!action) return { ok: false, reason: `${account.site_name}: choose an action first` };
  if (action === "change_password") {
    const { data: rot } = await admin.rpc("has_feature", { p_user: userId, p_feature: "password_rotation" });
    if (!rot) return { ok: false, reason: `${account.site_name}: password rotation isn't in your plan` };
  }

  const { data: recipe } = await admin.from("recipes").select("id, checksum").eq("domain", account.domain).eq("action", action).eq("status", "active")
    .order("version", { ascending: false }).limit(1).maybeSingle();
  // No recipe yet (or the last one broke): Claude can find the way in a watched run, and that run
  // becomes the site's recipe. Claude runs are never unattended.
  let mode: "recipe" | "claude" = "recipe";
  if (!recipe) {
    if (!(await claudeAllowed(admin, userId))) {
      return needsYou(admin, userId, account, "assisted",
        `BEraced can't do this automatically yet. Guided steps and a direct link are ready for you.`, opts.runId, "assisted", action);
    }
    if (opts.unattended) {
      return needsYou(admin, userId, account, "watch",
        `BEraced hasn't done ${account.site_name} before, so the first run needs you to watch. Start it from ${account.site_name}'s page when you're ready.`, opts.runId, "automated", action);
    }
    mode = "claude";
  }
  if (!account.has_password) {
    return needsYou(admin, userId, account, "password", "Add the password for this account so BEraced can sign in.", opts.runId, "automated", action);
  }
  if ((await monthlyRunsLeft(admin, userId)) <= 0) {
    return needsYou(admin, userId, account, "quota", "You've used this month's automated runs. Upgrade or use the guided steps.", opts.runId, "assisted", action);
  }

  const { data: approval } = await admin.from("approvals").select("id, unattended, recipe_checksum")
    .eq("user_id", userId).eq("account_id", accountId).eq("action", action).is("used_at", null).is("revoked_at", null)
    .gt("expires_at", new Date().toISOString()).order("approved_at", { ascending: false }).limit(1).maybeSingle();
  if (!approval) {
    return needsYou(admin, userId, account, "approval", `Confirm that BEraced may ${ACTION_WORDS[action]} ${account.site_name}.`, opts.runId, "automated", action);
  }
  if ((approval.recipe_checksum ?? null) !== (recipe?.checksum ?? null)) {
    return needsYou(admin, userId, account, "approval", `BEraced's steps for ${account.site_name} changed since you approved. Please confirm again.`, opts.runId, "automated", action);
  }
  if (opts.unattended) {
    const unattendedAllowed = action === "delete_account"
      ? approval.unattended && (await admin.rpc("has_feature", { p_user: userId, p_feature: "unattended_deletions" })).data
      : approval.unattended || account.unattended_ok;
    if (!unattendedAllowed) {
      return needsYou(admin, userId, account, "watch", `This run needs you to watch it. Start it from ${account.site_name}'s page when you're ready.`, opts.runId, "automated", action);
    }
  }

  const { data: item, error } = await admin.from("run_items").insert({
    run_id: opts.runId ?? null, user_id: userId, account_id: accountId, action, tier: "automated",
    recipe_id: recipe?.id ?? null, approval_id: approval.id, status: "queued", mode,
  }).select("id").single();
  if (error) throw error;
  await admin.from("accounts").update({ status: "in_progress", status_reason: null }).eq("id", accountId);
  await logEvent(admin, userId, accountId, "run_queued", `Queued: ${ACTION_WORDS[action]} ${account.site_name}${opts.unattended ? " (pre-approved)" : ""}${mode === "claude" ? " (BEraced's assistant finds the way; you watch and OK the final click)" : ""}`, { run_item_id: item.id });
  const dispatched = await dispatchToRunner(item.id, opts.delaySeconds ?? 0, !opts.unattended);
  if (!dispatched) {
    await admin.from("run_items").update({ status: "failed", error: "The automation service isn't set up yet", finished_at: new Date().toISOString() }).eq("id", item.id);
    await admin.from("accounts").update({ status: "failed", status_reason: "The automation service isn't set up yet" }).eq("id", accountId);
    return { ok: false, run_item_id: item.id, tier: "automated", reason: `${account.site_name}: the automation service isn't set up yet` };
  }
  return { ok: true, run_item_id: item.id, tier: "automated" };
}

/**
 * A sign-in check: the robot signs in, looks through the account's settings and reports what
 * BEraced could do there. It changes nothing, so it may run without the user watching (Tim,
 * 2026-12-11). Built in, no Claude (Tim, 2026-12-12): the runner's toolbox finds the sign-in form
 * (runner/src/signin.ts); with teach, the user shows the way once in the live view. Needs a saved
 * password and automated runs in the plan; built-in checks don't count against the monthly runs.
 */
export async function startSignInCheck(admin: SupabaseClient, userId: string, accountId: string, opts: { delaySeconds?: number; watched?: boolean; teach?: boolean } = {}): Promise<QueueResult> {
  const { data: account } = await admin.from("accounts").select("id, site_name, domain, has_password, status, site_check")
    .eq("id", accountId).eq("user_id", userId).maybeSingle();
  if (!account) return { ok: false, reason: "Account not found" };
  if (!account.has_password) {
    await admin.from("accounts").update({ sign_in_check_due: false }).eq("id", accountId);
    return { ok: false, reason: `${account.site_name}: BEraced has no saved password to sign in with` };
  }
  const verdict = (account.site_check as { verdict?: string } | null)?.verdict;
  if (verdict && !["up", "moved"].includes(verdict)) {
    await admin.from("accounts").update({ sign_in_check_due: false }).eq("id", accountId);
    return { ok: false, reason: `${account.site_name}: the site isn't in a state to sign in to` };
  }
  // switched off in Admin: keep the queue, start nothing
  if (!(await checksAllowed(admin, userId))) return { ok: false, reason: "Sign-in checks are switched off for now" };
  await admin.from("accounts").update({ sign_in_check_due: false }).eq("id", accountId);
  const { data: inPlan } = await admin.rpc("has_feature", { p_user: userId, p_feature: "automation_runs" });
  if (!inPlan) return { ok: false, reason: "Automated runs aren't in your plan" };
  const { data: busy } = await admin.from("run_items").select("id").eq("account_id", accountId)
    .in("status", ["queued", "running", "needs_you", "waiting_final_ok"]).eq("tier", "automated").limit(1);
  if (busy?.length) return { ok: false, reason: `${account.site_name}: the robot is already working on this account` };
  // a sign-in recipe BEraced already learned for this site (built-in or taught), if any
  const domain = workDomain(account.domain, account.site_check as { verdict?: string; moved_to?: string } | null, await followMovedSites(admin));
  const { data: recipe } = opts.teach ? { data: null } : await admin.from("recipes").select("id").eq("domain", domain).eq("action", "sign_in_check")
    .eq("status", "active").order("version", { ascending: false }).limit(1).maybeSingle();
  const { data: item, error } = await admin.from("run_items").insert({
    user_id: userId, account_id: accountId, action: "sign_in_check", tier: "automated", status: "queued",
    mode: opts.teach ? "teach" : "builtin", recipe_id: recipe?.id ?? null,
  }).select("id").single();
  if (error) throw error;
  await logEvent(admin, userId, accountId, "run_queued", opts.teach
    ? `You're showing BEraced how to sign in to ${account.site_name}`
    : `BEraced is signing in to ${account.site_name} to see what it can do there (it changes nothing)`, { run_item_id: item.id });
  if (!(await dispatchToRunner(item.id, opts.delaySeconds ?? 0, opts.watched ?? Boolean(opts.teach)))) {
    await admin.from("run_items").update({ status: "failed", error: "The automation service isn't set up yet", finished_at: new Date().toISOString() }).eq("id", item.id);
    return { ok: false, run_item_id: item.id, reason: "The automation service isn't set up yet" };
  }
  return { ok: true, run_item_id: item.id, tier: "automated" };
}

/**
 * Whether this user may start built-in sign-in checks (no Claude): app_settings.sign_in_checks,
 * 'users' (default), 'admins' or 'off'.
 */
export async function checksAllowed(admin: SupabaseClient, userId: string): Promise<boolean> {
  const { data } = await admin.from("app_settings").select("value").eq("key", "sign_in_checks").maybeSingle();
  const v = data?.value ?? "users";
  if (v === "users") return true;
  if (v !== "admins") return false;
  const { data: p } = await admin.from("profiles").select("is_admin").eq("id", userId).maybeSingle();
  return Boolean(p?.is_admin);
}

/** Whether runs follow a moved site to its new address (app_settings.follow_moved_sites, default on). */
export async function followMovedSites(admin: SupabaseClient): Promise<boolean> {
  const { data } = await admin.from("app_settings").select("value").eq("key", "follow_moved_sites").maybeSingle();
  return data?.value !== false;
}

/**
 * Whether this user may start Claude-guided runs: the Claude key is set and the admin setting
 * app_settings.ai_runs allows it ('users' = everyone, 'admins' = admins only, 'off').
 */
export async function claudeAllowed(admin: SupabaseClient, userId: string): Promise<boolean> {
  if (!Deno.env.get("ANTHROPIC_API_KEY")) return false;
  const { data } = await admin.from("app_settings").select("value").eq("key", "ai_runs").maybeSingle();
  const v = data?.value ?? "users";
  if (v === "users") return true;
  if (v !== "admins") return false;
  const { data: p } = await admin.from("profiles").select("is_admin").eq("id", userId).maybeSingle();
  return Boolean(p?.is_admin);
}

/** Tells the runner Worker to start. Signed with RUNNER_SECRET (HMAC-SHA256 over the body). */
export async function dispatchToRunner(runItemId: string, delaySeconds: number, watched: boolean): Promise<boolean> {
  const url = Deno.env.get("RUNNER_URL");
  const secret = Deno.env.get("RUNNER_SECRET");
  if (!url || !secret) return false;
  const body = JSON.stringify({ run_item_id: runItemId, delay_seconds: delaySeconds, watched, at: Date.now() });
  const res = await fetch(`${url.replace(/\/$/, "")}/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-signature": await hmacHex(secret, body) },
    body,
  });
  if (!res.ok) console.error("runner start", res.status, await res.text());
  return res.ok;
}

export async function hmacHex(secret: string, body: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(body)));
  return Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A long random password for rotations: 24 characters from letters, digits and safe symbols. */
export function newPassword(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#%^*-_=+";
  const bytes = crypto.getRandomValues(new Uint8Array(48));
  let out = "";
  for (const b of bytes) {
    if (b < 256 - (256 % chars.length)) out += chars[b % chars.length];
    if (out.length === 24) break;
  }
  return out.length === 24 ? out : newPassword();
}
