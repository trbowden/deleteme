import { useState } from "react";
import { Navigate } from "react-router-dom";
import { toast } from "@/lib/notes";
import { Plus, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/AppLayout";
import { Confirm } from "@/components/Confirm";
import { RequireTwoStep } from "@/components/RequireTwoStep";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { supabase, useRows, useSave } from "@/hooks/useDb";
import { useAuth } from "@/lib/auth";
import type { Plan } from "@/components/Pricing";
import { AdminUsers } from "@/pages/AdminUsers";
import { RobotReport } from "@/components/RobotReport";

interface PF { plan_id: string; feature_key: string; enabled: boolean; limit_value: number | null; addon_price_month_cents: number | null }
interface Feature { key: string; name: string; sort: number }
interface Recipe { id: string; domain: string; action: string; version: number; status: string; steps: unknown; checksum: string; last_success_at: string | null; last_failure_at: string | null; failure_note: string | null; source: string; review_note: string | null }
interface Notice { id: string; country: string; region: string | null; severity: string; title: string; body: string; sort: number }

const dollars = (c: number | null) => (c == null ? "" : (c / 100).toString());
const cents = (v: string) => (v.trim() === "" ? null : Math.round(Number(v) * 100));
const upd = (table: string, match: Record<string, unknown>, patch: Record<string, unknown>) => async () => {
  let q = supabase.from(table).update(patch);
  for (const [k, v] of Object.entries(match)) q = q.eq(k, v as string);
  const { error } = await q;
  if (error) throw error;
};

export default function Admin() {
  const { profile } = useAuth();
  if (!profile?.is_admin) return <Navigate to="/dashboard" replace />;
  return (
    <div>
      <PageHeader title="Admin" subtitle="People and subscriptions, plans and prices, site recipes and location notes. Changes apply straight away." />
      <RequireTwoStep what="open admin settings">
        <Tabs defaultValue="users">
          <TabsList><TabsTrigger value="users">People</TabsTrigger><TabsTrigger value="plans">Plans</TabsTrigger><TabsTrigger value="robot">Robot</TabsTrigger><TabsTrigger value="recipes">Recipes</TabsTrigger><TabsTrigger value="notices">Location notes</TabsTrigger></TabsList>
          <TabsContent value="users"><AdminUsers /></TabsContent>
          <TabsContent value="plans"><Plans /></TabsContent>
          <TabsContent value="robot"><RobotReport /></TabsContent>
          <TabsContent value="recipes"><Recipes /></TabsContent>
          <TabsContent value="notices"><Notices /></TabsContent>
        </Tabs>
      </RequireTwoStep>
    </div>
  );
}

function Plans() {
  const plans = useRows<Plan[]>(["plans", "admin"], () => supabase.from("plans").select("*").order("sort"));
  const pfs = useRows<PF[]>(["plan_features"], () => supabase.from("plan_features").select("*"));
  const feats = useRows<Feature[]>(["features"], () => supabase.from("features").select("key,name,sort").order("sort"));
  const save = useSave((f: () => Promise<void>) => f(), ["plans", "plan_features", "entitlements"], "Saved");
  if (!plans.data || !pfs.data || !feats.data) return <p className="text-muted-foreground">Loading…</p>;
  const pf = (p: string, f: string) => pfs.data!.find((x) => x.plan_id === p && x.feature_key === f);
  const setPf = (p: string, f: string, patch: Partial<PF>) => save.mutate(async () => {
    const cur = pf(p, f) ?? { plan_id: p, feature_key: f, enabled: false, limit_value: null, addon_price_month_cents: null };
    const { error } = await supabase.from("plan_features").upsert({ ...cur, ...patch });
    if (error) throw error;
  });

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">Prices are created in Stripe the first time someone checks out at that price. Changing a price affects new checkouts and plan switches; existing subscribers keep their price until they change plan.</p>
      <div className="grid gap-3 md:grid-cols-3">
        {plans.data.map((p) => (
          <div key={p.id} className="space-y-2 rounded-lg border p-3 text-sm">
            <div className="flex items-center justify-between"><span className="font-semibold">{p.name}</span><span className="text-xs text-muted-foreground">{p.id}</span></div>
            <Field label="Description" value={p.description ?? ""} onSave={(v) => save.mutate(upd("plans", { id: p.id }, { description: v }))} />
            <div className="grid grid-cols-3 gap-2">
              <Field label="$ / month" value={dollars(p.price_month_cents)} onSave={(v) => save.mutate(upd("plans", { id: p.id }, { price_month_cents: cents(v) ?? 0 }))} />
              <Field label="$ / year" value={dollars(p.price_year_cents)} onSave={(v) => save.mutate(upd("plans", { id: p.id }, { price_year_cents: cents(v) ?? 0 }))} />
              <Field label="Trial days" value={String(p.trial_days)} onSave={(v) => save.mutate(upd("plans", { id: p.id }, { trial_days: Number(v) || 0 }))} />
            </div>
          </div>
        ))}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="border-b text-left"><th className="p-2">Feature</th>{plans.data.map((p) => <th key={p.id} className="p-2">{p.name}<div className="text-xs font-normal text-muted-foreground">on · limit · add-on $</div></th>)}</tr></thead>
          <tbody>
            {feats.data.map((f) => (
              <tr key={f.key} className="border-b">
                <td className="p-2"><div className="font-medium">{f.name}</div><div className="text-xs text-muted-foreground">{f.key}</div></td>
                {plans.data!.map((p) => {
                  const x = pf(p.id, f.key);
                  return (
                    <td key={p.id} className="p-2">
                      <div className="flex items-center gap-1.5">
                        <Switch checked={!!x?.enabled} onCheckedChange={(v) => setPf(p.id, f.key, { enabled: v })} aria-label={`${f.name} in ${p.name}`} />
                        <Input className="h-8 w-20" defaultValue={x?.limit_value ?? ""} placeholder="no limit" key={`l${x?.limit_value}`}
                          onBlur={(e) => { const v = e.target.value.trim() === "" ? null : Number(e.target.value); if (v !== (x?.limit_value ?? null)) setPf(p.id, f.key, { limit_value: v }); }} />
                        <Input className="h-8 w-16" defaultValue={dollars(x?.addon_price_month_cents ?? null)} placeholder="–" key={`a${x?.addon_price_month_cents}`}
                          onBlur={(e) => { const v = cents(e.target.value); if (v !== (x?.addon_price_month_cents ?? null)) setPf(p.id, f.key, { addon_price_month_cents: v }); }} />
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Field({ label, value, onSave }: { label: string; value: string; onSave: (v: string) => void }) {
  return <div><Label className="text-xs">{label}</Label><Input className="h-8" defaultValue={value} key={value} onBlur={(e) => e.target.value !== value && onSave(e.target.value)} /></div>;
}

const RECIPE_TONE: Record<string, string> = { draft: "text-slate-600", active: "text-emerald-700", broken: "text-red-700", retired: "text-slate-400" };

function Recipes() {
  const [q, setQ] = useState("");
  const [edit, setEdit] = useState<Partial<Recipe> | null>(null);
  const list = useRows<Recipe[]>(["recipes", "admin"], () => supabase.from("recipes").select("*").order("domain").order("action"));
  const save = useSave(async (r: Partial<Recipe>) => {
    const steps = typeof r.steps === "string" ? JSON.parse(r.steps) : r.steps;
    if (!Array.isArray(steps)) throw new Error("Steps must be a JSON list");
    const row = { domain: r.domain!.trim().toLowerCase(), action: r.action, version: r.version ?? 1, status: r.status ?? "draft", steps };
    const { error } = r.id ? await supabase.from("recipes").update(row).eq("id", r.id) : await supabase.from("recipes").insert(row);
    if (error) throw error;
  }, ["recipes"], "Recipe saved. Changed steps need a supervised run before unattended runs resume.");
  const rows = (list.data ?? []).filter((r) => !q || r.domain.includes(q.toLowerCase()));

  return (
    <div>
      <SignInAdmin />
      <ClaudeAdmin />
      <div className="mb-3 flex gap-2">
        <Input placeholder="Filter by domain" value={q} onChange={(e) => setQ(e.target.value)} className="max-w-xs" />
        <Button onClick={() => setEdit({ action: "delete_account", status: "draft", version: 1, steps: "[\n  \n]" })}><Plus className="mr-1 h-4 w-4" />New recipe</Button>
      </div>
      <p className="mb-3 text-xs text-muted-foreground">Step format: runner/src/recipe.ts. A recipe only runs unattended once it is Active and has succeeded at least once with someone watching. The domain must be in the site directory.</p>
      <div className="divide-y rounded-lg border text-sm">
        {rows.length === 0 && <div className="p-3 text-muted-foreground">No recipes yet.</div>}
        {rows.map((r) => (
          <button key={r.id} className="flex w-full items-center gap-3 p-2.5 text-left hover:bg-muted/50" onClick={() => setEdit({ ...r, steps: JSON.stringify(r.steps, null, 2) })}>
            <span className="flex-1 font-medium">{r.domain}{r.source === "claude" && <span className="ml-2 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-normal text-primary">learned by Claude</span>}</span>
            <span className="w-32 text-xs">{r.action.replace(/_/g, " ")} v{r.version}</span>
            <span className={`w-16 text-xs ${RECIPE_TONE[r.status]}`}>{r.status}</span>
            <span className="w-40 text-xs text-muted-foreground">{r.last_success_at ? `worked ${new Date(r.last_success_at).toLocaleDateString()}` : "never succeeded"}</span>
          </button>
        ))}
      </div>
      {edit && (
        <Dialog open onOpenChange={(o) => !o && setEdit(null)}>
          <DialogContent className="max-w-2xl">
            <DialogHeader><DialogTitle>{edit.id ? `${edit.domain}: ${edit.action}` : "New recipe"}</DialogTitle></DialogHeader>
            <div className="grid grid-cols-2 gap-2">
              <div><Label>Domain</Label><Input value={edit.domain ?? ""} onChange={(e) => setEdit({ ...edit, domain: e.target.value })} placeholder="example.com" /></div>
              <div><Label>Action</Label>
                <Select value={edit.action} onValueChange={(v) => setEdit({ ...edit, action: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{["sign_in_check", "remove_data", "export_data", "change_password", "delete_account"].map((a) => <SelectItem key={a} value={a}>{a.replace(/_/g, " ")}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div><Label>Version</Label><Input type="number" value={edit.version ?? 1} onChange={(e) => setEdit({ ...edit, version: Number(e.target.value) })} /></div>
              <div><Label>Status</Label>
                <Select value={edit.status} onValueChange={(v) => setEdit({ ...edit, status: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{["draft", "active", "broken", "retired"].map((a) => <SelectItem key={a} value={a}>{a}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            </div>
            <div><Label>Steps (JSON)</Label><Textarea className="h-72 font-mono text-xs" value={String(edit.steps ?? "")} onChange={(e) => setEdit({ ...edit, steps: e.target.value })} /></div>
            {edit.failure_note && <p className="text-xs text-red-700">Last failure: {edit.failure_note}</p>}
            {edit.review_note && <p className="text-xs text-amber-800">Needs review before it's made Active: {edit.review_note}</p>}
            <DialogFooter><Button onClick={() => save.mutate(edit, { onSuccess: () => setEdit(null) })} disabled={save.isPending || !edit.domain}>Save</Button></DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

// Opus 5.5 list prices per million tokens; the estimate ignores prompt-cache discounts, so real cost is lower.
const IN_PER_M = 4;
const OUT_PER_M = 20;

/** The built-in sign-in check (no Claude): who may start it, and what it has learned. */
function SignInAdmin() {
  const setting = useRows<{ value: string }>(["app_settings", "sign_in_checks"], () => supabase.from("app_settings").select("value").eq("key", "sign_in_checks").maybeSingle());
  const learned = useRows<{ source: string }[]>(["recipes", "sign-in"], () => supabase.from("recipes").select("source").eq("action", "sign_in_check").eq("status", "active"));
  const moves = useRows<{ move: string; tries: number; wins: number }[]>(["builtin_move_stats"], () => supabase.from("builtin_move_stats").select("move, tries, wins").order("wins", { ascending: false }).limit(8));
  const save = useSave(async (value: string) => {
    const { error } = await supabase.from("app_settings").upsert({ key: "sign_in_checks", value, updated_at: new Date().toISOString() });
    if (error) throw error;
  }, ["app_settings"], "Saved");
  const rows = learned.data ?? [];
  return (
    <section className="mb-4 rounded-lg border bg-card p-4 text-sm">
      <h3 className="font-medium">Sign-in checks (built in, no Claude)</h3>
      <p className="mt-1 text-muted-foreground">BEraced finds each site's sign-in page with a toolbox of known moves, sends the password once, and reads the account's settings without changing anything. Each sign-in that works is saved as the site's recipe for every user. Sites it can't learn are shown to it once by a user. It costs only Cloudflare browser time.</p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Label>Who can start sign-in checks</Label>
        <Select value={setting.data?.value ?? "users"} onValueChange={(v) => save.mutate(v)}>
          <SelectTrigger className="w-56"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="users">Everyone</SelectItem>
            <SelectItem value="admins">Admins only</SelectItem>
            <SelectItem value="off">Off</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <p className="mt-3">Sites learned: {rows.length} ({rows.filter((r) => r.source === "builtin").length} by BEraced, {rows.filter((r) => r.source === "taught").length} shown by users).</p>
      {(moves.data?.length ?? 0) > 0 && (
        <p className="mt-1 text-muted-foreground">Moves that find sign-in pages most: {moves.data!.map((m) => `${m.move} (${m.wins} of ${m.tries})`).join(", ")}.</p>
      )}
    </section>
  );
}

function ClaudeAdmin() {
  const setting = useRows<{ value: string }>(["app_settings", "ai_runs"], () => supabase.from("app_settings").select("value").eq("key", "ai_runs").maybeSingle());
  const start = new Date();
  start.setDate(1);
  start.setHours(0, 0, 0, 0);
  const usage = useRows<{ status: string; ai_turns: number; ai_input_tokens: number; ai_output_tokens: number }[]>(["run_items", "claude-usage"], () =>
    supabase.from("run_items").select("status, ai_turns, ai_input_tokens, ai_output_tokens").eq("mode", "claude").gte("queued_at", start.toISOString()));
  const failed = useRows<{ id: string; action: string; error: string | null; queued_at: string }[]>(["run_items", "claude-failed"], () =>
    supabase.from("run_items").select("id, action, error, queued_at").eq("mode", "claude").eq("status", "failed").gte("queued_at", start.toISOString()).order("queued_at", { ascending: false }).limit(200));
  const save = useSave(async (value: string) => {
    const { error } = await supabase.from("app_settings").upsert({ key: "ai_runs", value, updated_at: new Date().toISOString() });
    if (error) throw error;
  }, ["app_settings"], "Saved");
  const rows = usage.data ?? [];
  const tin = rows.reduce((n, r) => n + r.ai_input_tokens, 0);
  const tout = rows.reduce((n, r) => n + r.ai_output_tokens, 0);
  const cost = (tin * IN_PER_M + tout * OUT_PER_M) / 1e6;
  return (
    <section className="mb-4 rounded-lg border bg-card p-4 text-sm">
      <h3 className="font-medium">BEraced's assistant (Claude)</h3>
      <p className="mt-1 text-muted-foreground">On sites without a recipe, Claude signs in and finds the way in a run the user watches, stopping for their OK before any irreversible click. Each success is saved below as a recipe ("learned by Claude"). Sign-in checks no longer use Claude (see above). Needs the ANTHROPIC_API_KEY function secret.</p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Label>Who can start Claude runs</Label>
        <Select value={setting.data?.value ?? "users"} onValueChange={(v) => save.mutate(v)}>
          <SelectTrigger className="w-56"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="users">Everyone (watched runs)</SelectItem>
            <SelectItem value="admins">Admins only</SelectItem>
            <SelectItem value="off">Off</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <p className="mt-3">This month: {rows.length} Claude runs ({rows.filter((r) => r.status === "done").length} finished), {rows.reduce((n, r) => n + r.ai_turns, 0)} steps, about ${cost.toFixed(2)} in Claude usage.</p>
      {(failed.data?.length ?? 0) > 0 && (() => {
        const byError = new Map<string, number>();
        for (const r of failed.data ?? []) byError.set(r.error ?? "No reason given", (byError.get(r.error ?? "No reason given") ?? 0) + 1);
        return (
          <div className="mt-3">
            <div className="font-medium">Why runs failed this month</div>
            <ul className="mt-1 space-y-1">
              {[...byError.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([e, n]) => <li key={e}><span className="font-medium">{n}×</span> <span className="text-muted-foreground">{e}</span></li>)}
            </ul>
          </div>
        );
      })()}
    </section>
  );
}

function Notices() {
  const list = useRows<Notice[]>(["location_notices"], () => supabase.from("location_notices").select("*").order("country").order("sort"));
  const [edit, setEdit] = useState<Partial<Notice> | null>(null);
  const save = useSave(async (n: Partial<Notice>) => {
    const row = { country: (n.country ?? "*").trim().toUpperCase() || "*", region: n.region?.trim().toUpperCase() || null, severity: n.severity ?? "info", title: n.title, body: n.body, sort: n.sort ?? 0 };
    const { error } = n.id ? await supabase.from("location_notices").update(row).eq("id", n.id) : await supabase.from("location_notices").insert(row);
    if (error) throw error;
  }, ["location_notices"], "Saved");
  const del = useSave(async (id: string) => { const { error } = await supabase.from("location_notices").delete().eq("id", id); if (error) throw error; }, ["location_notices"], "Deleted");

  return (
    <div>
      <div className="mb-3 flex items-center justify-between">
        <p className="text-sm text-muted-foreground">Shown once at sign-up (and after a move). Country * means everyone; region EU with country * means every EU country.</p>
        <Button onClick={() => setEdit({ country: "US", severity: "info", sort: 0 })}><Plus className="mr-1 h-4 w-4" />New note</Button>
      </div>
      <div className="divide-y rounded-lg border text-sm">
        {(list.data ?? []).map((n) => (
          <div key={n.id} className="flex items-start gap-3 p-2.5">
            <span className="w-20 text-xs text-muted-foreground">{n.country}{n.region ? ` / ${n.region}` : ""}</span>
            <button className="flex-1 text-left" onClick={() => setEdit(n)}><div className="font-medium">{n.title}</div><div className="line-clamp-2 text-xs text-muted-foreground">{n.body}</div></button>
            <Confirm trigger={<Button size="icon" variant="ghost" aria-label="Delete note"><Trash2 className="h-4 w-4" /></Button>} title="Delete this note?" body={n.title} destructive confirm="Delete" onConfirm={() => del.mutate(n.id)} />
          </div>
        ))}
      </div>
      {edit && (
        <Dialog open onOpenChange={(o) => !o && setEdit(null)}>
          <DialogContent>
            <DialogHeader><DialogTitle>{edit.id ? "Edit note" : "New note"}</DialogTitle></DialogHeader>
            <div className="grid grid-cols-3 gap-2">
              <div><Label>Country</Label><Input value={edit.country ?? ""} onChange={(e) => setEdit({ ...edit, country: e.target.value })} /></div>
              <div><Label>Region</Label><Input value={edit.region ?? ""} onChange={(e) => setEdit({ ...edit, region: e.target.value })} placeholder="e.g. CA" /></div>
              <div><Label>Kind</Label>
                <Select value={edit.severity} onValueChange={(v) => setEdit({ ...edit, severity: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="info">Information</SelectItem><SelectItem value="warning">Warning</SelectItem></SelectContent>
                </Select>
              </div>
            </div>
            <div><Label>Title</Label><Input value={edit.title ?? ""} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></div>
            <div><Label>Text</Label><Textarea rows={6} value={edit.body ?? ""} onChange={(e) => setEdit({ ...edit, body: e.target.value })} /></div>
            <DialogFooter><Button onClick={() => save.mutate(edit, { onSuccess: () => setEdit(null) })} disabled={!edit.title || !edit.body}>Save</Button></DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
