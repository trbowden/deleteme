import { useState } from "react";
import { Link } from "react-router-dom";
import { format, formatDistanceToNow } from "date-fns";
import { PageHeader } from "@/components/AppLayout";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { supabase, useRows } from "@/hooks/useDb";
import { JOBS } from "@/lib/labels";
import { cn } from "@/lib/utils";

interface Event { id: number; account_id: string | null; kind: string; message: string; created_at: string; accounts: { site_name: string } | null }
interface Run {
  id: string; job_type: string; trigger: string; status: string; started_at: string; finished_at: string | null;
  summary: Record<string, unknown>; report: string | null; schedules: { name: string } | null;
}

const RUN_TONE: Record<string, string> = {
  running: "bg-blue-100 text-blue-900", done: "bg-emerald-100 text-emerald-900", needs_you: "bg-amber-100 text-amber-900",
  failed: "bg-red-100 text-red-900", cancelled: "bg-slate-100 text-slate-600",
};
const RUN_LABEL: Record<string, string> = { running: "Running", done: "Finished", needs_you: "Needs you", failed: "Failed", cancelled: "Cancelled" };
const KIND: Record<string, string> = {
  imported: "Import", scan: "Scan", action_chosen: "Choice", run_step: "Automation", vault_read: "Password shown", letter: "Request",
  billing: "Billing", settings: "Settings", approval: "Approval", gmail: "Gmail", admin: "Admin",
};

export default function Activity() {
  const [limit, setLimit] = useState(100);
  const [report, setReport] = useState<Run | null>(null);
  const events = useRows<Event[]>(["account_events", limit], () =>
    supabase.from("account_events").select("*, accounts(site_name)").order("created_at", { ascending: false }).limit(limit));
  const runs = useRows<Run[]>(["runs"], () =>
    supabase.from("runs").select("*, schedules(name)").order("started_at", { ascending: false }).limit(100));

  return (
    <div>
      <PageHeader title="Activity" subtitle="Everything DeleteMe did and every time a password was shown. Nothing here can be edited or removed." />
      <Tabs defaultValue="runs">
        <TabsList><TabsTrigger value="runs">Scheduled and manual runs</TabsTrigger><TabsTrigger value="log">Full log</TabsTrigger></TabsList>
        <TabsContent value="runs">
          {runs.data?.length === 0 && <p className="p-4 text-sm text-muted-foreground">Nothing has run yet. Set up a schedule on the <Link className="underline" to="/schedules">Schedules</Link> page or press Run now there.</p>}
          <div className="divide-y rounded-lg border">
            {(runs.data ?? []).map((r) => (
              <div key={r.id} className="flex flex-wrap items-center gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{r.schedules?.name ?? JOBS[r.job_type]?.label ?? r.job_type}</div>
                  <div className="text-xs text-muted-foreground">
                    {r.trigger === "manual" ? "Started by you" : "On schedule"} · {format(new Date(r.started_at), "d MMM yyyy, h:mm a")}
                    {r.finished_at && ` · took ${Math.max(1, Math.round((+new Date(r.finished_at) - +new Date(r.started_at)) / 1000))}s`}
                  </div>
                </div>
                <span className={cn("rounded px-2 py-0.5 text-xs", RUN_TONE[r.status])}>{RUN_LABEL[r.status] ?? r.status}</span>
                {(r.report || Object.keys(r.summary ?? {}).length > 0) && <Button size="sm" variant="outline" onClick={() => setReport(r)}>Report</Button>}
              </div>
            ))}
          </div>
        </TabsContent>
        <TabsContent value="log">
          <div className="divide-y rounded-lg border text-sm">
            {(events.data ?? []).map((e) => (
              <div key={e.id} className="flex gap-3 p-2.5">
                <span className="w-28 shrink-0 text-xs text-muted-foreground" title={format(new Date(e.created_at), "PPpp")}>{formatDistanceToNow(new Date(e.created_at), { addSuffix: true })}</span>
                <span className={cn("w-28 shrink-0 text-xs", e.kind === "vault_read" ? "font-medium text-amber-800" : "text-muted-foreground")}>{KIND[e.kind] ?? e.kind}</span>
                <span className="min-w-0 flex-1">
                  {e.accounts && e.account_id && <Link className="mr-1 font-medium underline" to={`/accounts/${e.account_id}`}>{e.accounts.site_name}:</Link>}
                  {e.message}
                </span>
              </div>
            ))}
          </div>
          {(events.data?.length ?? 0) >= limit && <Button className="mt-3" variant="outline" onClick={() => setLimit(limit + 200)}>Show more</Button>}
        </TabsContent>
      </Tabs>
      {report && (
        <Dialog open onOpenChange={(o) => !o && setReport(null)}>
          <DialogContent className="max-w-xl">
            <DialogHeader><DialogTitle>{report.schedules?.name ?? JOBS[report.job_type]?.label}: {format(new Date(report.started_at), "d MMM yyyy")}</DialogTitle></DialogHeader>
            {report.report && <pre className="max-h-96 overflow-auto whitespace-pre-wrap font-sans text-sm">{report.report}</pre>}
            {Object.keys(report.summary ?? {}).length > 0 && (
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                {Object.entries(report.summary).map(([k, v]) => (
                  <div key={k} className="contents"><dt className="text-muted-foreground">{k.replace(/_/g, " ")}</dt><dd className="tabular-nums">{typeof v === "object" ? JSON.stringify(v) : String(v)}</dd></div>
                ))}
              </dl>
            )}
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
