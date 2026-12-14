/**
 * Today (Tim, 2026-12-13): one measure ("% cleaned up"), at most three next steps, each account in one
 * group by its worst problem, and the full list in a collapsed box. The details live one click away.
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, ChevronDown, Eraser, ChevronRight, KeyRound, RefreshCw, ShieldCheck, UserSearch } from "lucide-react";
import { toast } from "@/lib/notes";
import { PageHeader } from "@/components/AppLayout";
import { Confirm } from "@/components/Confirm";
import { Button } from "@/components/ui/button";
import { supabase, useRows, useSave } from "@/hooks/useDb";
import { fn } from "@/integrations/supabase/client";
import { PushPrompt } from "@/components/PushPrompt";
import { RequireTwoStep } from "@/components/RequireTwoStep";
import { pendingUpdates, type PasswordChange, type SyncAccount } from "@/lib/managerSync";
import { WorkInProgress, useWork } from "@/components/WorkInProgress";
import { CHECKS_PER_TICK, TICK_MINUTES } from "@/lib/progress";
import Inventory from "@/pages/Inventory";
import { GROUPS, nextSteps, progress, type CleanAccount, type NextStep } from "@shared/cleanup.ts";

interface GA { id: string; last_import_at: string | null; gmail_connected_at: string | null }

export const CLEAN_FIELDS = "id,site_name,domain,username,status,chosen_action,compromised,reused_count,weak,breaches,last_used_at,in_use,site_check,sign_in_check,found_in_mail_at,sign_in_checked_at";

export default function Dashboard() {
  const gas = useRows<GA[]>(["google_accounts", "today"], () => supabase.from("google_accounts").select("id,last_import_at,gmail_connected_at").order("created_at"));
  const accs = useRows<(CleanAccount & { sign_in_checked_at: string | null })[]>(["accounts", "clean"], () => supabase.from("my_accounts").select(CLEAN_FIELDS).limit(5000));
  const work = useWork();
  const sync = useRows<SyncAccount[]>(["accounts", "manager-sync"], () => supabase.from("accounts").select("id,site_name,domain,username,status,done_at,manager_synced_at,password_changed_at").limit(5000));
  const changes = useRows<PasswordChange[]>(["run_items", "password-changes"], () =>
    supabase.from("run_items").select("account_id,finished_at").eq("action", "change_password").eq("status", "done").not("finished_at", "is", null).limit(5000));
  const pending = pendingUpdates(sync.data ?? [], changes.data ?? []);
  const mgrTodo = pending.changed.length + pending.remove.length;
  const [showAll, setShowAll] = useState(false);

  // the checks that cost nothing to run: leaks, accounts in email, sites that no longer exist
  const runAll = useSave(async () => {
    const said: string[] = [];
    const scan = await fn<{ report?: string }>("jobs", { mode: "run_job", job_type: "security_scan" });
    if (scan?.report) said.push(scan.report);
    if ((gas.data ?? []).some((g) => g.gmail_connected_at)) {
      try { await fn("google", { action: "discover" }); said.push("looked for new accounts in your email"); } catch (e) { said.push(`email: ${(e as Error).message}`); }
    }
    const sites = await fn<{ queued: number }>("automation", { action: "site_check_all" });
    if (sites.queued) said.push(`checking ${sites.queued} sites`);
    toast.success(said.length ? `Done: ${said.join("; ")}.` : "Everything is up to date.");
  }, ["google_accounts", "accounts", "profiles"]);
  const checkAll = useSave(async () => {
    const r = await fn<{ queued: number; skipped?: number }>("automation", { action: "check_all" });
    const skipped = r.skipped ? ` Banks, brokers, government sites and email accounts (${r.skipped}) are left for you to start from their page.` : "";
    const hours = (r.queued / CHECKS_PER_TICK) * TICK_MINUTES / 60;
    const takes = hours < 1 ? `about ${Math.max(5, Math.ceil(hours * 60 / 5) * 5)} minutes` : `about ${Math.round(hours * 2) / 2} hours`;
    toast.success(r.queued ? `Checking ${r.queued} account${r.queued === 1 ? "" : "s"}, up to ${CHECKS_PER_TICK} every ${TICK_MINUTES} minutes: ${takes}. You can leave this page; progress shows below.${skipped}` : `Every account with a saved password has been checked by the current robot.${skipped}`);
  }, ["accounts", "profiles"]);
  const clearGone = useSave(async () => {
    const r = await fn<{ cleared: number }>("automation", { action: "site_forget_all" });
    toast.success(`Cleared ${r.cleared} dead site${r.cleared === 1 ? "" : "s"} from your list.`);
  }, ["accounts", "events", "needs-count"]);

  if (gas.data && !gas.data.length) return <GetStarted />;
  const list = accs.data ?? [];
  const p = progress(list);
  const steps = nextSteps(list, 3);
  const imported = (gas.data ?? []).some((g) => g.last_import_at);
  const robotStarted = list.some((a) => a.sign_in_checked_at) || work.s.queued > 0;

  return (
    <div>
      <PushPrompt />
      <PageHeader title="Today" subtitle="A few small steps at a time. BEraced does the sorting."
        actions={<Button variant="outline" onClick={() => runAll.mutate(undefined)} disabled={runAll.isPending} title="Leak check, new accounts in your email, and which sites still exist.">
          <RefreshCw className={`mr-2 h-4 w-4 ${runAll.isPending ? "animate-spin" : ""}`} />{runAll.isPending ? "Checking…" : "Check again"}</Button>} />

      {!imported && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-300 bg-emerald-50 p-4">
          <div><div className="font-medium">Import your passwords</div><div className="text-sm text-muted-foreground">BEraced finds your accounts and their problems from your password manager's export. About two minutes.</div></div>
          <Button asChild><Link to="/import">Import <ArrowRight className="ml-1 h-4 w-4" /></Link></Button>
        </div>
      )}

      {/* the one measure */}
      <section className="mb-4 rounded-lg border bg-card p-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="text-sm text-muted-foreground">Your accounts are</div>
            <div className="text-4xl font-semibold">{accs.data ? `${p.pct}%` : "…"} <span className="text-lg font-normal text-muted-foreground">cleaned up</span></div>
          </div>
          {list.length > 0 && <Button size="lg" asChild><Link to="/fix">Fix 5 today <ArrowRight className="ml-1 h-4 w-4" /></Link></Button>}
        </div>
        <div className="mt-3 h-3 rounded-full bg-muted" role="progressbar" aria-valuenow={p.pct} aria-valuemin={0} aria-valuemax={100} aria-label="Cleaned up">
          <div className="h-3 rounded-full bg-emerald-600 transition-all" style={{ width: `${p.pct}%` }} />
        </div>
        <p className="mt-2 text-sm text-muted-foreground">
          {list.length ? <>Of {list.length} accounts, {p.counts.clean} have nothing wrong{p.closed ? `, you've closed ${p.closed}` : ""}{p.cleared ? ` and cleared ${p.cleared} dead sites` : ""}. About 10 minutes a day gets you there.</> : "Import your passwords to see where you stand."}
        </p>
      </section>

      {/* at most three next steps */}
      {steps.length > 0 && (
        <section className="mb-4 rounded-lg border bg-card p-4">
          <h2 className="font-medium">Do these next</h2>
          <ol className="mt-2 divide-y">
            {steps.map((s) => <StepRow key={s.id ?? s.kind} s={s} onClear={() => clearGone.mutate(undefined)} clearing={clearGone.isPending} />)}
          </ol>
        </section>
      )}

      {/* one group per account */}
      {list.length > 0 && (
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {(["fix_now", "close", "tidy", "gone"] as const).map((g) => (
            <div key={g} className="flex flex-col rounded-lg border bg-card p-4">
              <div className="text-sm font-medium">{GROUPS[g].title}</div>
              <div className={`text-3xl font-semibold ${g === "fix_now" && p.counts[g] ? "text-red-700" : ""}`}>{p.counts[g]}</div>
              <p className="flex-1 text-xs text-muted-foreground">{GROUPS[g].help}</p>
              {p.counts[g] > 0 && (g === "gone"
                ? <Confirm trigger={<Button size="sm" variant="outline" className="mt-2"><Eraser className="mr-1 h-4 w-4" /> Clear them</Button>} title={`Clear ${p.counts.gone} dead sites?`}
                    body="These sites no longer exist. BEraced takes them off your list and deletes their saved passwords. Your password manager gets a list of entries to delete." confirm="Clear them" onConfirm={() => clearGone.mutate(undefined)} />
                : <Button size="sm" variant="outline" className="mt-2" asChild><Link to={`/fix?group=${g}`}>Start</Link></Button>)}
            </div>
          ))}
        </div>
      )}

      {/* the robot */}
      {imported && (
        <section className="mb-4">
          {robotStarted && (
            <div className="mb-2 flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4">
              <div><div className="font-medium">Check my accounts</div><div className="text-sm text-muted-foreground">BEraced signs in to each account with your saved password and finds out how to close it. It only looks: it doesn't change or delete anything. It skips banks, investment and government sites, and your email accounts (Google, Apple, Microsoft and others); you can check those one at a time from each account's page. Accounts already checked by the current robot aren't checked again.</div></div>
              <RequireTwoStep what="sign in with your saved passwords"><Button onClick={() => checkAll.mutate(undefined)} disabled={checkAll.isPending || work.s.queued > 0}>{work.s.queued > 0 ? "Checking…" : "Start"}</Button></RequireTwoStep>
            </div>
          )}
          {!robotStarted ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4">
              <div><div className="font-medium">Let BEraced check your accounts</div><div className="text-sm text-muted-foreground">BEraced signs in to each account with your saved password and finds out how to close it. It only looks: it doesn't change or delete anything. It skips banks, investment and government sites, and your email accounts (Google, Apple, Microsoft and others); you can check those one at a time from each account's page.</div></div>
              <RequireTwoStep what="sign in with your saved passwords"><Button onClick={() => checkAll.mutate(undefined)} disabled={checkAll.isPending}>Start</Button></RequireTwoStep>
            </div>
          ) : <WorkInProgress variant="compact" />}
        </section>
      )}

      <div className="mb-4 flex flex-wrap gap-2 text-sm">
        <Button variant="outline" size="sm" asChild><Link to="/password-manager"><KeyRound className="mr-1 h-4 w-4" /> Update password manager{mgrTodo ? ` (${mgrTodo})` : ""}</Link></Button>
        <Button variant="outline" size="sm" asChild><Link to="/people-search"><UserSearch className="mr-1 h-4 w-4" /> People-search sites</Link></Button>
        <Button variant="outline" size="sm" asChild><Link to="/how-we-protect-you"><ShieldCheck className="mr-1 h-4 w-4" /> How we protect you</Link></Button>
      </div>

      {/* the full list, for people who want it (Tim: a collapsed box on the screen) */}
      <section className="rounded-lg border bg-card">
        <button className="flex w-full items-center gap-2 p-4 text-left font-medium" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}>
          {showAll ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />} All accounts and filters <span className="text-sm font-normal text-muted-foreground">({list.length})</span>
        </button>
        {showAll && <div className="border-t p-4"><Inventory embedded /></div>}
      </section>
    </div>
  );
}

function StepRow({ s, onClear, clearing }: { s: NextStep; onClear: () => void; clearing: boolean }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3">
      <div className="min-w-0"><div className="font-medium">{s.title}</div><div className="text-sm text-muted-foreground">{s.why}</div></div>
      {s.kind === "clear_gone"
        ? <Confirm trigger={<Button size="sm" disabled={clearing}>Clear them</Button>} title={`Clear ${s.count} dead sites?`}
            body="These sites no longer exist. BEraced takes them off your list and deletes their saved passwords." confirm="Clear them" onConfirm={onClear} />
        : <Button size="sm" asChild><Link to={`/fix?id=${s.id}`}>{s.kind === "close" ? "Close it" : s.kind === "new" ? "Decide" : "Fix it"}</Link></Button>}
    </li>
  );
}

function GetStarted() {
  return (
    <div>
      <PushPrompt />
      <PageHeader title="Let's get started" subtitle="Two steps, about five minutes. BEraced does the rest." />
      <ol className="space-y-3">
        {[
          { t: "Add your email address", d: "Gmail, Outlook, Yahoo, iCloud or any other.", to: "/email-accounts" },
          { t: "Import your passwords", d: "Export them from your password manager (Google, Apple, 1Password, Bitwarden…) and drop the file in.", to: "/import" },
        ].map((s, i) => (
          <li key={s.t} className="flex items-center justify-between rounded-lg border bg-card p-4">
            <div><div className="font-medium">{i + 1}. {s.t}</div><div className="text-sm text-muted-foreground">{s.d}</div></div>
            <Button asChild variant={i === 0 ? "default" : "outline"}><Link to={s.to}>Go <ArrowRight className="ml-1 h-4 w-4" /></Link></Button>
          </li>
        ))}
      </ol>
    </div>
  );
}
