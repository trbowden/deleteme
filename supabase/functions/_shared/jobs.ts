// The work behind each schedule job type. Called by the jobs function (pg_cron tick or "Run now").
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { checkPasswords } from "./checks.ts";
import { decryptFor, userKeys } from "./vault.ts";
import { hibpBreaches } from "./pwned.ts";
import { notify } from "./notify.ts";
import { securityScore } from "./score.ts";
import { logEvent } from "./events.ts";
import { queueAutomation } from "./automation.ts";
import { gmailDiscovery } from "./gmail.ts";

export type JobType = "security_scan" | "import_reminder" | "action_queue" | "deadline_check" | "gmail_discovery";

export interface JobResult {
  status: "done" | "needs_you" | "failed";
  summary: Record<string, unknown>;
  report: string;
}

export async function recomputeScores(admin: SupabaseClient, userId: string): Promise<void> {
  const { data: gas } = await admin.from("google_accounts").select("id, email, aliases, security_checklist, last_import_at").eq("user_id", userId);
  for (const ga of gas ?? []) {
    const { data: src } = await admin.from("account_sources").select("account_id").eq("google_account_id", ga.id);
    const ids = (src ?? []).map((s) => s.account_id);
    const items = ids.length
      ? (await admin.from("accounts").select("compromised, reused_count, weak, breaches, status").in("id", ids)).data ?? []
      : [];
    const emails = [ga.email, ...(ga.aliases ?? [])].filter(Boolean).map((e: string) => e.toLowerCase());
    const { count } = emails.length
      ? await admin.from("email_breaches").select("breach_name", { count: "exact", head: true }).eq("user_id", userId).in("email", emails)
      : { count: 0 };
    const r = securityScore({ items, checklist: ga.security_checklist ?? {}, lastImportAt: ga.last_import_at, openBreaches: count ?? 0 });
    await admin.from("google_accounts").update({ score: r.score, score_details: r }).eq("id", ga.id);
  }
}

async function securityScan(admin: SupabaseClient, userId: string, budgetMs: number): Promise<JobResult> {
  // every saved password is re-checked; what doesn't fit in this run continues on the next ticks
  await admin.from("accounts").update({ password_checked_at: null }).eq("user_id", userId).eq("has_password", true);
  const checks = await checkPasswords(admin, userId, budgetMs * 0.6);
  let newBreaches = 0;
  let hibpNote = "";
  const { data: prof } = await admin.from("profiles").select("email, hibp_enabled").eq("id", userId).maybeSingle();
  const { data: hibpOk } = await admin.rpc("has_feature", { p_user: userId, p_feature: "hibp_breaches" });
  if (prof?.hibp_enabled && hibpOk) {
    const { data: sec } = await admin.from("user_secrets").select("hibp_key_ciphertext").eq("user_id", userId).maybeSingle();
    if (sec?.hibp_key_ciphertext) {
      try {
        const key = await decryptFor(await userKeys(admin, userId), sec.hibp_key_ciphertext, "hibp");
        const { data: gas } = await admin.from("google_accounts").select("email, aliases").eq("user_id", userId);
        const emails = new Set<string>([prof.email, ...(gas ?? []).flatMap((g) => [g.email, ...(g.aliases ?? [])])].filter(Boolean).map((e) => e.toLowerCase()));
        for (const email of emails) {
          const list = await hibpBreaches(email, key);
          for (const b of list) {
            const { data: ins } = await admin.from("email_breaches").upsert({
              user_id: userId, email, breach_name: b.Name, breach_title: b.Title, breach_domain: b.Domain || null,
              breach_date: b.BreachDate || null, data_classes: b.DataClasses ?? [],
            }, { onConflict: "user_id,email,breach_name", ignoreDuplicates: true }).select("breach_name");
            if (ins?.length) {
              newBreaches++;
              if (b.Domain) {
                const { data: accs } = await admin.from("accounts").select("id, breaches").eq("user_id", userId).eq("domain", b.Domain.toLowerCase()).ilike("username", email);
                for (const a of accs ?? []) {
                  if (!(a.breaches ?? []).includes(b.Name)) await admin.from("accounts").update({ breaches: [...(a.breaches ?? []), b.Name] }).eq("id", a.id);
                }
              }
            }
          }
          await new Promise((r) => setTimeout(r, 6500)); // stay under the cheapest plan's 10 requests a minute
        }
      } catch (e) {
        hibpNote = e instanceof Error ? e.message : String(e);
      }
    }
  }
  await recomputeScores(admin, userId);
  const newly = checks.newly_compromised.length;
  if (newly || newBreaches) {
    await notify(admin, userId, {
      kind: "new_issues",
      title: `${newly + newBreaches} new security issue${newly + newBreaches === 1 ? "" : "s"} found`,
      body: [
        newly ? `${newly} saved password${newly === 1 ? " was" : "s were"} found in a data leak.` : "",
        newBreaches ? `${newBreaches} new breach${newBreaches === 1 ? "" : "es"} include your email addresses.` : "",
        "Open DeleteMe to see which accounts and what to do next.",
      ].filter(Boolean).join(" "),
      link: "/accounts?issue=compromised",
    });
  }
  const report = `Checked ${checks.checked} passwords${checks.remaining ? ` (${checks.remaining} more continue shortly)` : ""}: ${checks.found} found in leaks, ${newly} newly. ` +
    (prof?.hibp_enabled ? (hibpNote ? `Breach check failed: ${hibpNote}` : `${newBreaches} new email breaches.`) : "Breach-by-email is off.");
  return { status: hibpNote ? "failed" : "done", summary: { ...checks, new_breaches: newBreaches }, report };
}

async function importReminder(admin: SupabaseClient, userId: string): Promise<JobResult> {
  const { data: gas } = await admin.from("google_accounts").select("label, last_import_at").eq("user_id", userId);
  const stale = (gas ?? []).filter((g) => !g.last_import_at || Date.now() - new Date(g.last_import_at).getTime() > 25 * 86400000);
  if (!stale.length) return { status: "done", summary: { stale: 0 }, report: "Every Google account was imported recently." };
  await notify(admin, userId, {
    kind: "import_reminder",
    title: "Time to refresh your password list",
    body: `Export a fresh password file from Google for: ${stale.map((g) => g.label).join(", ")}. It takes about two minutes per account.`,
    link: "/import",
  });
  return { status: "done", summary: { stale: stale.length }, report: `Reminded you about ${stale.length} Google account(s).` };
}

async function deadlineCheck(admin: SupabaseClient, userId: string): Promise<JobResult> {
  const { data: overdue } = await admin.from("privacy_requests").select("id, subject, deadline_at")
    .eq("user_id", userId).eq("status", "sent").lt("deadline_at", new Date().toISOString());
  for (const r of overdue ?? []) {
    await admin.from("privacy_requests").update({ status: "overdue" }).eq("id", r.id);
    await notify(admin, userId, {
      kind: "deadline",
      title: "A privacy request is past its legal deadline",
      body: `No answer recorded for "${r.subject}". DeleteMe has a follow-up letter ready.`,
      link: `/requests?id=${r.id}`,
      urgent: true,
    });
  }
  return { status: "done", summary: { overdue: overdue?.length ?? 0 }, report: `${overdue?.length ?? 0} request(s) newly overdue.` };
}

async function actionQueue(admin: SupabaseClient, userId: string, schedule: { id: string; max_sites: number; pause_seconds: number; scope: Record<string, unknown> } | null, runId: string): Promise<JobResult> {
  const { data: queued } = await admin.from("accounts").select("id, site_name, chosen_action").eq("user_id", userId).eq("status", "queued")
    .order("updated_at").limit(schedule?.max_sites ?? 5);
  if (!queued?.length) return { status: "done", summary: { queued: 0 }, report: "Nothing was waiting in the action queue." };
  const results = [];
  for (const [i, a] of queued.entries()) {
    results.push(await queueAutomation(admin, userId, a.id, { runId, unattended: true, delaySeconds: i * (schedule?.pause_seconds ?? 120) }));
  }
  const started = results.filter((r) => r.ok).length;
  const waiting = results.filter((r) => !r.ok);
  return {
    status: waiting.length ? "needs_you" : "done",
    summary: { started, waiting: waiting.length },
    report: `Started ${started} of ${queued.length} queued action(s).${waiting.length ? ` ${waiting.length} need you: ${waiting.map((w) => w.reason).join("; ")}.` : ""}`,
  };
}

export async function runJob(
  admin: SupabaseClient,
  userId: string,
  jobType: JobType,
  schedule: { id: string; max_sites: number; pause_seconds: number; scope: Record<string, unknown> } | null,
  trigger: "schedule" | "manual",
  budgetMs = 60_000,
): Promise<JobResult & { run_id: string }> {
  const { data: run } = await admin.from("runs").insert({ user_id: userId, schedule_id: schedule?.id ?? null, job_type: jobType, trigger }).select("id").single();
  const runId = run!.id as string;
  let r: JobResult;
  try {
    switch (jobType) {
      case "security_scan":
        r = await securityScan(admin, userId, budgetMs);
        break;
      case "import_reminder":
        r = await importReminder(admin, userId);
        break;
      case "deadline_check":
        r = await deadlineCheck(admin, userId);
        break;
      case "action_queue":
        r = await actionQueue(admin, userId, schedule, runId);
        break;
      case "gmail_discovery":
        r = await gmailDiscovery(admin, userId);
        break;
      default:
        r = { status: "failed", summary: {}, report: `Unknown job ${jobType}` };
    }
  } catch (e) {
    console.error(jobType, e);
    r = { status: "failed", summary: {}, report: e instanceof Error ? e.message : String(e) };
  }
  await admin.from("runs").update({ status: r.status, finished_at: new Date().toISOString(), summary: r.summary, report: r.report }).eq("id", runId);
  await logEvent(admin, userId, null, "run", `${jobType.replace(/_/g, " ")}: ${r.report}`, { run_id: runId });
  return { ...r, run_id: runId };
}
