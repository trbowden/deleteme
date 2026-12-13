/**
 * People-search sites (Tim, 2026-12-13): the biggest data brokers' own opt-out pages, one tick each, and
 * California's DROP for residents there. The user opts out on each site; BEraced keeps the list.
 */
import { ExternalLink } from "lucide-react";
import { toast } from "@/lib/notes";
import { PageHeader } from "@/components/AppLayout";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { supabase, useRows, useSave } from "@/hooks/useDb";
import { useAuth } from "@/lib/auth";
import { BROKERS, CALIFORNIA_DROP, RECHECK_DAYS } from "@/lib/brokers";

export default function PeopleSearch() {
  const { profile } = useAuth();
  const done = useRows<{ broker: string; done_at: string }[]>(["broker_optouts"], () => supabase.from("broker_optouts").select("broker,done_at"));
  const toggle = useSave(async ({ id, on }: { id: string; on: boolean }) => {
    const { data: u } = await supabase.auth.getUser();
    const q = on
      ? supabase.from("broker_optouts").upsert({ user_id: u.user!.id, broker: id, done_at: new Date().toISOString() })
      : supabase.from("broker_optouts").delete().eq("broker", id);
    const { error } = await q;
    if (error) throw error;
  }, ["broker_optouts"]);
  const at = new Map((done.data ?? []).map((d) => [d.broker, d.done_at]));
  const stale = (d?: string) => d && Date.now() - new Date(d).getTime() > RECHECK_DAYS * 86400000;
  const count = BROKERS.filter((b) => at.has(b.id) && !stale(at.get(b.id))).length;
  const californian = profile?.region === "CA" && profile?.country === "US";
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="People-search sites" subtitle="These sites sell your name, address, phone and relatives to anyone who searches. Each has its own opt-out page. BEraced lists the biggest ones and keeps track; you opt out on each site (a few minutes each)." />
      {californian && (
        <div className="mb-4 rounded-lg border border-emerald-300 bg-emerald-50 p-4">
          <div className="font-medium">You live in California: one request does them all</div>
          <p className="text-sm text-muted-foreground">California's free Delete Request and Opt-out Platform (DROP) sends one deletion request to every registered data broker.</p>
          <Button size="sm" className="mt-2" asChild><a href={CALIFORNIA_DROP} target="_blank" rel="noreferrer"><ExternalLink className="mr-1 h-4 w-4" /> Open DROP</a></Button>
        </div>
      )}
      <p className="mb-2 text-sm text-muted-foreground">{count} of {BROKERS.length} done. Listings often come back, so BEraced asks you to check again after {RECHECK_DAYS} days.</p>
      <ul className="divide-y rounded-lg border bg-card">
        {BROKERS.map((b) => {
          const d = at.get(b.id);
          return (
            <li key={b.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
              <label className="flex min-w-0 items-start gap-3">
                <Checkbox className="mt-1" checked={Boolean(d) && !stale(d)} onCheckedChange={(v) => toggle.mutate({ id: b.id, on: v === true }, { onSuccess: () => v === true && toast.success(`${b.name}: done`) })} aria-label={`${b.name} done`} />
                <span>
                  <span className="font-medium">{b.name}</span>{b.covers ? <span className="text-sm text-muted-foreground"> (also {b.covers})</span> : null}
                  <span className="block text-sm text-muted-foreground">{stale(d) ? `Done over ${RECHECK_DAYS} days ago: check again.` : b.note}</span>
                </span>
              </label>
              <Button size="sm" variant="outline" asChild><a href={b.url} target="_blank" rel="noreferrer"><ExternalLink className="mr-1 h-4 w-4" /> Opt out</a></Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
