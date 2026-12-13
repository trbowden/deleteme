import { Link } from "react-router-dom";
import { formatDistanceToNow } from "date-fns";
import { ArrowRight, CheckCircle2, Circle, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/AppLayout";
import { Stat } from "@/components/Confirm";
import { Grade, StatusPill } from "@/components/Badges";
import { Button } from "@/components/ui/button";
import { supabase, useRows, useSave } from "@/hooks/useDb";
import { fn } from "@/integrations/supabase/client";
import { useEntitlements } from "@/lib/entitlements";
import { JOBS } from "@/lib/labels";
import { PushPrompt } from "@/components/PushPrompt";
import { RequireTwoStep } from "@/components/RequireTwoStep";
import { pendingUpdates, type PasswordChange, type SyncAccount } from "@/lib/managerSync";
import { WorkInProgress, useWork } from "@/components/WorkInProgress";
import type { ScoreResult } from "@shared/score.ts";

interface GA { id: string; label: string; color: string; email: string | null; score: number | null; score_details: ScoreResult | null; last_import_at: string | null; gmail_connected_at: string | null; gmail_last_scan_at: string | null }
interface Acc { id: string; site_name: string; status: string; status_reason: string | null; compromised: boolean; reused_count: number; weak: boolean; chosen_action: string; has_password: boolean; site_checked_at: string | null; sign_in_checked_at: string | null }

interface Step { t: string; d: string; done: boolean; action: React.ReactNode }

/** The order BEraced's work makes sense in. Each step shows whether it's done and the one thing to do next. */
function Routine({ steps }: { steps: Step[] }) {
  const next = steps.findIndex((s) => !s.done);
  return (
    <section className="mb-6 rounded-lg border bg-card p-4">
      <h2 className="font-medium">Your BEraced routine</h2>
      <p className="text-sm text-muted-foreground">Work down the list once; after that, schedules keep it up to date and you come back when something needs you.</p>
      <ol className="mt-3 divide-y">
        {steps.map((s, i) => (
          <li key={s.t} className={`flex flex-wrap items-center justify-between gap-2 py-2.5 ${i === next ? "rounded-md bg-emerald-50 px-2" : ""}`}>
            <div className="flex items-start gap-2">
              {s.done ? <CheckCircle2 className="mt-0.5 h-5 w-5 text-emerald-600" /> : <Circle className={`mt-0.5 h-5 w-5 ${i === next ? "text-emerald-600" : "text-muted-foreground"}`} />}
              <div><div className="font-medium">{i + 1}. {s.t}</div><div className="text-sm text-muted-foreground">{s.d}</div></div>
            </div>
            <div className="shrink-0">{s.action}</div>
          </li>
        ))}
      </ol>
    </section>
  );
}

export default function Dashboard() {
  const gas = useRows<GA[]>(["google_accounts"], () => supabase.from("google_accounts").select("id,label,color,email,score,score_details,last_import_at,gmail_connected_at,gmail_last_scan_at").order("created_at"));
  const accs = useRows<Acc[]>(["accounts", "summary"], () => supabase.from("accounts").select("id,site_name,status,status_reason,compromised,reused_count,weak,chosen_action,has_password,site_checked_at,sign_in_checked_at").limit(5000));
  const next = useRows<{ name: string; job_type: string; next_run_at: string }[]>(["schedules", "next"], () =>
    supabase.from("schedules").select("name,job_type,next_run_at").eq("enabled", true).not("next_run_at", "is", null).order("next_run_at").limit(1));
  const ent = useEntitlements();
  const work = useWork();
  const sync = useRows<SyncAccount[]>(["accounts", "manager-sync"], () => supabase.from("accounts").select("id,site_name,domain,username,status,done_at,manager_synced_at").limit(5000));
  const changes = useRows<PasswordChange[]>(["run_items", "password-changes"], () =>
    supabase.from("run_items").select("account_id,finished_at").eq("action", "change_password").eq("status", "done").not("finished_at", "is", null).limit(5000));
  const pending = pendingUpdates(sync.data ?? [], changes.data ?? []);
  const mgrTodo = pending.changed.length + pending.remove.length;
  // the checks that cost nothing to run: leaks and score, accounts in email, sites that no longer exist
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
    const skipped = r.skipped ? ` Banks, brokers and government sites (${r.skipped}) are left for you to start from their page.` : "";
    toast.success(r.queued ? `BEraced will sign in to ${r.queued} account${r.queued === 1 ? "" : "s"}, a few every five minutes.${skipped}` : `Every account with a saved password has been checked.${skipped}`);
  }, ["accounts", "profiles"]);
  const list = accs.data ?? [];
  const live = list.filter((a) => !["done", "deactivated", "ignored", "site_gone"].includes(a.status));
  const needs = list.filter((a) => a.status === "needs_you");

  if (gas.data && !gas.data.length) {
    return (
      <div>
        <PushPrompt />
        <PageHeader title="Let's get started" subtitle="Three steps to your first security report." />
        <ol className="space-y-3">
          {[
            { t: "Add an email account", d: "Gmail, Outlook, Yahoo, iCloud or any other. Name it (Personal, Work…). Reading its mail is optional.", to: "/email-accounts" },
            { t: "Import its password list", d: "Export from your password manager (Google, Apple, 1Password, Bitwarden…) and drop the file in. About two minutes.", to: "/import" },
            { t: "Review and decide", d: "Keep and secure, remove your data, or delete: per account.", to: "/accounts" },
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

  return (
    <div>
      <PushPrompt />
      <PageHeader title="Dashboard" subtitle={`Plan: ${ent.plan.charAt(0).toUpperCase() + ent.plan.slice(1)}`}
        actions={<Button onClick={() => runAll.mutate(undefined)} disabled={runAll.isPending} title="Leak check and score, new accounts in your email, and which sites still exist">
          <RefreshCw className={`mr-2 h-4 w-4 ${runAll.isPending ? "animate-spin" : ""}`} />{runAll.isPending ? "Checking…" : "Run all checks now"}</Button>} />
      <WorkInProgress />
      <Routine steps={[
        { t: "Add your email accounts", d: `${gas.data?.length ?? 0} added. Add every address you sign up to sites with.`, done: (gas.data?.length ?? 0) > 0,
          action: <Button size="sm" variant="outline" asChild><Link to="/email-accounts">Email accounts</Link></Button> },
        { t: "Import your passwords", d: (gas.data ?? []).some((g) => g.last_import_at) ? `Last import ${formatDistanceToNow(new Date((gas.data ?? []).map((g) => g.last_import_at ?? "").sort().pop()!), { addSuffix: true })}. Import again after you save new passwords.` : "From any password manager. This is what BEraced signs in with.",
          done: (gas.data ?? []).some((g) => g.last_import_at), action: <Button size="sm" variant="outline" asChild><Link to="/import">Import</Link></Button> },
        { t: "Find accounts in your email", d: (gas.data ?? []).some((g) => g.gmail_connected_at) ? "Connected. Sign-up and receipt emails reveal accounts your password manager missed." : "Optional: connect an email account to find accounts that aren't in your password list.",
          done: (gas.data ?? []).some((g) => g.gmail_last_scan_at), action: <Button size="sm" variant="outline" asChild><Link to="/email-accounts">Connect</Link></Button> },
        { t: "Check for leaks and dead sites", d: "Leaked, reused and weak passwords, and sites that no longer exist. Free, and the schedules repeat it.",
          done: list.length > 0 && list.some((a) => a.site_checked_at), action: <Button size="sm" variant="outline" onClick={() => runAll.mutate(undefined)} disabled={runAll.isPending}>Run checks</Button> },
        { t: "Let BEraced sign in and see what it can do", d: work.s.queued ? `${work.s.queued} accounts waiting. Progress is shown above.` : "It signs in with your saved passwords, changes nothing, and reports which accounts it can delete for you. Banks and government sites are left for you.",
          done: list.some((a) => a.sign_in_checked_at) && !work.s.queued,
          action: <RequireTwoStep what="sign in with your saved passwords"><Button size="sm" variant="outline" onClick={() => checkAll.mutate(undefined)} disabled={checkAll.isPending || work.s.queued > 0}>Start</Button></RequireTwoStep> },
        { t: "Decide what happens to each account", d: needs.length ? `${needs.length} need you now.` : "Keep and secure, remove your data, or delete. Nothing is deleted until you confirm that site.",
          done: list.length > 0 && list.every((a) => a.chosen_action !== "undecided"), action: <Button size="sm" asChild><Link to="/accounts">Accounts</Link></Button> },
        { t: "Update your password manager", d: mgrTodo ? `${mgrTodo} change${mgrTodo === 1 ? "" : "s"} to make: new passwords to import, closed accounts to delete.` : "BEraced lists every new password and closed account here, so your password manager stays accurate.",
          done: list.length > 0 && !mgrTodo, action: <Button size="sm" variant="outline" asChild><Link to="/password-manager">Update</Link></Button> },
      ]} />
      <div className="grid gap-3 md:grid-cols-4">
        <Stat label="Accounts" value={list.length} sub={`${live.length} still open`} />
        <Stat label="Leaked passwords" value={<Link to="/accounts?issue=compromised" className="text-red-700 hover:underline">{live.filter((a) => a.compromised).length}</Link>} sub="Fix these first" />
        <Stat label="Reused passwords" value={<Link to="/accounts?issue=reused" className="hover:underline">{live.filter((a) => a.reused_count > 0).length}</Link>} />
        <Stat label="Weak passwords" value={<Link to="/accounts?issue=weak" className="hover:underline">{live.filter((a) => a.weak).length}</Link>} />
      </div>

      {needs.length > 0 && (
        <section className="mt-6 rounded-lg border border-amber-300 bg-amber-50 p-4">
          <h2 className="font-medium">Needs you ({needs.length})</h2>
          <ul className="mt-2 divide-y">
            {needs.slice(0, 8).map((a) => (
              <li key={a.id} className="flex items-center justify-between py-2 text-sm">
                <span><Link to={`/accounts/${a.id}`} className="font-medium hover:underline">{a.site_name}</Link> <span className="text-muted-foreground">: {a.status_reason}</span></span>
                <Button size="sm" asChild><Link to={`/accounts/${a.id}`}>Open</Link></Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <h2 className="mb-2 mt-8 font-medium">Security by email account</h2>
      <div className="grid gap-3 md:grid-cols-2">
        {gas.data?.map((g) => (
          <div key={g.id} className="rounded-lg border bg-card p-4" style={{ borderLeft: `4px solid ${g.color}` }}>
            <div className="flex items-start justify-between">
              <div><div className="font-medium">{g.label}</div><div className="text-xs text-muted-foreground">{g.email ?? "No email set"}</div></div>
              <div className="text-right"><div className="text-xs text-muted-foreground">Score</div><Grade score={g.score} /></div>
            </div>
            {g.score_details?.penalties?.length ? (
              <ul className="mt-3 space-y-1 text-sm">
                {g.score_details.penalties.slice(0, 3).map((p) => <li key={p.reason}><span className="font-medium">−{p.points}</span> {p.reason}. <span className="text-muted-foreground">{p.fix}</span></li>)}
              </ul>
            ) : <p className="mt-3 text-sm text-muted-foreground">{g.last_import_at ? "Nothing lowering the score." : "Import this account's passwords to get a score."}</p>}
            <div className="mt-3 text-xs text-muted-foreground">{g.last_import_at ? `Passwords imported ${formatDistanceToNow(new Date(g.last_import_at), { addSuffix: true })}` : <Link to="/import" className="underline">Import passwords</Link>}</div>
          </div>
        ))}
      </div>

      <div className="mt-8 grid gap-3 md:grid-cols-2">
        <div className="rounded-lg border bg-card p-4 text-sm">
          <div className="font-medium">Next scheduled run</div>
          {next.data?.[0] ? <p className="mt-1">{next.data[0].name} ({JOBS[next.data[0].job_type]?.label}) {formatDistanceToNow(new Date(next.data[0].next_run_at), { addSuffix: true })}, {new Date(next.data[0].next_run_at).toLocaleString()}</p>
            : <p className="mt-1 text-muted-foreground">No schedules yet. <Link to="/schedules" className="underline">Set one up</Link>.</p>}
        </div>
        <div className="rounded-lg border bg-card p-4 text-sm">
          <div className="font-medium">Progress</div>
          <div className="mt-2 flex flex-wrap gap-2">
            {["done", "deactivated", "request_sent", "in_progress", "queued", "needs_you", "failed"].map((s) => {
              const n = list.filter((a) => a.status === s).length;
              return n ? <Link key={s} to={`/accounts?status=${s}`} className="flex items-center gap-1"><StatusPill status={s} /> {n}</Link> : null;
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
