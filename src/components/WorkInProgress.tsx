/**
 * "BEraced at work": the round of sign-in checks (and site and password checks) as a live progress
 * view, so the user sees what BEraced is doing and what it has found. Full on the Dashboard, compact
 * on Accounts. Refreshes every 10 seconds while anything is queued or running.
 */
import { useEffect } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { Activity, Bot, CheckCircle2, Globe, KeyRound, Pause, Play, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { RequireTwoStep } from "@/components/RequireTwoStep";
import { supabase, useRows, useSave } from "@/hooks/useDb";
import { fn } from "@/integrations/supabase/client";
import { OUTCOME_WORDS, outcomeOf, summarize, timeLeft, type Outcome, type WorkRow } from "@/lib/progress";

interface Live { id: string; status: string; ai_turns: number; ai_trace: { action?: { label?: string } }[] | null; accounts: { site_name: string } | null }

const CHIP: Record<Outcome, string> = {
  can_delete: "bg-emerald-100 text-emerald-800", signed_in: "bg-sky-100 text-sky-800", password_refused: "bg-amber-100 text-amber-800",
  no_account: "bg-slate-100 text-slate-700", needs_you: "bg-violet-100 text-violet-800", failed: "bg-red-100 text-red-700",
};
const CHIP_LABEL: Record<Outcome, string> = {
  can_delete: "can delete", signed_in: "signed in", password_refused: "password refused", no_account: "no account", needs_you: "needs you", failed: "didn't finish",
};

export function useWork() {
  const profile = useRows<{ sign_in_checks_paused: boolean; sign_in_batch_at: string | null }>(["profiles", "work"], async () => {
    const { data: u } = await supabase.auth.getUser();
    return supabase.from("profiles").select("sign_in_checks_paused, sign_in_batch_at").eq("id", u.user?.id ?? "").maybeSingle();
  });
  const rows = useRows<WorkRow[]>(["accounts", "work"], () => supabase.from("my_accounts")
    .select("id,site_name,domain,has_password,password_checked_at,site_check_due,sign_in_check_due,sign_in_check,sign_in_checked_at").limit(5000));
  const live = useRows<Live[]>(["run_items", "work"], () => supabase.from("run_items")
    .select("id,status,ai_turns,ai_trace,accounts(site_name)").eq("action", "sign_in_check").in("status", ["queued", "running"]).order("queued_at").limit(5) as unknown as PromiseLike<{ data: Live[] | null; error: { message: string } | null }>);
  const s = summarize(rows.data ?? [], profile.data?.sign_in_batch_at ?? null);
  const paused = Boolean(profile.data?.sign_in_checks_paused);
  const busy = s.queued + s.sitesQueued + (live.data?.length ?? 0) > 0;
  const qc = useQueryClient();
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => {
      qc.invalidateQueries({ queryKey: ["accounts", "work"] });
      qc.invalidateQueries({ queryKey: ["run_items", "work"] });
    }, 10000);
    return () => clearInterval(t);
  }, [busy, qc]);
  return { s, paused, busy, live: live.data ?? [], loaded: Boolean(rows.data) };
}

export function WorkInProgress({ variant = "full" }: { variant?: "full" | "compact" }) {
  const { s, paused, live } = useWork();
  const pause = useSave(async (p: boolean) => {
    await fn("automation", { action: "check_pause", paused: p });
    toast.success(p ? "Paused. Nothing new starts until you resume." : "Resumed. BEraced picks up where it left off.");
  }, ["profiles", "accounts"]);

  const active = s.queued > 0 || live.length > 0;
  if (!active && !s.done && !s.sitesQueued) return null;
  const running = live.filter((r) => r.status === "running");
  const stepOf = (r: Live) => r.ai_trace?.[r.ai_trace.length - 1]?.action?.label;
  const found = s.tally.can_delete + s.tally.signed_in;

  const pauseButton = active && (paused
    ? <RequireTwoStep what="sign in with your saved passwords"><Button size="sm" onClick={() => pause.mutate(false)} disabled={pause.isPending}><Play className="mr-1 h-4 w-4" />Resume</Button></RequireTwoStep>
    : <Button size="sm" variant="outline" onClick={() => pause.mutate(true)} disabled={pause.isPending}><Pause className="mr-1 h-4 w-4" />Pause</Button>);

  const headline = !active ? `BEraced checked ${s.done} account${s.done === 1 ? "" : "s"}`
    : paused ? `Paused: ${s.done} of ${s.total} accounts checked`
    : `BEraced is checking your accounts: ${s.done} of ${s.total} done`;

  const bar = (
    <div className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-muted">
      <div className={`h-full rounded-full transition-all ${paused ? "bg-amber-400" : "bg-emerald-500"}`} style={{ width: `${Math.max(active ? 2 : 0, s.pct)}%` }} />
    </div>
  );

  if (variant === "compact") {
    return (
      <div className="mb-3 rounded-lg border bg-card p-3 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-medium"><Activity className={`h-4 w-4 ${active && !paused ? "animate-pulse text-emerald-600" : ""}`} />{headline}</div>
          <div className="flex items-center gap-2">{pauseButton}<Button size="sm" variant="ghost" asChild><Link to="/">See progress</Link></Button></div>
        </div>
        {s.total > 0 && bar}
        {s.sitesQueued > 0 && <p className="mt-2 text-muted-foreground"><Globe className="mr-1 inline h-3.5 w-3.5" />Checking which sites still exist: {s.sitesQueued} to go.</p>}
      </div>
    );
  }

  return (
    <section className="mb-6 rounded-xl border-2 border-emerald-200 bg-gradient-to-b from-emerald-50 to-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-emerald-700">
            <span className={`h-2 w-2 rounded-full ${active && !paused ? "animate-pulse bg-emerald-500" : paused ? "bg-amber-400" : "bg-slate-400"}`} />
            {active ? (paused ? "Paused" : "BEraced at work") : "Last round"}
          </div>
          <h2 className="mt-1 text-lg font-semibold">{headline}</h2>
          <p className="text-sm text-muted-foreground">
            {active && !paused && `It signs in to a few accounts every five minutes, looks through the settings and changes nothing. ${s.queued} to go, ${timeLeft(s.minutesLeft)} left. You can close this page.`}
            {active && paused && `${s.queued} accounts are waiting. Nothing new starts until you resume.`}
            {!active && s.lastResultAt && `Finished ${formatDistanceToNow(new Date(s.lastResultAt), { addSuffix: true })}.`}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className="text-right"><div className="text-3xl font-bold tabular-nums">{s.pct}%</div></div>
          {pauseButton}
        </div>
      </div>
      {bar}

      <div className="mt-4 grid gap-3 md:grid-cols-3">
        <div className="rounded-lg border bg-card p-3">
          <div className="text-xs text-muted-foreground">BEraced can delete for you</div>
          <div className="flex items-center gap-2 text-2xl font-semibold text-emerald-700"><Trash2 className="h-5 w-5" />{s.tally.can_delete}</div>
          <div className="text-xs text-muted-foreground">accounts it signed in to and found a way to close</div>
        </div>
        <div className="rounded-lg border bg-card p-3">
          <div className="text-xs text-muted-foreground">Signed in and checked</div>
          <div className="flex items-center gap-2 text-2xl font-semibold"><CheckCircle2 className="h-5 w-5 text-sky-600" />{found}</div>
          <div className="text-xs text-muted-foreground">your saved password still works there</div>
        </div>
        <div className="rounded-lg border bg-card p-3">
          <div className="text-xs text-muted-foreground">Worth a look</div>
          <div className="flex items-center gap-2 text-2xl font-semibold text-amber-700"><KeyRound className="h-5 w-5" />{s.tally.password_refused + s.tally.needs_you}</div>
          <div className="text-xs text-muted-foreground">password refused, or the site asked for a code</div>
        </div>
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div>
          <h3 className="mb-2 text-sm font-medium">Now checking</h3>
          {running.length ? (
            <ul className="space-y-1.5 text-sm">
              {running.map((r) => (
                <li key={r.id} className="flex items-start gap-2">
                  <Bot className="mt-0.5 h-4 w-4 animate-pulse text-emerald-600" />
                  <span><span className="font-medium">{r.accounts?.site_name ?? "An account"}</span>
                    <span className="text-muted-foreground">: step {r.ai_turns || 1}{stepOf(r) ? `, ${stepOf(r)}` : ""}</span></span>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted-foreground">{active ? (paused ? "Nothing while paused." : "The next few start within five minutes.") : "Nothing right now."}</p>}
          <div className="mt-3 flex flex-wrap gap-1.5">
            {(Object.keys(s.tally) as Outcome[]).filter((k) => s.tally[k]).map((k) => (
              <span key={k} className={`rounded-full px-2 py-0.5 text-xs ${CHIP[k]}`}>{s.tally[k]} {CHIP_LABEL[k]}</span>
            ))}
          </div>
          {(s.sitesQueued > 0 || s.passwordsQueued > 0) && (
            <ul className="mt-3 space-y-1 text-xs text-muted-foreground">
              {s.sitesQueued > 0 && <li><Globe className="mr-1 inline h-3.5 w-3.5" />Checking which sites still exist: {s.sitesQueued} to go.</li>}
              {s.passwordsQueued > 0 && <li><KeyRound className="mr-1 inline h-3.5 w-3.5" />Checking passwords against known leaks: {s.passwordsQueued} to go.</li>}
            </ul>
          )}
        </div>
        <div>
          <h3 className="mb-2 text-sm font-medium">Latest results</h3>
          {s.recent.length ? (
            <ul className="divide-y rounded-lg border bg-card text-sm">
              {s.recent.map((r) => {
                const o = outcomeOf(r.sign_in_check!);
                return (
                  <li key={r.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
                    <Link to={`/accounts/${r.id}`} className="truncate hover:underline"><span className="font-medium">{r.site_name}</span> <span className="text-muted-foreground">{OUTCOME_WORDS[o]}</span></Link>
                    <span className="shrink-0 text-xs text-muted-foreground">{r.sign_in_checked_at ? formatDistanceToNow(new Date(r.sign_in_checked_at), { addSuffix: true }) : ""}</span>
                  </li>
                );
              })}
            </ul>
          ) : <p className="text-sm text-muted-foreground">Results appear here as each account is checked.</p>}
          {s.done > 0 && <Button size="sm" variant="link" className="px-0" asChild><Link to="/accounts">See every account</Link></Button>}
        </div>
      </div>
    </section>
  );
}
