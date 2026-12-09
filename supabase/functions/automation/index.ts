// Automated sign-in, data removal and deletion.
//
// User actions (signed in):
//   approve       { account_id, action, typed_confirmation?, unattended? }  explicit per-site confirmation
//   revoke        { approval_id }
//   start         { account_id }                    watched run now
//   final_ok      { run_item_id }                   the user approves the site's final "Delete" button
//   stop          { run_item_id }
//   resolve       { account_id, outcome: 'done'|'deactivated'|'not_possible'|'queued', note? }  after guided steps
// Runner callbacks (header x-runner-secret = RUNNER_SECRET):
//   runner_job    { run_item_id }  -> steps, site, username, password (decrypted for this run only)
//   runner_update { run_item_id, status?, current_step?, needs_you_reason?, live_view_url?, browser_session_id?, evidence? }
//   runner_poll   { run_item_id }  -> { status }  (sees Stop and final OK)
//   runner_finish { run_item_id, outcome: 'done'|'deactivated'|'failed', error?, evidence? }
import { adminClient, HttpError, requireUser, serve, str, uuid } from "../_shared/auth.ts";
import { ACTION_WORDS, newPassword, queueAutomation, type AutoAction } from "../_shared/automation.ts";
import { credentialPurpose, decryptFor, encryptFor, fingerprint, userKeys } from "../_shared/vault.ts";
import { logEvent } from "../_shared/events.ts";
import { notify } from "../_shared/notify.ts";
import { strength } from "../_shared/strength.ts";

const ACTIONS: AutoAction[] = ["remove_data", "export_data", "change_password", "delete_account"];

function runnerOk(req: Request): boolean {
  const s = Deno.env.get("RUNNER_SECRET");
  const got = req.headers.get("x-runner-secret") ?? "";
  if (!s || got.length !== s.length) return false;
  let r = 0;
  for (let i = 0; i < s.length; i++) r |= s.charCodeAt(i) ^ got.charCodeAt(i);
  return r === 0;
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

serve(async (req, body) => {
  const action = String(body.action ?? "");

  // ------------------------------------------------------------ runner callbacks
  if (action.startsWith("runner_")) {
    if (!runnerOk(req)) throw new HttpError(401, "Not allowed");
    const admin = adminClient();
    const id = uuid(body.run_item_id, "run item");
    const { data: item } = await admin.from("run_items").select("*, accounts(id, site_name, domain, url, username, user_id), recipes(steps, checksum, domain)").eq("id", id).maybeSingle();
    if (!item) throw new HttpError(404, "Run not found");
    // deno-lint-ignore no-explicit-any
    const acc = (item as any).accounts;
    // deno-lint-ignore no-explicit-any
    const recipe = (item as any).recipes;

    if (action === "runner_poll") return { status: item.status };

    if (action === "runner_job") {
      // fetched once at the start and again inside each step (never stored by the runner)
      if (!["queued", "running", "needs_you", "waiting_final_ok"].includes(item.status)) throw new HttpError(409, `Run is ${item.status}`);
      const keys = await userKeys(admin, item.user_id);
      const { data: cred } = await admin.from("credentials").select("password_ciphertext, pending_password_ciphertext").eq("account_id", acc.id).maybeSingle();
      if (!cred) throw new HttpError(404, "No saved password");
      const password = await decryptFor(keys, cred.password_ciphertext, credentialPurpose(acc.id));
      let new_password: string | undefined;
      if (item.action === "change_password" && item.status !== "queued" && cred.pending_password_ciphertext) {
        new_password = await decryptFor(keys, cred.pending_password_ciphertext, `pending:${acc.id}`);
      } else if (item.action === "change_password") {
        new_password = newPassword();
        await admin.from("credentials").update({ pending_password_ciphertext: await encryptFor(keys, new_password, `pending:${acc.id}`) }).eq("account_id", acc.id);
      }
      const { data: appr } = item.approval_id ? await admin.from("approvals").select("unattended").eq("id", item.approval_id).maybeSingle() : { data: null };
      if (item.status === "queued") {
        await admin.from("run_items").update({ status: "running", started_at: new Date().toISOString() }).eq("id", id);
        await logEvent(admin, item.user_id, acc.id, "vault_read", `DeleteMe used your saved password to sign in to ${acc.site_name}`, { run_item_id: id });
      }
      return {
        action: item.action,
        site: { name: acc.site_name, domain: acc.domain, url: acc.url },
        allowed_domain: acc.domain, // the runner refuses to type the password on any other domain
        username: acc.username,
        password,
        new_password,
        steps: recipe?.steps ?? [],
        unattended_final_ok: Boolean(appr?.unattended),
      };
    }

    if (action === "runner_update") {
      const patch: Record<string, unknown> = {};
      for (const k of ["status", "current_step", "needs_you_reason", "live_view_url", "browser_session_id"]) {
        if (typeof body[k] === "string") patch[k] = String(body[k]).slice(0, 2000);
      }
      if (patch.status && !["running", "needs_you", "waiting_final_ok"].includes(String(patch.status))) delete patch.status;
      if (body.evidence) patch.evidence = [...(item.evidence ?? []), body.evidence];
      await admin.from("run_items").update(patch).eq("id", id);
      if (patch.status === "needs_you" || patch.status === "waiting_final_ok") {
        const why = patch.status === "waiting_final_ok"
          ? `DeleteMe is at ${acc.site_name}'s final delete button and waiting for your OK.`
          : patch.needs_you_reason === "mfa" ? `${acc.site_name} is asking for a sign-in code. Open the live view and enter it.`
          : patch.needs_you_reason === "captcha" ? `${acc.site_name} is showing a CAPTCHA. Open the live view and solve it.`
          : `${acc.site_name} needs you to continue.`;
        await admin.from("accounts").update({ status: "needs_you", status_reason: why }).eq("id", acc.id);
        await notify(admin, item.user_id, { kind: "needs_you", title: `${acc.site_name} needs you now`, body: `${why} DeleteMe waits 30 minutes.`, link: `/accounts/${acc.id}`, urgent: true });
      } else if (patch.status === "running") {
        await admin.from("accounts").update({ status: "in_progress", status_reason: null }).eq("id", acc.id);
      }
      if (patch.current_step) await logEvent(admin, item.user_id, acc.id, "run_step", String(patch.current_step), { run_item_id: id });
      return { ok: true };
    }

    if (action === "runner_finish") {
      const outcome = String(body.outcome);
      if (!["done", "deactivated", "failed"].includes(outcome)) throw new HttpError(400, "Bad outcome");
      const evidence = body.evidence ? [...(item.evidence ?? []), body.evidence] : item.evidence;
      const error = typeof body.error === "string" ? body.error.slice(0, 2000) : null;
      await admin.from("run_items").update({ status: outcome === "failed" ? "failed" : "done", error, evidence, finished_at: new Date().toISOString() }).eq("id", id);
      if (item.approval_id && outcome !== "failed") await admin.from("approvals").update({ used_at: new Date().toISOString() }).eq("id", item.approval_id);
      if (item.recipe_id) {
        await admin.from("recipes").update(outcome === "failed"
          ? { last_failure_at: new Date().toISOString(), failure_note: error }
          : { last_success_at: new Date().toISOString() }).eq("id", item.recipe_id);
      }
      if (item.action === "change_password") {
        const { data: cred } = await admin.from("credentials").select("pending_password_ciphertext").eq("account_id", acc.id).maybeSingle();
        if (outcome !== "failed" && cred?.pending_password_ciphertext) {
          const keys = await userKeys(admin, item.user_id);
          const pw = await decryptFor(keys, cred.pending_password_ciphertext, `pending:${acc.id}`);
          await admin.from("credentials").update({
            password_ciphertext: await encryptFor(keys, pw, credentialPurpose(acc.id)),
            fingerprint: await fingerprint(keys, pw),
            pending_password_ciphertext: null,
            updated_at: new Date().toISOString(),
          }).eq("account_id", acc.id);
          await admin.from("accounts").update({ compromised: false, compromised_count: 0, weak: strength(pw).score <= 1, strength: strength(pw).score, password_checked_at: new Date().toISOString() }).eq("id", acc.id);
          await admin.rpc("refresh_reuse", { p_user: item.user_id });
        } else if (outcome === "failed" && cred?.pending_password_ciphertext) {
          // keep the pending password visible to the user in case the site did change it
          await logEvent(admin, item.user_id, acc.id, "rotation_uncertain", "The password change may not have finished. The new password is kept as 'pending' on this account until you check.");
        }
      }
      const newStatus = outcome === "failed" ? "failed"
        : item.action === "delete_account" ? (outcome === "deactivated" ? "deactivated" : "done")
        : "done";
      await admin.from("accounts").update({
        status: newStatus,
        status_reason: outcome === "failed" ? `${error ?? "The automated run failed"}. Guided steps are ready instead.` : null,
        done_at: newStatus === "done" ? new Date().toISOString() : null,
      }).eq("id", acc.id);
      const w = ACTION_WORDS[item.action as AutoAction];
      await logEvent(admin, item.user_id, acc.id, "run_finished", outcome === "failed" ? `Couldn't ${w} ${acc.site_name}: ${error ?? "unknown error"}` : `Finished: ${w} ${acc.site_name}${outcome === "deactivated" ? " (the site only deactivates accounts)" : ""}`, { run_item_id: id });
      await notify(admin, item.user_id, {
        kind: "run_report",
        title: outcome === "failed" ? `${acc.site_name}: automated run didn't finish` : `${acc.site_name}: done`,
        body: outcome === "failed" ? `${error ?? "Something went wrong"}. Guided steps are ready on the account's page.` : `DeleteMe finished: ${w} ${acc.site_name}.`,
        link: `/accounts/${acc.id}`,
      });
      return { ok: true };
    }
    throw new HttpError(400, "Unknown runner action");
  }

  // ------------------------------------------------------------ user actions
  const caller = await requireUser(req);
  const { admin, user } = caller;

  if (action === "approve") {
    const accountId = uuid(body.account_id, "account");
    const act = String(body.action_type ?? body.what ?? "") as AutoAction;
    if (!ACTIONS.includes(act)) throw new HttpError(400, "Unknown action to approve");
    const { data: acc } = await caller.db.from("accounts").select("id, site_name, domain").eq("id", accountId).maybeSingle();
    if (!acc) throw new HttpError(404, "Account not found");
    const typed = typeof body.typed_confirmation === "string" ? body.typed_confirmation : "";
    if (act === "delete_account" && norm(typed) !== norm(acc.site_name)) {
      throw new HttpError(400, `Type the site's name exactly ("${acc.site_name}") to confirm deletion`);
    }
    const unattended = Boolean(body.unattended);
    const { data: recipe } = await admin.from("recipes").select("checksum, last_success_at").eq("domain", acc.domain).eq("action", act).eq("status", "active")
      .order("version", { ascending: false }).limit(1).maybeSingle();
    if (unattended) {
      if (act === "delete_account") {
        const { data: ok } = await admin.rpc("has_feature", { p_user: user.id, p_feature: "unattended_deletions" });
        if (!ok) throw new HttpError(403, "Pre-approved deletions are part of the Pro plan");
      }
      if (!recipe?.last_success_at) throw new HttpError(400, "DeleteMe's steps for this site haven't completed a watched run yet, so this one must be watched");
    }
    await admin.from("approvals").update({ revoked_at: new Date().toISOString() }).eq("user_id", user.id).eq("account_id", accountId).eq("action", act).is("used_at", null).is("revoked_at", null);
    const { data: ap, error } = await admin.from("approvals").insert({
      user_id: user.id, account_id: accountId, action: act, typed_confirmation: typed || null, unattended,
      recipe_checksum: recipe?.checksum ?? null,
    }).select("id, expires_at").single();
    if (error) throw error;
    await logEvent(admin, user.id, accountId, "approved", `You approved: ${ACTION_WORDS[act]} ${acc.site_name}${unattended ? " (may run without you, until " + new Date(ap.expires_at).toDateString() + ")" : ""}`);
    return ap;
  }

  if (action === "revoke") {
    const id = uuid(body.approval_id, "approval");
    await caller.db.from("approvals").update({ revoked_at: new Date().toISOString() }).eq("id", id);
    return { ok: true };
  }

  if (action === "start") {
    const accountId = uuid(body.account_id, "account");
    const { data: acc } = await caller.db.from("accounts").select("id").eq("id", accountId).maybeSingle();
    if (!acc) throw new HttpError(404, "Account not found");
    return await queueAutomation(admin, user.id, accountId, { unattended: false });
  }

  if (action === "final_ok" || action === "stop") {
    const id = uuid(body.run_item_id, "run");
    const { data: item } = await caller.db.from("run_items").select("id, status, account_id").eq("id", id).maybeSingle();
    if (!item) throw new HttpError(404, "Run not found");
    if (action === "final_ok") {
      if (item.status !== "waiting_final_ok") throw new HttpError(409, "This run isn't waiting for your OK");
      await admin.from("run_items").update({ status: "running", current_step: "You approved the final step" }).eq("id", id);
      await logEvent(admin, user.id, item.account_id, "final_ok", "You approved the final delete step");
    } else {
      if (!["queued", "running", "needs_you", "waiting_final_ok"].includes(item.status)) return { ok: true };
      await admin.from("run_items").update({ status: "stopped", finished_at: new Date().toISOString() }).eq("id", id);
      await admin.from("accounts").update({ status: "reviewed", status_reason: "You stopped the run" }).eq("id", item.account_id);
      await logEvent(admin, user.id, item.account_id, "stopped", "You stopped the run");
    }
    return { ok: true };
  }

  if (action === "resolve") {
    const accountId = uuid(body.account_id, "account");
    const outcome = str(body.outcome, "Outcome", 20);
    if (!["done", "deactivated", "not_possible", "queued", "reviewed"].includes(outcome)) throw new HttpError(400, "Unknown outcome");
    const { data: acc } = await caller.db.from("accounts").select("id, site_name").eq("id", accountId).maybeSingle();
    if (!acc) throw new HttpError(404, "Account not found");
    await admin.from("accounts").update({
      status: outcome, status_reason: typeof body.note === "string" ? body.note.slice(0, 500) : null,
      done_at: outcome === "done" ? new Date().toISOString() : null,
    }).eq("id", accountId);
    await admin.from("run_items").update({ status: "done", finished_at: new Date().toISOString() }).eq("account_id", accountId).eq("status", "needs_you").eq("tier", "assisted");
    await logEvent(admin, user.id, accountId, "resolved", `You marked ${acc.site_name} as ${outcome.replace("_", " ")}`);
    return { ok: true };
  }

  throw new HttpError(400, "Unknown action");
});
