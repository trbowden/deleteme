import { Link } from "react-router-dom";
import { formatDistanceToNow } from "date-fns";
import { ArrowRight, RefreshCw } from "lucide-react";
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
import type { ScoreResult } from "@shared/score.ts";

interface GA { id: string; label: string; color: string; email: string | null; score: number | null; score_details: ScoreResult | null; last_import_at: string | null }
interface Acc { id: string; site_name: string; status: string; status_reason: string | null; compromised: boolean; reused_count: number; weak: boolean; chosen_action: string }

export default function Dashboard() {
  const gas = useRows<GA[]>(["google_accounts"], () => supabase.from("google_accounts").select("id,label,color,email,score,score_details,last_import_at").order("created_at"));
  const accs = useRows<Acc[]>(["accounts", "summary"], () => supabase.from("accounts").select("id,site_name,status,status_reason,compromised,reused_count,weak,chosen_action"));
  const next = useRows<{ name: string; job_type: string; next_run_at: string }[]>(["schedules", "next"], () =>
    supabase.from("schedules").select("name,job_type,next_run_at").eq("enabled", true).not("next_run_at", "is", null).order("next_run_at").limit(1));
  const ent = useEntitlements();
  const scan = useSave(() => fn("jobs", { mode: "run_job", job_type: "security_scan" }), ["google_accounts", "accounts"]);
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
            { t: "Connect a Google account", d: "Name it (Personal, Work…). Gmail access is optional.", to: "/google-accounts" },
            { t: "Import its password list", d: "Export from Google Password Manager and drop the file in. About two minutes.", to: "/import" },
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
        actions={<Button variant="outline" onClick={() => scan.mutate(undefined, { onSuccess: (r: { report?: string }) => { toast.success(r?.report ?? "Scan finished"); } })} disabled={scan.isPending}>
          <RefreshCw className={`mr-2 h-4 w-4 ${scan.isPending ? "animate-spin" : ""}`} />{scan.isPending ? "Scanning…" : "Scan all now"}</Button>} />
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

      <h2 className="mb-2 mt-8 font-medium">Security by Google account</h2>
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
