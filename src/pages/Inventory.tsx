import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { Bot, Globe, Search } from "lucide-react";
import { PageHeader } from "@/components/AppLayout";
import { RequireTwoStep } from "@/components/RequireTwoStep";
import { IssueBadges, StatusPill } from "@/components/Badges";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase, useRows, useSave } from "@/hooks/useDb";
import { fn } from "@/integrations/supabase/client";
import { ACTIONS, DIFFICULTY, STATUS } from "@/lib/labels";
import { maskUsername } from "@shared/sites.ts";

export interface InvRow {
  id: string; site_name: string; domain: string; url: string | null; username: string; compromised: boolean; compromised_count: number; reused_count: number;
  weak: boolean; breaches: string[]; has_password: boolean; last_used_at: string | null; chosen_action: string; status: string; status_reason: string | null;
  difficulty: string | null; google_account_ids: string[]; automated_actions: string[]; updated_at: string;
  site_check: { verdict: string } | null; site_check_due: boolean; sign_in_check_due: boolean;
}

const SITE_FILTER: [string, string][] = [["problem", "Any site problem"], ["gone", "No longer exists"], ["abandoned", "Looks abandoned"], ["moved", "Moved"], ["insecure", "Not secure"], ["down", "Not answering"]];

const risk = (a: InvRow) => (a.compromised ? 100 : 0) + (a.breaches?.length ? 40 : 0) + Math.min(a.reused_count, 10) * 5 + (a.weak ? 10 : 0);

export default function Inventory() {
  const [params, setParams] = useSearchParams();
  const rows = useRows<InvRow[]>(["accounts", "inventory"], () => supabase.from("my_accounts").select("id,site_name,domain,url,username,compromised,compromised_count,reused_count,weak,breaches,has_password,last_used_at,chosen_action,status,status_reason,difficulty,google_account_ids,automated_actions,updated_at,site_check,site_check_due,sign_in_check_due").limit(5000));
  const gas = useRows<{ id: string; label: string; color: string }[]>(["google_accounts", "list"], () => supabase.from("google_accounts").select("id,label,color").order("created_at"));
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const f = (k: string) => params.get(k) ?? "all";
  const setF = (k: string, v: string) => { const p = new URLSearchParams(params); if (v === "all") p.delete(k); else p.set(k, v); setParams(p, { replace: true }); };

  const list = useMemo(() => {
    const yearsAgo = (n: number) => Date.now() - n * 365 * 86400000;
    return (rows.data ?? []).filter((a) => {
      if (q && !`${a.site_name} ${a.domain} ${a.username}`.toLowerCase().includes(q.toLowerCase())) return false;
      if (f("ga") !== "all" && !a.google_account_ids.includes(f("ga"))) return false;
      if (f("issue") === "compromised" && !a.compromised) return false;
      if (f("issue") === "reused" && !a.reused_count) return false;
      if (f("issue") === "weak" && !a.weak) return false;
      if (f("issue") === "breached" && !a.breaches?.length) return false;
      if (f("issue") === "any" && !(a.compromised || a.reused_count || a.weak || a.breaches?.length)) return false;
      if (f("status") !== "all" && a.status !== f("status")) return false;
      const sv = a.site_check?.verdict;
      if (f("site") === "problem" && !(sv && sv !== "up" && a.status !== "site_gone")) return false;
      if (!["all", "problem"].includes(f("site")) && (sv !== f("site") || a.status === "site_gone")) return false;
      if (f("action") !== "all" && a.chosen_action !== f("action")) return false;
      if (f("difficulty") !== "all" && a.difficulty !== f("difficulty")) return false;
      if (f("unused") !== "all" && !(a.last_used_at && new Date(a.last_used_at).getTime() < yearsAgo(Number(f("unused"))))) return false;
      return true;
    }).sort((a, b) => (a.status === "needs_you" ? -1 : 0) - (b.status === "needs_you" ? -1 : 0) || risk(b) - risk(a) || a.site_name.localeCompare(b.site_name));
  }, [rows.data, q, params]); // eslint-disable-line react-hooks/exhaustive-deps

  const checkSites = useSave(async () => {
    const r = await fn<{ queued: number }>("automation", { action: "site_check_all" });
    toast.success(`Checking ${r.queued} sites. Progress shows above the list.`);
  }, ["accounts"]);
  const checkSignIns = useSave(async () => {
    const r = await fn<{ queued: number }>("automation", { action: "check_all" });
    toast.success(r.queued ? `BEraced will sign in to ${r.queued} account${r.queued === 1 ? "" : "s"}, a few every five minutes. Progress shows above the list.` : "Every account with a saved password has already been checked.");
  }, ["accounts"]);
  const signingIn = (rows.data ?? []).filter((a) => a.sign_in_check_due).length;
  const checking = (rows.data ?? []).filter((a) => a.site_check_due).length + signingIn;
  // refresh while the background check works through the list
  const qc = useQueryClient();
  useEffect(() => {
    if (!checking) return;
    const t = setInterval(() => qc.invalidateQueries({ queryKey: ["accounts", "inventory"] }), 20000);
    return () => clearInterval(t);
  }, [checking, qc]);
  const problems = (rows.data ?? []).filter((a) => a.site_check && a.site_check.verdict !== "up" && a.status !== "site_gone").length;
  const bulk = useSave(async (patch: Record<string, unknown>) => {
    const ids = [...selected];
    for (let i = 0; i < ids.length; i += 200) {
      const { error } = await supabase.from("accounts").update(patch).in("id", ids.slice(i, i + 200));
      if (error) throw error;
    }
  }, ["accounts", "needs-count"]);

  const all = list.length > 0 && list.every((a) => selected.has(a.id));
  const toggleAll = () => setSelected(all ? new Set() : new Set(list.map((a) => a.id)));
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const gaById = new Map((gas.data ?? []).map((g) => [g.id, g]));

  return (
    <div>
      <PageHeader title="Accounts" subtitle="Every login from your Google accounts, riskiest first. Choose what should happen to each one; nothing is deleted until you confirm that site."
        actions={<div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={checkSites.isPending} onClick={() => checkSites.mutate(undefined)}><Globe className="mr-1 h-4 w-4" /> Find sites that no longer exist</Button>
          <RequireTwoStep what="let BEraced sign in with your saved passwords">
            <Button disabled={checkSignIns.isPending} onClick={() => checkSignIns.mutate(undefined)}><Bot className="mr-1 h-4 w-4" /> Let BEraced check what it can do</Button>
          </RequireTwoStep>
        </div>} />
      {(checking > 0 || problems > 0) && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border bg-amber-50 p-3 text-sm">
          <Globe className="h-4 w-4" />
          {checking - signingIn > 0 && <span>Checking which sites still exist: {checking - signingIn} to go (a few minutes per 50). You can leave this page.</span>}
          {signingIn > 0 && <span>BEraced is signing in to your accounts to see what it can do: {signingIn} to go (a few every five minutes). It changes nothing. You can leave this page.</span>}
          {problems > 0 && <span>{problems} account{problems === 1 ? " is" : "s are"} on sites that are gone, abandoned, moved or not secure. <button className="underline" onClick={() => setF("site", "problem")}>Show them</button></span>}
        </div>
      )}
      <div className="mb-3 flex flex-wrap gap-2">
        <div className="relative"><Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" /><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search site or username" className="w-56 pl-8" /></div>
        <Filter label="Google account" value={f("ga")} onChange={(v) => setF("ga", v)} options={(gas.data ?? []).map((g) => [g.id, g.label])} />
        <Filter label="Issue" value={f("issue")} onChange={(v) => setF("issue", v)} options={[["any", "Any issue"], ["compromised", "Leaked"], ["reused", "Reused"], ["weak", "Weak"], ["breached", "In a breach"]]} />
        <Filter label="Site" value={f("site")} onChange={(v) => setF("site", v)} options={SITE_FILTER} />
        <Filter label="Status" value={f("status")} onChange={(v) => setF("status", v)} options={Object.entries(STATUS).map(([k, v]) => [k, v.label])} />
        <Filter label="Action" value={f("action")} onChange={(v) => setF("action", v)} options={Object.entries(ACTIONS).map(([k, v]) => [k, v.label])} />
        <Filter label="Difficulty" value={f("difficulty")} onChange={(v) => setF("difficulty", v)} options={Object.entries(DIFFICULTY)} />
        <Filter label="Not used in" value={f("unused")} onChange={(v) => setF("unused", v)} options={[["1", "1+ year"], ["2", "2+ years"], ["5", "5+ years"]]} />
      </div>

      {selected.size > 0 && (
        <div className="sticky top-0 z-10 mb-3 flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3 shadow-sm">
          <span className="text-sm font-medium">{selected.size} selected:</span>
          <Select onValueChange={(v) => bulk.mutate({ chosen_action: v, status: "reviewed" }, { onSuccess: () => toast.success(`Set ${selected.size} accounts to "${ACTIONS[v].label}"`) })}>
            <SelectTrigger className="w-48"><SelectValue placeholder="Choose action…" /></SelectTrigger>
            <SelectContent>{Object.entries(ACTIONS).filter(([k]) => k !== "undecided").map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}</SelectContent>
          </Select>
          <Button size="sm" variant="outline" onClick={() => bulk.mutate({ status: "queued" }, { onSuccess: () => toast.success("Queued. The Action queue schedule will work through them, and each site still needs your approval.") })}>Add to action queue</Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
          <span className="text-xs text-muted-foreground">Bulk choices never delete anything by themselves: each site is confirmed separately.</span>
        </div>
      )}

      <div className="overflow-x-auto rounded-lg border bg-card">
        <table className="w-full text-sm">
          <thead className="border-b bg-muted/40 text-left">
            <tr>
              <th className="w-8 p-2"><Checkbox checked={all} onCheckedChange={toggleAll} aria-label="Select all shown" /></th>
              <th className="p-2">Site</th><th className="p-2">Username</th><th className="p-2">Issues</th><th className="p-2">From</th>
              <th className="p-2">Action</th><th className="p-2">Status</th>
            </tr>
          </thead>
          <tbody>
            {list.slice(0, 500).map((a) => (
              <tr key={a.id} className="border-b hover:bg-muted/30">
                <td className="p-2"><Checkbox checked={selected.has(a.id)} onCheckedChange={() => toggle(a.id)} aria-label={`Select ${a.site_name}`} /></td>
                <td className="p-2"><Link to={`/accounts/${a.id}`} className="font-medium hover:underline">{a.site_name}</Link>
                  <div className="text-xs text-muted-foreground">{a.domain}{a.difficulty ? ` · deletion ${DIFFICULTY[a.difficulty].toLowerCase()}` : ""}
                    {a.automated_actions.length > 0 && <span title="BEraced can do this automatically"> · <Bot className="inline h-3 w-3" /> automated</span>}</div></td>
                <td className="p-2 text-muted-foreground">{maskUsername(a.username)}</td>
                <td className="p-2"><IssueBadges a={a} /></td>
                <td className="p-2">{a.google_account_ids.map((g) => gaById.get(g)).filter(Boolean).map((g) => <span key={g!.id} className="mr-1 inline-block h-2.5 w-2.5 rounded-full" style={{ background: g!.color }} title={g!.label} />)}</td>
                <td className="p-2">{ACTIONS[a.chosen_action]?.label}</td>
                <td className="p-2"><StatusPill status={a.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.length > 500 && <p className="p-3 text-sm text-muted-foreground">Showing the first 500 of {list.length}. Narrow with the filters.</p>}
        {rows.data && !list.length && <p className="p-6 text-center text-muted-foreground">{rows.data.length ? "No accounts match these filters." : <>No accounts yet. <Link to="/import" className="underline">Import your passwords</Link>.</>}</p>}
      </div>
    </div>
  );
}

function Filter({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="w-44" aria-label={label}><SelectValue /></SelectTrigger>
      <SelectContent><SelectItem value="all">{label}: all</SelectItem>{options.map(([k, v]) => <SelectItem key={k} value={k}>{label}: {v}</SelectItem>)}</SelectContent>
    </Select>
  );
}
