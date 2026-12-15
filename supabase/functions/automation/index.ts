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
//   runner_ai_next { run_item_id, observation, screenshot?, last_result?, approved? }  -> the next action (Claude runs)
// More user actions:
//   capabilities  -> { claude }        whether Claude-guided runs are available to this user
//   resume        { run_item_id }      the user did what a Claude run asked (code, CAPTCHA) and it may go on
//   guide         { account_id }       Claude-written guided steps for the site (cached per site)
//   check_start   { account_id }       sign-in check now: the robot signs in and reports what it can do (aal2)
//   check_all     {}                   queue sign-in checks for every open account with a saved password (aal2)
//   check_pause   { paused }           pause or resume the queued sign-in checks (resuming needs aal2)
import { adminClient, HttpError, requireUser, serve, str, uuid } from "../_shared/auth.ts";
import { ACTION_WORDS, checksAllowed, claudeAllowed, followMovedSites, newPassword, queueAutomation, startSignInCheck, type AutoAction } from "../_shared/automation.ts";
import { historyLine, MAX_TURNS, recipeFromTrace, workDomain, type AutoActionName, type Observation, type PageElement, type TraceEntry } from "../_shared/browser-agent.ts";
import { claudeConfigured, nextAction, writeGuide } from "../_shared/claude.ts";
import { credentialPurpose, decryptFor, encryptFor, fingerprint, userKeys } from "../_shared/vault.ts";
import { logEvent } from "../_shared/events.ts";
import { notify } from "../_shared/notify.ts";
import { strength } from "../_shared/strength.ts";
import { isNetworkError } from "../_shared/sitecheck.ts";
import { checkAccountSite, forgetAllGoneSites, forgetGoneSite } from "../_shared/sites-gone.ts";
import { skipAutoCheck } from "../_shared/sensitive.ts";

/** When the robot last got better at a kind of failure; checks that failed before then are checked again by "Check my accounts". */
const ROBOT_UPDATED_AT = "2026-12-15T18:00:00Z";
import { hostOf, PRIVACY_PLATFORM, sameSite, signInRecipeSteps, signInStartUrl } from "../_shared/signin-recipe.ts";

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
    // recipes!recipe_id: run_items and recipes are linked two ways (recipes.learned_from), so name the link
    const { data: item, error: itemErr } = await admin.from("run_items").select("*, accounts(id, site_name, domain, url, username, user_id, site_check, status), recipes!recipe_id(steps, checksum, domain)").eq("id", id).maybeSingle();
    if (itemErr) throw new Error(`Couldn't read the run: ${itemErr.message}`);
    if (!item) throw new HttpError(404, "Run not found");
    // deno-lint-ignore no-explicit-any
    const acc = (item as any).accounts;
    // deno-lint-ignore no-explicit-any
    const recipe = (item as any).recipes;
    const check = item.action === "sign_in_check";
    // where the robot may work: the account's own domain, or the new address a moved site sends visitors to
    const domain = workDomain(acc.domain, acc.site_check, await followMovedSites(admin));
    const moved = domain !== acc.domain;

    if (action === "runner_poll") return { status: item.status };

    if (action === "runner_job") {
      // fetched once at the start and again inside each step (never stored by the runner)
      if (!["queued", "running", "needs_you", "waiting_final_ok"].includes(item.status)) throw new HttpError(409, `Run is ${item.status}`);
      const keys = await userKeys(admin, item.user_id);
      const { data: cred } = await admin.from("credentials").select("password_ciphertext, pending_password_ciphertext").eq("account_id", acc.id).maybeSingle();
      if (!cred) throw new HttpError(404, "No saved password");
      // teaching: the user signs in themselves, so the saved password isn't needed
      const teach = item.mode === "teach";
      const password = teach ? "" : await decryptFor(keys, cred.password_ciphertext, credentialPurpose(acc.id));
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
        if (!teach) await logEvent(admin, item.user_id, acc.id, "vault_read", `BEraced used your saved password to sign in to ${acc.site_name}`, { run_item_id: id });
      }
      return {
        action: item.action,
        site: { name: acc.site_name, domain, url: moved ? null : acc.url },
        allowed_domain: domain, // the runner refuses to type the password on any other domain
        username: acc.username,
        password,
        new_password,
        steps: recipe?.steps ?? [],
        mode: item.mode,
        // always https: plain http pages can be refused by the browser service and would send the password unencrypted
        // sign-in checks never start on a sign-up, reset or one-time link from the export (signInStartUrl)
        start_url: moved ? `https://${domain}` : item.action === "sign_in_check" ? signInStartUrl(acc.url, domain)
          : (acc.url || `https://${domain}`).replace(/^http:\/\//i, "https://"),
        // a Claude run always stops for the user's OK before an irreversible click
        unattended_final_ok: item.mode === "claude" ? false : Boolean(appr?.unattended),
        ...(item.mode === "builtin" ? await builtinExtras(admin, domain) : {}),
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
          ? `BEraced is at ${acc.site_name}'s final delete button and waiting for your OK.`
          : patch.needs_you_reason === "mfa" ? `${acc.site_name} is asking for a sign-in code. Open the live view and enter it.`
          : patch.needs_you_reason === "captcha" ? `${acc.site_name} is showing a CAPTCHA. Open the live view and solve it.`
          : patch.needs_you_reason === "teach" ? `Show BEraced how to sign in to ${acc.site_name}: open the live view, sign in, then press Continue.`
          : patch.current_step ? `${acc.site_name} needs you: ${String(patch.current_step).slice(0, 300)} Then press Continue on the account page.`
          : `${acc.site_name} needs you to continue.`;
        // (a sign-in check hands over only for a code or CAPTCHA; the account goes back to "reviewed" when it ends)
        await admin.from("accounts").update({ status: "needs_you", status_reason: why }).eq("id", acc.id);
        await notify(admin, item.user_id, { kind: "needs_you", title: `${acc.site_name} needs you now`, body: `${why} BEraced waits 30 minutes.`, link: `/accounts/${acc.id}`, urgent: true });
      } else if (patch.status === "running" && !check) {
        await admin.from("accounts").update({ status: "in_progress", status_reason: null }).eq("id", acc.id);
      } else if (patch.status === "running" && acc.status === "needs_you") {
        await admin.from("accounts").update({ status: "reviewed", status_reason: null }).eq("id", acc.id);
      }
      if (patch.current_step) await logEvent(admin, item.user_id, acc.id, "run_step", String(patch.current_step), { run_item_id: id });
      return { ok: true };
    }

    if (action === "runner_ai_next") {
      if (item.mode !== "claude") throw new HttpError(409, "Not a Claude run");
      if (!["running", "needs_you", "waiting_final_ok"].includes(item.status)) return { action: { kind: "give_up", reason: `Run is ${item.status}`, label: "Stopped" } };
      const trace = (item.ai_trace ?? []) as TraceEntry[];
      const last = trace[trace.length - 1];
      if (last && last.result === undefined) {
        if (typeof body.last_result === "string") last.result = body.last_result.slice(0, 300);
        if (body.approved === true) last.approved = true;
      }
      if (trace.length >= MAX_TURNS) {
        await admin.from("run_items").update({ ai_trace: trace }).eq("id", id);
        return { action: { kind: "give_up", reason: `BEraced's assistant took ${MAX_TURNS} steps without finishing, so it stopped.`, label: "Stopped" } };
      }
      // deno-lint-ignore no-explicit-any
      const raw = (body.observation ?? {}) as any;
      const observation: Observation = {
        url: String(raw.url ?? "").slice(0, 1000),
        title: String(raw.title ?? "").slice(0, 200),
        elements: (Array.isArray(raw.elements) ? raw.elements : []).slice(0, 200).map((e: PageElement, n: number) => ({
          i: Number.isInteger(e.i) ? e.i : n, tag: String(e.tag ?? "").slice(0, 20), role: e.role ? String(e.role).slice(0, 30) : undefined,
          type: e.type ? String(e.type).slice(0, 20) : undefined, text: String(e.text ?? "").slice(0, 120), selector: String(e.selector ?? "").slice(0, 300),
        })),
        last_result: typeof body.last_result === "string" ? body.last_result.slice(0, 300) : undefined,
      };
      const shot = typeof body.screenshot === "string" && body.screenshot.length < 3_000_000 ? body.screenshot : null;
      const { data: dir } = await admin.from("site_directory").select("notes, delete_url").eq("domain", acc.domain).maybeSingle();
      const hint = [dir?.delete_url ? `Delete page: ${dir.delete_url}` : "", dir?.notes ?? ""].filter(Boolean).join(" ") || null;
      const { action: next, usage } = await nextAction({
        action: item.action as AutoActionName, site: { name: acc.site_name, domain }, username: acc.username,
        directoryHint: hint, observation, screenshotJpegB64: shot, turn: trace.length, history: trace.map((t) => historyLine(t.action, t.result)),
      });
      trace.push({ turn: trace.length, url: observation.url, action: next });
      await admin.from("run_items").update({
        ai_trace: trace, ai_turns: trace.length, current_step: next.label.slice(0, 300),
        ai_input_tokens: (item.ai_input_tokens ?? 0) + usage.input_tokens, ai_output_tokens: (item.ai_output_tokens ?? 0) + usage.output_tokens,
      }).eq("id", id);
      if (next.kind === "report") {
        // the check's result lives on the account; the runner just ends the run
        const at = new Date().toISOString();
        await admin.from("accounts").update({ sign_in_check: { ...next.report, at, domain }, sign_in_checked_at: at }).eq("id", acc.id);
        if (next.report.delete_page) {
          await admin.from("site_directory").upsert({ domain, name: acc.site_name, source: "deleteme" }, { onConflict: "domain", ignoreDuplicates: true });
          await admin.from("site_directory").update({ delete_url: next.report.delete_page }).eq("domain", domain).is("delete_url", null);
        }
        await logEvent(admin, item.user_id, acc.id, "check_report", next.report.signed_in ? `BEraced signed in to ${acc.site_name} and checked what it can do there` : `BEraced couldn't sign in to ${acc.site_name}`, { run_item_id: id });
        return { action: { kind: "done", outcome: "done", confirmation_text: "", label: "Finished checking" } };
      }
      await logEvent(admin, item.user_id, acc.id, "run_step", next.kind === "give_up" ? `Assistant stopped: ${next.reason}` : next.label, { run_item_id: id });
      return { action: next };
    }

    if (action === "runner_builtin_report") {
      // the built-in check's result (runner/src/builtin.ts): saved on the account like a Claude report
      if (!check || !["builtin", "teach"].includes(item.mode)) throw new HttpError(409, "Not a built-in check");
      // deno-lint-ignore no-explicit-any
      const r = (body.report ?? {}) as any;
      const ab = (v: unknown) => (v === "yes" || v === "no" ? v : "unknown");
      const problems = ["none", "password_refused", "no_account", "needs_code", "captcha", "blocked", "no_form", "unclear", "unreachable", "other_domain", "other"];
      // a way to close found on the site's public pages (runner findClose): same-site pages only, except
      // a privacy request form, which may sit on a known privacy platform; the email is shown to the user
      const c = (r.close ?? {}) as Record<string, unknown>;
      const page = (v: unknown, offSiteOk = false) => typeof v === "string" && /^https:\/\//.test(v) && (sameSite(v, domain) || offSiteOk) ? v.slice(0, 500) : "";
      const close = {
        help_page: page(c.help_page), privacy_form: page(c.privacy_form, typeof c.privacy_form === "string" && PRIVACY_PLATFORM.test(hostOf(c.privacy_form))),
        privacy_email: typeof c.privacy_email === "string" && /^[^\s@<>]{1,64}@[a-z0-9.-]+\.[a-z]{2,}$/i.test(c.privacy_email) ? c.privacy_email.toLowerCase() : "",
        privacy_url: page(c.privacy_url), change_password: page(c.change_password),
      };
      const deletePage = typeof r.delete_page === "string" && /^https:\/\//.test(r.delete_page) && sameSite(r.delete_page, domain) ? r.delete_page.slice(0, 500) : "";
      const at = new Date().toISOString();
      // the toolbox moves tried, in order (names only), so Admin can see why a site failed
      const moves = (Array.isArray(body.moves) ? body.moves : []).filter((m: unknown) => typeof m === "string" && /^[a-z_:/.-]{1,60}$/i.test(m)).slice(0, 40) as string[];
      const report = {
        signed_in: r.signed_in === true, problem: problems.includes(r.problem) ? r.problem : "other",
        can_delete: ab(r.can_delete), can_remove_data: ab(r.can_remove_data), can_change_password: ab(r.can_change_password), can_export: ab(r.can_export),
        two_step: ["on", "off"].includes(r.two_step) ? r.two_step : "unknown", delete_page: deletePage,
        summary: String(r.summary ?? "").slice(0, 600), teach: r.teach === true, how: item.mode === "teach" ? "taught" : "built-in", at, domain,
        close, moves,
      };
      await admin.from("accounts").update({ sign_in_check: report, sign_in_checked_at: at }).eq("id", acc.id);
      // what BEraced learned about closing accounts on this site is shared with every user (blanks only)
      const share: [string, string][] = [["delete_url", deletePage || close.help_page], ["privacy_email", close.privacy_email], ["privacy_url", close.privacy_url], ["privacy_form_url", close.privacy_form], ["change_password_url", close.change_password]];
      if (share.some(([, v]) => v)) {
        await admin.from("site_directory").upsert({ domain, name: acc.site_name, source: "deleteme" }, { onConflict: "domain", ignoreDuplicates: true });
        for (const [col, v] of share) if (v) await admin.from("site_directory").update({ [col]: v }).eq("domain", domain).is(col, null);
      }
      // what the toolbox learned: which moves found the form, and the site's sign-in recipe
      const win = typeof body.found_by === "string" && report.signed_in ? body.found_by : "";
      // what the robot saw and errors (seen:, at:, host:, error:) are notes, not moves
      const realMoves = moves.filter((m) => !/^(seen|at|host|error):/.test(m));
      if (realMoves.length && item.mode === "builtin") await admin.rpc("bump_move_stats", { p_moves: realMoves, p_win: win });
      if (body.recipe_failed === true && item.recipe_id) {
        await admin.from("recipes").update({ status: "broken", last_failure_at: at, failure_note: "The sign-in page changed" }).eq("id", item.recipe_id);
      } else if (item.recipe_id && report.signed_in) {
        await admin.from("recipes").update({ last_success_at: at }).eq("id", item.recipe_id);
      }
      const learned = Array.isArray(body.learned) ? body.learned : [];
      if (report.signed_in && learned.length) await saveSignInRecipe(admin, domain, acc.site_name, learned, item.mode === "teach" ? "taught" : "builtin", id);
      await logEvent(admin, item.user_id, acc.id, "check_report", report.signed_in
        ? `BEraced signed in to ${acc.site_name} and checked what it can do there${item.mode === "teach" ? " (you showed it the way; it will remember)" : ""}`
        : `BEraced couldn't sign in to ${acc.site_name}${report.teach ? ": it needs you to show it the way once" : ""}`, { run_item_id: id });
      return { ok: true };
    }

    if (action === "runner_finish") {
      const outcome = String(body.outcome);
      if (!["done", "deactivated", "failed"].includes(outcome)) throw new HttpError(400, "Bad outcome");
      const evidence = body.evidence ? [...(item.evidence ?? []), body.evidence] : item.evidence;
      const error = typeof body.error === "string" ? body.error.slice(0, 2000) : null;
      await admin.from("run_items").update({ status: outcome === "failed" ? "failed" : "done", error, evidence, finished_at: new Date().toISOString() }).eq("id", id);
      if (check) {
        // a look-only check leaves the account as it was; its report (if any) is already saved.
        // A teaching run that didn't finish keeps the account's earlier result.
        if (outcome === "failed" && item.mode !== "teach") {
          const at = new Date().toISOString();
          await admin.from("accounts").update({
            sign_in_check: { signed_in: false, problem: "other", can_delete: "unknown", can_remove_data: "unknown", can_change_password: "unknown", can_export: "unknown", two_step: "unknown", delete_page: "", summary: error ?? "The check didn't finish.", at, domain, failed: true },
            sign_in_checked_at: at,
          }).eq("id", acc.id);
        }
        if (["in_progress", "needs_you"].includes(acc.status)) await admin.from("accounts").update({ status: "reviewed", status_reason: null }).eq("id", acc.id);
        await notify(admin, item.user_id, {
          kind: "run_report",
          title: outcome === "failed" ? `${acc.site_name}: the sign-in check didn't finish` : `${acc.site_name}: sign-in check finished`,
          body: outcome === "failed" ? `${error ?? "Something went wrong"}.` : "See what BEraced can do for this account.",
          link: `/accounts/${acc.id}`,
        });
        return { ok: true };
      }
      if (item.approval_id && outcome !== "failed") await admin.from("approvals").update({ used_at: new Date().toISOString() }).eq("id", item.approval_id);
      if (item.recipe_id) {
        // a recipe whose page no longer matches is set aside; the next watched run lets Claude find the new way
        const siteChanged = outcome === "failed" && /didn't look as expected|ended without confirming/.test(error ?? "");
        await admin.from("recipes").update(outcome === "failed"
          ? { last_failure_at: new Date().toISOString(), failure_note: error, ...(siteChanged ? { status: "broken" } : {}) }
          : { last_success_at: new Date().toISOString() }).eq("id", item.recipe_id);
      }
      if (item.mode === "claude" && outcome !== "failed") await learnRecipe(admin, item, { ...acc, domain, url: moved ? null : acc.url });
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
        body: outcome === "failed" ? `${error ?? "Something went wrong"}. Guided steps are ready on the account's page.` : `BEraced finished: ${w} ${acc.site_name}.`,
        link: `/accounts/${acc.id}`,
      });
      if (outcome === "failed" && isNetworkError(error ?? "")) {
        // the robot couldn't reach the site: check from here (a second network) whether it still exists
        try {
          const { data: a } = await admin.from("accounts").select("id, user_id, site_name, domain, url, status, site_down_since").eq("id", acc.id).single();
          if (a) await checkAccountSite(admin, a);
        } catch (e) {
          console.error("site check", e);
        }
      }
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
      if (!recipe?.last_success_at) throw new HttpError(400, "BEraced's steps for this site haven't completed a watched run yet, so this one must be watched");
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

  if (action === "site_check") {
    // is this account's site still there? (a few page loads from BEraced's servers)
    const accountId = uuid(body.account_id, "account");
    const { data: a } = await caller.db.from("accounts").select("id, user_id, site_name, domain, url, status, site_down_since").eq("id", accountId).maybeSingle();
    if (!a) throw new HttpError(404, "Account not found");
    return await checkAccountSite(admin, a);
  }

  if (action === "site_check_all") {
    // queue every open account; the 5-minute tick checks them in batches
    const { data, error } = await admin.from("accounts").update({ site_check_due: true }).eq("user_id", user.id)
      .not("status", "in", "(done,deactivated,ignored,site_gone)").select("id");
    if (error) throw error;
    return { queued: data?.length ?? 0 };
  }

  if (action === "site_forget") {
    // the user confirmed: the site is gone, so forget the account's saved password and close it
    const accountId = uuid(body.account_id, "account");
    const { data: a } = await caller.db.from("accounts").select("id").eq("id", accountId).maybeSingle();
    if (!a) throw new HttpError(404, "Account not found");
    await forgetGoneSite(admin, user.id, accountId);
    return { ok: true };
  }

  if (action === "site_forget_all") {
    // the Today screen's "Clear dead sites": every account whose site the check found gone
    return { cleared: await forgetAllGoneSites(admin, user.id) };
  }

  if (action === "check_start") {
    // signs in with the saved password, so two-step sign-in is required
    const c = await requireUser(req, { aal2: true });
    const accountId = uuid(body.account_id, "account");
    const { data: a } = await c.db.from("accounts").select("id").eq("id", accountId).maybeSingle();
    if (!a) throw new HttpError(404, "Account not found");
    return await startSignInCheck(admin, user.id, accountId, body.teach === true ? { teach: true, watched: true } : { watched: false });
  }

  if (action === "check_all") {
    // the 5-minute tick works through these a few at a time
    await requireUser(req, { aal2: true });
    if (!(await checksAllowed(admin, user.id))) throw new HttpError(403, "Sign-in checks are switched off for now");
    // a new round for the progress view, unless one is still going
    const { count: left } = await admin.from("accounts").select("id", { count: "exact", head: true }).eq("user_id", user.id).eq("sign_in_check_due", true);
    // accounts never checked, checks that failed, and checks from before the robot looked for a way to close
    // (2026-12-13: no "close" in the report); banks, brokers and government sites are left for the user to
    // start by hand (skipAutoCheck)
    const { data: cands, error } = await admin.from("accounts").select("id, domain, site_name").eq("user_id", user.id).eq("has_password", true)
      .or(`sign_in_checked_at.is.null,sign_in_check->>failed.eq.true,sign_in_check->close.is.null,and(sign_in_check->>problem.in.(no_form,unclear,unreachable,other,other_domain),sign_in_checked_at.lt.${ROBOT_UPDATED_AT})`).not("status", "in", "(done,deactivated,ignored,site_gone)").limit(5000);
    if (error) throw error;
    const ids = (cands ?? []).filter((a) => !skipAutoCheck(a.domain, a.site_name)).map((a) => a.id as string);
    for (let i = 0; i < ids.length; i += 200) {
      const { error: e2 } = await admin.from("accounts").update({ sign_in_check_due: true }).in("id", ids.slice(i, i + 200));
      if (e2) throw e2;
    }
    const data = ids;
    const skipped = (cands?.length ?? 0) - ids.length;
    await admin.from("profiles").update({ sign_in_checks_paused: false, ...(!left ? { sign_in_batch_at: new Date().toISOString() } : {}) }).eq("id", user.id);
    // each check waits for the account's site check, so queue those that never had one
    await admin.from("accounts").update({ site_check_due: true }).eq("user_id", user.id).eq("sign_in_check_due", true).is("site_check", null);
    return { queued: data.length, skipped };
  }

  if (action === "check_pause") {
    const paused = body.paused !== false;
    // resuming lets BEraced sign in with saved passwords again
    if (!paused) await requireUser(req, { aal2: true });
    await admin.from("profiles").update({ sign_in_checks_paused: paused }).eq("id", user.id);
    await logEvent(admin, user.id, null, "checks_paused", paused ? "You paused BEraced's sign-in checks" : "You resumed BEraced's sign-in checks");
    return { paused };
  }

  if (action === "capabilities") {
    return { claude: await claudeAllowed(admin, user.id), checks: await checksAllowed(admin, user.id) };
  }

  if (action === "resume") {
    const id = uuid(body.run_item_id, "run");
    const { data: item } = await caller.db.from("run_items").select("id, status, account_id").eq("id", id).maybeSingle();
    if (!item) throw new HttpError(404, "Run not found");
    if (item.status !== "needs_you") return { ok: true };
    await admin.from("run_items").update({ status: "running", needs_you_reason: null, current_step: "Continuing" }).eq("id", id);
    await admin.from("accounts").update({ status: "in_progress", status_reason: null }).eq("id", item.account_id);
    return { ok: true };
  }

  if (action === "guide") {
    const accountId = uuid(body.account_id, "account");
    const { data: acc } = await caller.db.from("accounts").select("id, site_name, domain, chosen_action").eq("id", accountId).maybeSingle();
    if (!acc) throw new HttpError(404, "Account not found");
    const act = ({ delete: "delete_account", remove_data: "remove_data", keep_secure: "change_password" } as Record<string, AutoAction>)[acc.chosen_action] ?? "delete_account";
    const { data: dir } = await admin.from("site_directory").select("name, delete_url, notes, ai_guide, ai_guide_action, ai_guide_at").eq("domain", acc.domain).maybeSingle();
    const fresh = dir?.ai_guide && dir.ai_guide_action === act && dir.ai_guide_at && Date.now() - new Date(dir.ai_guide_at).getTime() < 90 * 86400_000;
    if (fresh) return { text: dir!.ai_guide, cached: true };
    if (!claudeConfigured()) throw new HttpError(503, "Written steps aren't available yet");
    const { text } = await writeGuide({ name: dir?.name ?? acc.site_name, domain: acc.domain, delete_url: dir?.delete_url ?? null, notes: dir?.notes ?? null }, act);
    if (dir) await admin.from("site_directory").update({ ai_guide: text, ai_guide_action: act, ai_guide_at: new Date().toISOString() }).eq("domain", acc.domain);
    else await admin.from("site_directory").insert({ domain: acc.domain, name: acc.site_name, source: "deleteme", ai_guide: text, ai_guide_action: act, ai_guide_at: new Date().toISOString() });
    return { text, cached: false };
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

/**
 * Saves a successful Claude run as the site's next recipe version. It needs a watched success of
 * its own before any unattended run (the checksum trigger leaves last_success_at empty). Anything
 * that looks specific to this user's account keeps it as a draft for an admin to review.
 */
// deno-lint-ignore no-explicit-any
async function learnRecipe(admin: ReturnType<typeof adminClient>, item: any, acc: { site_name: string; domain: string; url: string | null }) {
  try {
    const learned = recipeFromTrace(acc.url || `https://${acc.domain}`, (item.ai_trace ?? []) as TraceEntry[], item.action as AutoAction);
    await admin.from("site_directory").upsert({ domain: acc.domain, name: acc.site_name, source: "deleteme" }, { onConflict: "domain", ignoreDuplicates: true });
    const { data: top } = await admin.from("recipes").select("version").eq("domain", acc.domain).eq("action", item.action).order("version", { ascending: false }).limit(1).maybeSingle();
    const status = learned.review_reasons.length ? "draft" : "active";
    const { error } = await admin.from("recipes").insert({
      domain: acc.domain, action: item.action, version: (top?.version ?? 0) + 1, status, steps: learned.steps,
      source: "claude", learned_from: item.id, review_note: learned.review_reasons.join("; ") || null,
    });
    if (error) throw error;
    if (status === "active") {
      await admin.from("recipes").update({ status: "retired" }).eq("domain", acc.domain).eq("action", item.action)
        .in("status", ["active", "broken"]).lt("version", (top?.version ?? 0) + 1);
    }
  } catch (e) {
    console.error("learn recipe", (e as Error).message);
  }
}

/** For built-in checks: the toolbox's moves, most successful first, and the site's known delete page. */
async function builtinExtras(admin: ReturnType<typeof adminClient>, domain: string) {
  const { data: stats } = await admin.from("builtin_move_stats").select("move, tries, wins").gt("wins", 0).limit(200);
  // most wins per try first (a small prior so one lucky win doesn't jump the queue)
  const move_order = (stats ?? []).sort((a, b) => (b.wins + 1) / (b.tries + 3) - (a.wins + 1) / (a.tries + 3)).map((m) => m.move);
  const { data: dir } = await admin.from("site_directory").select("delete_url").eq("domain", domain).maybeSingle();
  return { move_order, delete_url: dir?.delete_url ?? null };
}

/** Saves a sign-in recipe the routine learned or a user taught, as the site's next active version. */
// deno-lint-ignore no-explicit-any
async function saveSignInRecipe(admin: ReturnType<typeof adminClient>, domain: string, name: string, steps: any[], source: "builtin" | "taught", runItemId: string) {
  try {
    const clean = signInRecipeSteps(steps, domain);
    if (!clean.length) return;
    await admin.from("site_directory").upsert({ domain, name, source: "deleteme" }, { onConflict: "domain", ignoreDuplicates: true });
    const { data: top } = await admin.from("recipes").select("version").eq("domain", domain).eq("action", "sign_in_check").order("version", { ascending: false }).limit(1).maybeSingle();
    const version = (top?.version ?? 0) + 1;
    const { error } = await admin.from("recipes").insert({ domain, action: "sign_in_check", version, status: "active", steps: clean, source, learned_from: runItemId, last_success_at: new Date().toISOString() });
    if (error) throw error;
    await admin.from("recipes").update({ status: "retired" }).eq("domain", domain).eq("action", "sign_in_check").in("status", ["active", "broken"]).lt("version", version);
  } catch (e) {
    console.error("save sign-in recipe", (e as Error).message);
  }
}
