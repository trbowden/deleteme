// Vault: everything that touches stored passwords or the user's secrets.
//   import          { google_account_id, logins: CsvLogin[] }   -> summary
//   reveal          { account_id }                                -> { password }   (logged)
//   manager_export  { account_ids }                               -> { logins }     changed passwords for the user's password manager (logged)
//   set_password    { account_id, password }
//   add_account     { site, url?, username, password?, google_account_id? }
//   save_hibp_key   { key | null }
//   check_now       { account_ids? }                              -> password checks now (small batches)
//   test_push       {}                                            -> a test desktop notification to each of your devices
//   delete_my_data  { confirm: "DELETE" }                         -> deletes the login and everything
// Storing or reading passwords needs two-step sign-in (aal2).
import { HttpError, requireUser, serve, str, uuid } from "../_shared/auth.ts";
import { credentialPurpose, decryptFor, encryptFor, fingerprint, userKeys, type UserKeys } from "../_shared/vault.ts";
import { registrableDomain, siteNameFor } from "../_shared/sites.ts";
import { strength } from "../_shared/strength.ts";
import { checkPasswords } from "../_shared/checks.ts";
import { logEvent } from "../_shared/events.ts";
import { stripe } from "../_shared/stripe.ts";
import { pushTo } from "../_shared/notify.ts";
import type { CsvLogin } from "../_shared/csv.ts";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

const MAX_LOGINS = 3000;

function chunks<T>(a: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n));
  return out;
}

async function storePassword(admin: SupabaseClient, keys: UserKeys, accountId: string, password: string) {
  const s = strength(password);
  const { error } = await admin.from("credentials").upsert({
    account_id: accountId,
    user_id: keys.userId,
    password_ciphertext: await encryptFor(keys, password, credentialPurpose(accountId)),
    fingerprint: await fingerprint(keys, password),
    key_version: keys.version,
    updated_at: new Date().toISOString(),
  });
  if (error) throw error;
  await admin.from("accounts").update({
    has_password: true,
    weak: s.score <= 1,
    strength: s.score,
    password_checked_at: null, // the jobs tick (or check_now) runs the leak check
  }).eq("id", accountId);
}

serve(async (req, body) => {
  const action = String(body.action ?? "");

  if (action === "test_push") {
    // no password involved, so no two-step needed
    const { admin, user } = await requireUser(req);
    return await pushTo(admin, user.id, {
      kind: "test", title: "Test from BEraced", body: "Desktop notifications work on this device. You'll get alerts like this when a password leaks or a run needs you.", link: "/settings",
    });
  }

  if (action === "delete_my_data") {
    const caller = await requireUser(req);
    if (body.confirm !== "DELETE") throw new HttpError(400, 'Type DELETE to confirm');
    const { data: sub } = await caller.admin.from("subscriptions").select("stripe_subscription_id").eq("user_id", caller.user.id).maybeSingle();
    if (sub?.stripe_subscription_id) {
      try {
        await stripe("DELETE", `subscriptions/${sub.stripe_subscription_id}`);
      } catch (e) {
        console.error("cancel subscription", e);
      }
    }
    const { error } = await caller.admin.auth.admin.deleteUser(caller.user.id);
    if (error) throw error;
    return { ok: true };
  }

  const caller = await requireUser(req, { aal2: true });
  const { admin, user } = caller;

  if (action === "import") {
    const gaId = uuid(body.google_account_id, "Google account");
    const { data: ga } = await caller.db.from("google_accounts").select("id, label").eq("id", gaId).maybeSingle();
    if (!ga) throw new HttpError(404, "Google account not found");
    if (!(await admin.rpc("email_account_in_plan", { p_id: gaId })).data) throw new HttpError(402, "This email address is over your plan's limit. Upgrade your plan to use it.");
    const logins = (Array.isArray(body.logins) ? body.logins : []) as CsvLogin[];
    if (!logins.length) throw new HttpError(400, "No logins in the file");
    if (logins.length > MAX_LOGINS) throw new HttpError(400, `At most ${MAX_LOGINS} logins per file`);

    // one item per site + username; the last row wins
    const byKey = new Map<string, CsvLogin & { domain: string }>();
    for (const l of logins) {
      if (typeof l?.url !== "string" || typeof l?.password !== "string") continue;
      const domain = registrableDomain(l.url);
      if (!domain) continue;
      const username = String(l.username ?? "").trim().slice(0, 320);
      byKey.set(`${domain}\u0000${username.toLowerCase()}`, { ...l, username, domain });
    }

    const { data: existing } = await admin.from("accounts").select("id, domain, username").eq("user_id", user.id);
    const have = new Map((existing ?? []).map((a) => [`${a.domain}\u0000${a.username.toLowerCase()}`, a.id as string]));
    const { data: limit } = await admin.rpc("feature_limit", { p_user: user.id, p_feature: "inventory_items" });
    const room = limit == null ? Infinity : Math.max(0, Number(limit) - (existing?.length ?? 0));

    // new items, up to the plan limit, inserted in batches
    const fresh = [...byKey.entries()].filter(([k]) => !have.has(k));
    const overLimit = Math.max(0, fresh.length - (Number.isFinite(room) ? room : fresh.length));
    const toAdd = fresh.slice(0, fresh.length - overLimit);
    for (const part of chunks(toAdd, 200)) {
      const { data: rows, error } = await admin.from("accounts").insert(part.map(([, l]) => ({
        user_id: user.id,
        site_name: siteNameFor(l.domain, l.name).slice(0, 200),
        domain: l.domain,
        url: l.url.slice(0, 2000),
        username: l.username,
      }))).select("id, domain, username");
      if (error) throw new HttpError(400, error.message);
      for (const r of rows ?? []) have.set(`${r.domain}\u0000${r.username.toLowerCase()}`, r.id as string);
    }
    const added = toAdd.length;
    const updated = byKey.size - fresh.length;

    // passwords: encrypt in memory, then write in batches
    const keys = await userKeys(admin, user.id);
    const creds: Record<string, unknown>[] = [];
    const stats: { id: string; weak: boolean; strength: number }[] = [];
    const sources: Record<string, unknown>[] = [];
    for (const [k, l] of byKey) {
      const id = have.get(k);
      if (!id) continue;
      sources.push({ account_id: id, google_account_id: gaId, user_id: user.id, source: "csv" });
      if (!l.password) continue;
      const s = strength(l.password);
      creds.push({
        account_id: id,
        user_id: user.id,
        password_ciphertext: await encryptFor(keys, l.password, credentialPurpose(id)),
        fingerprint: await fingerprint(keys, l.password),
        key_version: keys.version,
        updated_at: new Date().toISOString(),
      });
      stats.push({ id, weak: s.score <= 1, strength: s.score });
    }
    for (const part of chunks(creds, 200)) {
      const { error } = await admin.from("credentials").upsert(part);
      if (error) throw error;
    }
    for (const part of chunks(stats, 500)) {
      const { error } = await admin.rpc("apply_password_stats", { p_user: user.id, p_rows: part });
      if (error) throw error;
    }
    for (const part of chunks(sources, 500)) {
      const { error } = await admin.from("account_sources").upsert(part, { onConflict: "account_id,google_account_id", ignoreDuplicates: true });
      if (error) throw error;
    }
    await admin.rpc("refresh_reuse", { p_user: user.id });
    const checks = await checkPasswords(admin, user.id, 45_000);
    const summary = { rows: logins.length, items: byKey.size, added, updated, over_limit: overLimit, ...checks };
    await admin.from("google_accounts").update({ last_import_at: new Date().toISOString(), last_import_summary: summary }).eq("id", gaId);
    await logEvent(admin, user.id, null, "imported",
      `Imported ${byKey.size} logins into ${ga.label}: ${added} new, ${updated} updated${overLimit ? `, ${overLimit} over your plan limit` : ""}`, summary);
    return summary;
  }

  if (action === "check_now") {
    const ids = Array.isArray(body.account_ids) ? (body.account_ids as unknown[]).map((v) => uuid(v, "account")) : undefined;
    if (ids?.length) await admin.from("accounts").update({ password_checked_at: null }).eq("user_id", user.id).in("id", ids);
    return await checkPasswords(admin, user.id, 50_000, ids);
  }

  if (action === "reveal") {
    const accountId = uuid(body.account_id, "account");
    const { data: acc } = await caller.db.from("accounts").select("id, site_name").eq("id", accountId).maybeSingle();
    if (!acc) throw new HttpError(404, "Account not found");
    const { data: cred } = await admin.from("credentials").select("password_ciphertext").eq("account_id", accountId).maybeSingle();
    if (!cred) throw new HttpError(404, "No password saved for this account");
    const keys = await userKeys(admin, user.id);
    const password = await decryptFor(keys, cred.password_ciphertext, credentialPurpose(accountId));
    await logEvent(admin, user.id, accountId, "vault_read", `You viewed the saved password for ${acc.site_name}`);
    return { password };
  }

  if (action === "manager_export") {
    // the passwords BEraced changed, for the user to import into their password manager (aal2, logged)
    const ids = (Array.isArray(body.account_ids) ? body.account_ids : []).slice(0, 2000).map((v: unknown) => uuid(v, "account"));
    if (!ids.length) throw new HttpError(400, "No accounts chosen");
    const { data: accs } = await caller.db.from("accounts").select("id, site_name, domain, url, username").in("id", ids);
    const keys = await userKeys(admin, user.id);
    const out: { name: string; url: string; username: string; password: string }[] = [];
    for (const a of accs ?? []) {
      const { data: cred } = await admin.from("credentials").select("password_ciphertext").eq("account_id", a.id).maybeSingle();
      if (!cred) continue;
      out.push({ name: a.site_name, url: a.url || `https://${a.domain}/`, username: a.username, password: await decryptFor(keys, cred.password_ciphertext, credentialPurpose(a.id)) });
      await logEvent(admin, user.id, a.id, "vault_read", `You downloaded the new password for ${a.site_name} to update your password manager`);
    }
    return { logins: out };
  }

  if (action === "set_password") {
    const accountId = uuid(body.account_id, "account");
    const password = str(body.password, "Password", 1000);
    const { data: acc } = await caller.db.from("accounts").select("id, site_name").eq("id", accountId).maybeSingle();
    if (!acc) throw new HttpError(404, "Account not found");
    const keys = await userKeys(admin, user.id);
    await storePassword(admin, keys, accountId, password);
    // a password the user changed on the site goes on the password manager update list (/password-manager)
    if (body.changed === true) await admin.from("accounts").update({ password_changed_at: new Date().toISOString(), in_use: "yes" }).eq("id", accountId);
    await admin.rpc("refresh_reuse", { p_user: user.id });
    await logEvent(admin, user.id, accountId, "password_saved", body.changed === true ? `You changed the password for ${acc.site_name}; BEraced saved the new one` : `Saved a new password for ${acc.site_name}`);
    return await checkPasswords(admin, user.id, 20_000, [accountId]);
  }

  if (action === "add_account") {
    const site = str(body.site, "Site", 300);
    const domain = registrableDomain(typeof body.url === "string" && body.url ? body.url : site);
    const username = typeof body.username === "string" ? body.username.trim().slice(0, 320) : "";
    const { data: row, error } = await admin.from("accounts").insert({
      user_id: user.id,
      site_name: siteNameFor(domain, site),
      domain,
      url: typeof body.url === "string" ? body.url.slice(0, 2000) : null,
      username,
    }).select("id").single();
    if (error) throw new HttpError(400, String(error.code) === "23505" ? "That account is already in your inventory" : error.message);
    if (typeof body.google_account_id === "string") {
      await admin.from("account_sources").insert({ account_id: row.id, google_account_id: uuid(body.google_account_id, "Google account"), user_id: user.id, source: "manual" });
    }
    if (typeof body.password === "string" && body.password) {
      const keys = await userKeys(admin, user.id);
      await storePassword(admin, keys, row.id, body.password);
      await admin.rpc("refresh_reuse", { p_user: user.id });
      await checkPasswords(admin, user.id, 15_000, [row.id]);
    }
    await logEvent(admin, user.id, row.id, "added", `Added ${siteNameFor(domain, site)} by hand`);
    return { id: row.id };
  }

  if (action === "save_hibp_key") {
    const keys = await userKeys(admin, user.id);
    if (body.key === null) {
      await admin.from("user_secrets").update({ hibp_key_ciphertext: null }).eq("user_id", user.id);
      await admin.from("profiles").update({ hibp_enabled: false }).eq("id", user.id);
      return { ok: true };
    }
    const k = str(body.key, "Key", 100);
    if (!/^[0-9a-f]{32}$/i.test(k)) throw new HttpError(400, "A Have I Been Pwned key is 32 letters and digits");
    await admin.from("user_secrets").update({ hibp_key_ciphertext: await encryptFor(keys, k, "hibp") }).eq("user_id", user.id);
    await admin.from("profiles").update({ hibp_enabled: true }).eq("id", user.id);
    await logEvent(admin, user.id, null, "settings", "Saved your Have I Been Pwned key");
    return { ok: true };
  }

  throw new HttpError(400, "Unknown action");
});
