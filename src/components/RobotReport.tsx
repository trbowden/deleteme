import { supabase, useRows } from "@/hooks/useDb";

/** The robot's targets (Tim, 2026-12-13). See CLAUDE.md "Robot success rate". */
const TARGETS = { answer: 70, close: 80 };

interface Report {
  days: number; checked: number; answered: number; allowing?: number; signed_in: number;
  failing_sites?: { domain: string; problem: string; n: number }[]; by_problem: Record<string, number>;
  open_live: number; close_known: number; learned_sites: number;
}

const WORDS: Record<string, string> = {
  none: "signed in", password_refused: "password refused (a real answer)", no_account: "no account (a real answer)", needs_code: "asked for a code (a real answer)",
  captcha: "puzzle (CAPTCHA)", blocked: "site turned the robot away", no_form: "couldn't find the sign-in form", unclear: "sent the password, answer unclear",
  unreachable: "couldn't open the site", other_domain: "signs in through another company (a real answer)", other: "other (older checks)",
};

const pct = (a: number, b: number) => (b ? Math.round((100 * a) / b) : 0);

/** Admin: how well the robot is doing against its targets, from every user's checks (counts only). */
export function RobotReport() {
  const r = useRows<Report>(["robot_report"], () => supabase.rpc("robot_report", { p_days: 7 }));
  if (!r.data) return <p className="text-muted-foreground">Loading…</p>;
  const d = r.data;
  // the target counts only sites that allow robots: no puzzle, not turned away (Tim, 2026-12-14)
  const base = d.allowing ?? d.checked;
  const answer = pct(d.answered, base);
  const close = pct(d.close_known, d.open_live);
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Meter title="Definite answer" value={answer} target={TARGETS.answer}
          note={`${d.answered} of ${base} sign-in checks in the last ${d.days} days on sites that allow robots signed in, or the site said the password was refused, there's no account, it asked for a code, or it signs in through another company. Sites with a puzzle or that turned the robot away (${d.checked - base}) are left out. Of all ${d.checked} checks: ${pct(d.answered, d.checked)}%.`} />
        <Meter title="Way to close known" value={close} target={TARGETS.close}
          note={`${d.close_known} of ${d.open_live} open accounts on working sites have a known way to close: account settings, a help page, a request form or a privacy email.`} />
      </div>
      <div className="rounded-lg border bg-card p-4">
        <h3 className="mb-2 font-medium">What happened on each check</h3>
        <ul className="space-y-1 text-sm">
          {Object.entries(d.by_problem).sort((a, b) => b[1] - a[1]).map(([k, n]) => (
            <li key={k} className="flex justify-between gap-4"><span>{WORDS[k] ?? k}</span><span className="tabular-nums">{n} ({pct(n, d.checked)}%)</span></li>
          ))}
          {!d.checked && <li className="text-muted-foreground">No checks in the last {d.days} days.</li>}
        </ul>
        {!!d.failing_sites?.length && (
          <details className="mt-3 text-sm">
            <summary className="cursor-pointer font-medium">Sites that failed most ({d.failing_sites.length})</summary>
            <ul className="mt-2 space-y-1">
              {d.failing_sites.map((f) => (
                <li key={f.domain + f.problem} className="flex justify-between gap-4"><span>{f.domain} <span className="text-muted-foreground">({WORDS[f.problem] ?? f.problem})</span></span><span className="tabular-nums">{f.n}</span></li>
              ))}
            </ul>
          </details>
        )}
        <p className="mt-3 text-sm text-muted-foreground">Sites with a learned sign-in, shared by everyone: {d.learned_sites}.</p>
      </div>
    </div>
  );
}

function Meter({ title, value, target, note }: { title: string; value: number; target: number; note: string }) {
  const ok = value >= target;
  return (
    <div className="rounded-lg border bg-card p-4">
      <div className="flex items-baseline justify-between"><h3 className="font-medium">{title}</h3><span className={`text-2xl font-semibold ${ok ? "text-emerald-700" : "text-amber-700"}`}>{value}%</span></div>
      <div className="mt-2 h-2 rounded bg-muted"><div className={`h-2 rounded ${ok ? "bg-emerald-600" : "bg-amber-500"}`} style={{ width: `${Math.min(100, value)}%` }} /></div>
      <p className="mt-1 text-xs text-muted-foreground">Target {target}%. {ok ? "Met." : "Not met yet."}</p>
      <p className="mt-2 text-sm text-muted-foreground">{note}</p>
    </div>
  );
}
