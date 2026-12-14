// Scheduled work.
//   pg_cron, every 5 minutes: { mode: "tick" }       -> due schedules, unfinished password checks
//   pg_cron, weekly:          { mode: "directory" }  -> refresh the deletion directory from JustDeleteMe
//   signed-in user:           { mode: "run_now", schedule_id } -> one of their schedules, now
import { HttpError, requireCron, requireUser, serve, uuid } from "../_shared/auth.ts";
import { nextRun, type ScheduleTiming } from "../_shared/schedule.ts";
import { runJob, type JobType } from "../_shared/jobs.ts";
import { checkPasswords } from "../_shared/checks.ts";
import { refreshDirectory } from "../_shared/directory.ts";
import { logEvent } from "../_shared/events.ts";
import { checkAccountSite } from "../_shared/sites-gone.ts";
import { checksAllowed, startSignInCheck } from "../_shared/automation.ts";
import { skipAutoCheck } from "../_shared/sensitive.ts";
import { nextSteps, progress, type CleanAccount } from "../_shared/cleanup.ts";
import { sendEmail } from "../_shared/notify.ts";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

const TICK_BUDGET_MS = 120_000;

// Days between scheduled security scans allowed by the plan (password_checks limit).
async function scanTooSoon(admin: SupabaseClient, userId: string, lastRunAt: string | null): Promise<boolean> {
  if (!lastRunAt) return false;
  const { data: days } = await admin.rpc("feature_limit", { p_user: userId, p_feature: "password_checks" });
  if (!days) return false;
  return Date.now() - new Date(lastRunAt).getTime() < Number(days) * 86400000 - 3600000;
}

async function tick(admin: SupabaseClient) {
  const t0 = Date.now();
  const now = new Date();
  // schedules saved without a next run time (or edited by hand) get one from the shared rules
  const { data: fresh } = await admin.from("schedules").select("*").eq("enabled", true).is("next_run_at", null).limit(200);
  for (const s of fresh ?? []) {
    const next = nextRun(s as ScheduleTiming, now);
    await admin.from("schedules").update({ next_run_at: next?.toISOString() ?? null, enabled: next ? true : false }).eq("id", s.id);
  }
  const { data: due } = await admin.from("schedules").select("*, profiles!inner(schedules_paused, suspended_at)")
    .eq("enabled", true).eq("profiles.schedules_paused", false).is("profiles.suspended_at", null).lte("next_run_at", now.toISOString())
    .order("next_run_at").limit(20);
  const ran: string[] = [];
  for (const s of due ?? []) {
    if (Date.now() - t0 > TICK_BUDGET_MS * 0.7) break;
    const next = nextRun(s as ScheduleTiming, now);
    // claim it first so an overlapping tick can't run it twice
    const { data: claimed } = await admin.from("schedules").update({ next_run_at: next?.toISOString() ?? null, last_run_at: now.toISOString(), enabled: s.frequency === "once" ? false : s.enabled })
      .eq("id", s.id).eq("next_run_at", s.next_run_at).select("id");
    if (!claimed?.length) continue;
    const missedBy = now.getTime() - new Date(s.next_run_at).getTime();
    if (s.missed_run === "skip" && missedBy > 60 * 60000) continue;
    if (s.job_type === "security_scan" && (await scanTooSoon(admin, s.user_id, s.last_run_at))) continue;
    await runJob(admin, s.user_id, s.job_type as JobType, s, "schedule", 40_000);
    ran.push(s.id);
  }
  // finish password checks that didn't fit in earlier runs or imports
  const { data: pending } = await admin.from("accounts").select("user_id").eq("has_password", true).is("password_checked_at", null).limit(200);
  const users = [...new Set((pending ?? []).map((p) => p.user_id as string))];
  for (const u of users) {
    const left = TICK_BUDGET_MS - (Date.now() - t0);
    if (left < 10_000) break;
    await checkPasswords(admin, u, Math.min(left - 5000, 30_000));
  }
  const stuck = await failStuckRuns(admin);
  const sites = await siteChecks(admin, t0);
  const sign_in_checks = await signInChecks(admin);
  const weekly = Date.now() - t0 < TICK_BUDGET_MS * 0.8 ? await weeklyEmails(admin) : 0;
  return { ran: ran.length, password_users: users.length, stuck, sites, sign_in_checks, weekly };
}

// The weekly "3 things this week" email (Tim, 2026-12-13): at most once a week per user, a few users
// per tick, only to users who have accounts with something left to do. Turned off in Settings.
async function weeklyEmails(admin: SupabaseClient): Promise<number> {
  const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();
  const { data: users } = await admin.from("profiles").select("id, email, full_name, weekly_email_at, created_at")
    .eq("weekly_email", true).is("suspended_at", null).lt("created_at", weekAgo)
    .or(`weekly_email_at.is.null,weekly_email_at.lt.${weekAgo}`).order("weekly_email_at", { ascending: true, nullsFirst: true }).limit(10);
  let sent = 0;
  for (const u of users ?? []) {
    // claim first so an overlapping tick can't send twice
    const { data: claimed } = await admin.from("profiles").update({ weekly_email_at: new Date().toISOString() }).eq("id", u.id)
      .or(`weekly_email_at.is.null,weekly_email_at.lt.${weekAgo}`).select("id");
    if (!claimed?.length || !u.email) continue;
    const { data: accs } = await admin.from("my_accounts").select("id, site_name, domain, username, status, chosen_action, compromised, reused_count, weak, breaches, last_used_at, in_use, site_check, sign_in_check, found_in_mail_at")
      .eq("user_id", u.id).limit(5000);
    const list = (accs ?? []) as CleanAccount[];
    const steps = nextSteps(list, 3);
    if (!steps.length) continue;
    const p = progress(list);
    const text = `Your accounts are ${p.pct}% cleaned up. Here are 3 things for this week, about 10 minutes in all:\n\n${steps.map((s, i) => `${i + 1}. ${s.title}. ${s.why}`).join("\n")}`;
    if (await sendEmail(u.email, `${steps.length} thing${steps.length === 1 ? "" : "s"} to do this week (${p.pct}% cleaned up)`, text, "/fix")) sent++;
  }
  return sent;
}

// Site checks the user asked for ("Check which sites still exist"), and daily re-checks of sites
// that didn't answer last time, in small parallel batches within the tick's time budget.
async function siteChecks(admin: SupabaseClient, t0: number): Promise<number> {
  const cols = "id, user_id, site_name, domain, url, status, site_down_since";
  const { data: due } = await admin.from("accounts").select(cols).eq("site_check_due", true).order("updated_at").limit(60);
  const { data: recheck } = await admin.from("accounts").select(cols).not("site_down_since", "is", null)
    .not("status", "in", "(done,deactivated,ignored,site_gone)").lt("site_checked_at", new Date(Date.now() - 20 * 3600000).toISOString()).limit(20);
  const list = [...(due ?? []), ...(recheck ?? [])];
  let n = 0;
  for (let i = 0; i < list.length; i += 6) {
    if (Date.now() - t0 > TICK_BUDGET_MS - 30_000) break;
    await Promise.all(list.slice(i, i + 6).map((a) => checkAccountSite(admin, a).then(() => n++).catch((e) => console.error("site check", a.domain, e))));
  }
  return n;
}

// Sign-in checks the user queued ("Let BEraced check all my accounts"): up to 10 per tick, run side by
// side (Tim, 2026-12-12: built-in checks cost no Claude, so the old 3-a-minute pace is gone), after the
// account's site check (a gone or insecure site isn't signed in to).
const CHECKS_PER_TICK = 10;
async function signInChecks(admin: SupabaseClient): Promise<number> {
  // users who pressed Pause keep their queue but start nothing
  const { data: due } = await admin.from("accounts").select("id, user_id, domain, site_name, site_check, site_check_due, profiles!inner(sign_in_checks_paused)")
    .eq("sign_in_check_due", true).eq("profiles.sign_in_checks_paused", false).order("updated_at").limit(40);
  // never more than CHECKS_PER_TICK browsers at once: count the checks still working
  const { count: busy } = await admin.from("run_items").select("id", { count: "exact", head: true })
    .eq("action", "sign_in_check").eq("mode", "builtin").in("status", ["queued", "running"]);
  const slots = Math.max(0, CHECKS_PER_TICK - (busy ?? 0));
  let n = 0;
  for (const a of due ?? []) {
    if (n >= slots) break;
    if (skipAutoCheck(a.domain, a.site_name)) {
      // banks, brokers, government sites and email accounts only when the user starts the check themselves
      await admin.from("accounts").update({ sign_in_check_due: false }).eq("id", a.id);
      continue;
    }
    if (!a.site_check || a.site_check_due) continue; // wait for the site check first
    // sign-in checks switched off in Admin: keep the queue and start nothing
    if (!(await checksAllowed(admin, a.user_id))) continue;
    try {
      // a few seconds apart, so the browsers don't all start in the same second
      const r = await startSignInCheck(admin, a.user_id, a.id, { delaySeconds: n * 5 });
      if (r.ok) n++;
    } catch (e) {
      console.error("sign-in check", a.id, (e as Error).message);
    }
  }
  return n;
}

// A run the robot never picked up, or that stopped without reporting, would otherwise show
// "Waiting to start" or "Running" forever. Watched runs start at once; scheduled ones may wait their turn.
async function failStuckRuns(admin: SupabaseClient): Promise<number> {
  const ago = (min: number) => new Date(Date.now() - min * 60000).toISOString();
  const msg = "The robot stopped without finishing. Please try again in a few minutes.";
  const { data: watched } = await admin.from("run_items").select("id, user_id, account_id, accounts(site_name)")
    .eq("status", "queued").is("run_id", null).lt("queued_at", ago(10)).limit(100);
  const { data: scheduled } = await admin.from("run_items").select("id, user_id, account_id, accounts(site_name)")
    .eq("status", "queued").not("run_id", "is", null).lt("queued_at", ago(6 * 60)).limit(100);
  // started but silent for 3 hours (each hand-over waits at most 30 minutes): the robot stopped without reporting
  const { data: silent } = await admin.from("run_items").select("id, user_id, account_id, accounts(site_name)")
    .in("status", ["running", "needs_you", "waiting_final_ok"]).lt("started_at", ago(3 * 60)).limit(100);
  let n = 0;
  for (const r of [...(watched ?? []), ...(scheduled ?? []), ...(silent ?? [])]) {
    const { data: done } = await admin.from("run_items").update({ status: "failed", error: msg, finished_at: new Date().toISOString() })
      .eq("id", r.id).in("status", ["queued", "running", "needs_you", "waiting_final_ok"]).select("id");
    if (!done?.length) continue;
    n++;
    await admin.from("accounts").update({ status: "failed", status_reason: msg }).eq("id", r.account_id);
    // deno-lint-ignore no-explicit-any
    const site = (r as any).accounts?.site_name ?? "this site";
    await logEvent(admin, r.user_id, r.account_id, "run_failed", `${site}: the robot stopped without finishing`, { run_item_id: r.id });
  }
  if (n) console.error(`runner: ${n} run(s) stopped without finishing`);
  return n;
}

serve(async (req, body) => {
  const mode = String(body.mode ?? "");
  if (mode === "run_now") {
    const caller = await requireUser(req);
    const id = uuid(body.schedule_id, "schedule");
    const { data: s } = await caller.db.from("schedules").select("*").eq("id", id).maybeSingle();
    if (!s) throw new HttpError(404, "Schedule not found");
    const r = await runJob(caller.admin, caller.user.id, s.job_type as JobType, s, "manual", 50_000);
    await caller.admin.from("schedules").update({ last_run_at: new Date().toISOString() }).eq("id", id);
    return r;
  }
  if (mode === "run_job") {
    // a one-off job the user starts from a screen (e.g. "Scan now" on the dashboard)
    const caller = await requireUser(req);
    const job = String(body.job_type ?? "") as JobType;
    if (!["security_scan", "import_reminder", "deadline_check", "gmail_discovery"].includes(job)) throw new HttpError(400, "Unknown job");
    return await runJob(caller.admin, caller.user.id, job, null, "manual", 50_000);
  }
  const admin = await requireCron(req);
  if (mode === "tick") return await tick(admin);
  if (mode === "directory") return await refreshDirectory(admin);
  throw new HttpError(400, "Unknown mode");
});
