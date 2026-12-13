/**
 * "BEraced at work": the round of sign-in checks (and site and password checks) as a live progress
 * view, so the user sees what BEraced is doing and what it has found. Full on the Dashboard, compact
 * on Accounts. Refreshes every 10 seconds while anything is queued or running.
 */
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { formatDistanceToNow } from "date-fns";
import { Activity, BookOpen, Bot, CheckCircle2, Clock, Globe, KeyRound, Loader2, Pause, Play, Trash2 } from "lucide-react";
import { toast } from "@/lib/notes";
import { Button } from "@/components/ui/button";
import { RequireTwoStep } from "@/components/RequireTwoStep";
import { supabase, useRows, useSave } from "@/hooks/useDb";
import { fn } from "@/integrations/supabase/client";
import { CHECKS_PER_TICK, outcomeOf, summarize, timeLeft, type Outcome, type WorkRow } from "@/lib/progress";

interface Live { id: string; status: string; current_step: string | null; started_at: string | null; queued_at: string; accounts: { site_name: string; domain: string } | null }
interface Ev { id: number; kind: string; message: string; created_at: string; account_id: string | null }

/** A hand check takes about this long a site: find the sign-in page, sign in, look through the settings. */
const HAND_MINUTES = 5;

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
    .select("id,status,current_step,started_at,queued_at,accounts(site_name,domain)").eq("action", "sign_in_check").in("status", ["queued", "running"]).order("queued_at").limit(12) as unknown as PromiseLike<{ data: Live[] | null; error: { message: string } | null }>);
  // what the robot is doing, as it reports it (runner/src/builtin.ts say())
  const events = useRows<Ev[]>(["account_events", "work"], () => supabase.from("account_events")
    .select("id,kind,message,created_at,account_id").in("kind", ["run_step", "check_report", "run_queued"]).order("created_at", { ascending: false }).limit(14));
  const learned = useRows<{ id: string }[]>(["recipes", "sign-in-learned"], () => supabase.from("recipes").select("id").eq("action", "sign_in_check").eq("status", "active"));
  const s = summarize(rows.data ?? [], profile.data?.sign_in_batch_at ?? null);
  const paused = Boolean(profile.data?.sign_in_checks_paused);
  const busy = s.queued + s.sitesQueued + (live.data?.length ?? 0) > 0;
  const qc = useQueryClient();
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => {
      qc.invalidateQueries({ queryKey: ["accounts", "work"] });
      qc.invalidateQueries({ queryKey: ["run_items", "work"] });
      qc.invalidateQueries({ queryKey: ["account_events", "work"] });
    }, 5000);
    return () => clearInterval(t);
  }, [busy, qc]);
  const nextUp = (rows.data ?? []).filter((r) => r.sign_in_check_due).slice(0, 6).map((r) => r.site_name);
  return { s, paused, busy, live: live.data ?? [], events: events.data ?? [], learned: learned.data?.length ?? 0, nextUp, loaded: Boolean(rows.data) };
}

export function WorkInProgress({ variant = "full" }: { variant?: "full" | "compact" }) {
  const { s, paused, live, events, learned, nextUp } = useWork();
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  const pause = useSave(async (p: boolean) => {
    await fn("automation", { action: "check_pause", paused: p });
    toast.success(p ? "Paused. Nothing new starts until you resume." : "Resumed. BEraced picks up where it left off.");
  }, ["profiles", "accounts"]);

  const active = s.queued > 0 || live.length > 0;
  if (!active && !s.done && !s.sitesQueued) return null;
  const running = live.filter((r) => r.status === "running");
  const found = s.tally.can_delete + s.tally.signed_in;

  const pauseButton = active && (paused
    ? <RequireTwoStep what="sign in with your saved passwords"><Button size="sm" onClick={() => pause.mutate(false)} disabled={pause.isPending}><Play className="mr-1 h-4 w-4" />Resume</Button></RequireTwoStep>
    : <Button size="sm" variant="outline" onClick={() => pause.mutate(true)} disabled={pause.isPending}><Pause className="mr-1 h-4 w-4" />Pause</Button>);

  const headline = !active ? `BEraced checked ${s.done} account${s.done === 1 ? "" : "s"}`
    : paused ? `Paused: ${s.done} of ${s.total} accounts checked`
    : `BEraced is checking your accounts: ${s.done} of ${s.total} done`;

  const bar = (
    <div className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-muted">
      <div className={`h-full rounded-full transition-all duration-700 ${paused ? "bg-amber-400" : "bg-emerald-500"}`}
        style={{ width: `${Math.max(active ? 2 : 0, s.pct)}%`, ...(active && !paused ? { backgroundImage: "linear-gradient(45deg,rgba(255,255,255,.25) 25%,transparent 25%,transparent 50%,rgba(255,255,255,.25) 50%,rgba(255,255,255,.25) 75%,transparent 75%)", backgroundSize: "1rem 1rem", animation: "beraced-stripes 1s linear infinite" } : {}) }} />
    </div>
  );

  if (variant === "compact") {
    return (
      <div className="mb-3 rounded-lg border bg-card p-3 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-medium"><Activity className={`h-4 w-4 ${active && !paused ? "animate-pulse text-emerald-600" : ""}`} />{headline}</div>
          <div className="flex items-center gap-2">{pauseButton}<Button size="sm" variant="ghost" asChild><Link to="/dashboard">See progress</Link></Button></div>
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
            {active && !paused && `BEraced is signing in to up to ${CHECKS_PER_TICK} of your accounts at once, reading their settings and changing nothing. ${s.queued} to go, ${timeLeft(s.minutesLeft)} left. You can close this page; it keeps working.`}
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

      <style>{"@keyframes beraced-stripes{from{background-position:1rem 0}to{background-position:0 0}}"}</style>
      <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-6">
        <Tile icon={<CheckCircle2 className="h-4 w-4 text-sky-600" />} label="Accounts checked" value={s.done} sub={`of ${s.total || s.done}`} />
        <Tile icon={<Bot className="h-4 w-4 text-emerald-600" />} label="Signed in" value={found} sub="password still works" />
        <Tile icon={<Trash2 className="h-4 w-4 text-emerald-700" />} label="Way to close found" value={s.closeFound} sub="settings, help page or privacy contact" tone="text-emerald-700" />
        <Tile icon={<KeyRound className="h-4 w-4 text-amber-600" />} label="Worth a look" value={s.tally.password_refused + s.tally.needs_you} sub="refused, or needs you" tone="text-amber-700" />
        <Tile icon={<Clock className="h-4 w-4 text-violet-600" />} label="Your time saved" value={hours(s.done * HAND_MINUTES)} sub={`about ${HAND_MINUTES} min a site by hand`} />
        <Tile icon={<BookOpen className="h-4 w-4 text-slate-600" />} label="Sites BEraced knows" value={learned} sub="learned sign-ins, shared" />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <div className="lg:col-span-1">
          <h3 className="mb-2 flex items-center gap-2 text-sm font-medium">Working right now {running.length > 0 && <span className="rounded-full bg-emerald-100 px-2 text-xs text-emerald-800">{running.length} at once</span>}</h3>
          {running.length ? (
            <ul className="space-y-2 text-sm">
              {running.map((r) => (
                <li key={r.id} className="rounded-md border bg-card p-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 font-medium"><Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-600" />{r.accounts?.site_name ?? "An account"}</span>
                    <span className="text-xs tabular-nums text-muted-foreground">{elapsed(r.started_at ?? r.queued_at)}</span>
                  </div>
                  <div className="mt-0.5 truncate text-xs text-muted-foreground">{r.current_step ?? "Starting a private browser"}</div>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted-foreground">{active ? (paused ? "Nothing while paused." : "The next group starts within five minutes.") : "Nothing right now."}</p>}
          {active && !paused && nextUp.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Next up: {nextUp.join(", ")}{s.queued > nextUp.length ? ` and ${s.queued - nextUp.length} more` : ""}.</p>}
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
          <h3 className="mb-2 text-sm font-medium">Live activity</h3>
          {events.length ? (
            <ol className="relative space-y-1.5 border-l pl-3 text-sm">
              {events.map((e, i) => (
                <li key={e.id} className={i === 0 && active ? "animate-in fade-in" : ""}>
                  <span className={`absolute -left-1 mt-1.5 h-2 w-2 rounded-full ${e.kind === "check_report" ? "bg-emerald-500" : "bg-slate-300"}`} />
                  <span className={e.kind === "check_report" ? "font-medium" : ""}>{e.message}</span>
                  <span className="ml-1 text-xs text-muted-foreground">{ago(e.created_at)}</span>
                </li>
              ))}
            </ol>
          ) : <p className="text-sm text-muted-foreground">Each step BEraced takes shows here as it happens.</p>}
        </div>
        <div>
          <h3 className="mb-2 text-sm font-medium">Latest results</h3>
          {s.recent.length ? (
            <ul className="divide-y rounded-lg border bg-card text-sm">
              {s.recent.map((r) => {
                const o = outcomeOf(r.sign_in_check!);
                return (
                  <li key={r.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
                    <Link to={`/accounts/${r.id}`} className="min-w-0 truncate hover:underline"><span className="font-medium">{r.site_name}</span> <span className={`ml-1 rounded-full px-1.5 py-0.5 text-xs ${CHIP[o]}`}>{CHIP_LABEL[o]}</span></Link>
                    <span className="shrink-0 text-xs text-muted-foreground">{r.sign_in_checked_at ? ago(r.sign_in_checked_at) : ""}</span>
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

function Tile({ icon, label, value, sub, tone = "" }: { icon: React.ReactNode; label: string; value: React.ReactNode; sub: string; tone?: string }) {
  return (
    <div className="rounded-lg border bg-card p-3">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">{icon}{label}</div>
      <div className={`mt-1 text-2xl font-semibold tabular-nums ${tone}`}>{value}</div>
      <div className="text-xs text-muted-foreground">{sub}</div>
    </div>
  );
}

function hours(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = minutes / 60;
  return `${h < 10 ? h.toFixed(1) : Math.round(h)} h`;
}

function elapsed(from: string): string {
  const s = Math.max(0, Math.floor((Date.now() - new Date(from).getTime()) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function ago(at: string): string {
  const s = Math.max(0, Math.floor((Date.now() - new Date(at).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return formatDistanceToNow(new Date(at), { addSuffix: true });
}
