import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { toast } from "sonner";
import { format } from "date-fns";
import { AlertTriangle, Bot, Globe, Eye, ExternalLink, FileText, Hand, MonitorPlay, Play, Sparkles, Square } from "lucide-react";
import { PageHeader } from "@/components/AppLayout";
import { IssueBadges, StatusPill } from "@/components/Badges";
import { RequireTwoStep } from "@/components/RequireTwoStep";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { supabase, useRows, useSave } from "@/hooks/useDb";
import { fn } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { useEntitlements } from "@/lib/entitlements";
import { ACTIONS, DIFFICULTY } from "@/lib/labels";
import { cn } from "@/lib/utils";
import type { InvRow } from "@/pages/Inventory";

interface Detail extends InvRow {
  notes: string | null; unattended_ok: boolean; delete_url: string | null; privacy_url: string | null; privacy_email: string | null;
  directory_notes: string | null; grace_period_days: number | null; deactivates_only: boolean; compromised_count: number;
  site_check: SiteCheck | null; site_checked_at: string | null; site_check_due: boolean;
}
interface SiteCheck { at: string; dns: string; web: { url: string; ok: boolean; status?: number; error?: string }[]; archive_last: string | null; verdict: "up" | "down" | "gone" | "abandoned" | "moved" | "insecure"; reason: string; moved_to?: string }
interface RunItem { id: string; action: string; tier: string; mode: string; status: string; current_step: string | null; needs_you_reason: string | null; live_view_url: string | null; error: string | null; queued_at: string }
interface Approval { id: string; action: string; unattended: boolean; approved_at: string; expires_at: string; used_at: string | null; revoked_at: string | null }
interface Ev { id: number; kind: string; message: string; created_at: string }

const AUTO_FOR: Record<string, string> = { delete: "delete_account", remove_data: "remove_data", keep_secure: "change_password" };
const WORDS: Record<string, string> = { delete_account: "Delete the account", remove_data: "Remove your personal data", change_password: "Change the password", export_data: "Download your data" };

export default function AccountDetail() {
  const { id } = useParams();
  const { mfa } = useAuth();
  const ent = useEntitlements();
  const a = useRows<Detail>(["accounts", id], () => supabase.from("my_accounts").select("*").eq("id", id).single());
  const runs = useRows<RunItem[]>(["run_items", id], () => supabase.from("run_items").select("*").eq("account_id", id).order("queued_at", { ascending: false }).limit(10));
  const approvals = useRows<Approval[]>(["approvals", id], () => supabase.from("approvals").select("*").eq("account_id", id).order("approved_at", { ascending: false }));
  const events = useRows<Ev[]>(["events", id], () => supabase.from("account_events").select("id,kind,message,created_at").eq("account_id", id).order("created_at", { ascending: false }).limit(50));
  const caps = useRows<{ claude: boolean }>(["automation", "capabilities"], () => fn<{ claude: boolean }>("automation", { action: "capabilities" }).then((data) => ({ data, error: null })));
  const gas = useRows<{ id: string; label: string; gmail_connected_at: string | null }[]>(["google_accounts", "list2"], () => supabase.from("google_accounts").select("id,label,gmail_connected_at"));
  // while a run is going, refresh its status every few seconds (final OK, codes, progress)
  const qc = useQueryClient();
  const running = runs.data?.some((r) => ["queued", "running", "needs_you", "waiting_final_ok"].includes(r.status));
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => {
      qc.invalidateQueries({ queryKey: ["run_items", id] });
      qc.invalidateQueries({ queryKey: ["events", id] });
      qc.invalidateQueries({ queryKey: ["accounts", id] });
    }, 4000);
    return () => clearInterval(t);
  }, [running, qc, id]);
  const [pw, setPw] = useState<string | null>(null);
  const [approveOpen, setApproveOpen] = useState(false);
  const [letterOpen, setLetterOpen] = useState(false);

  const patch = useSave(async (p: Partial<Detail>) => {
    const { error } = await supabase.from("accounts").update(p).eq("id", id);
    if (error) throw error;
  }, ["accounts", "events", "needs-count"]);
  const reveal = useSave(async () => setPw((await fn<{ password: string }>("vault", { action: "reveal", account_id: id })).password), ["events"]);
  const start = useSave(async () => {
    const r = await fn<{ ok: boolean; reason?: string }>("automation", { action: "start", account_id: id });
    if (!r.ok) toast.message(r.reason ?? "This needs you first");
    else toast.success("Started. Watch it below.");
  }, ["run_items", "accounts", "events", "needs-count"]);
  const runAction = useSave((v: { action: string; run_item_id: string }) => fn("automation", v), ["run_items", "accounts", "events", "needs-count"]);
  const resolve = useSave((outcome: string) => fn("automation", { action: "resolve", account_id: id, outcome }), ["accounts", "events", "run_items", "needs-count"], "Saved");
  // the result shows in the account's "Is the site still there?" box, not in a passing toast
  const siteCheck = useSave(() => fn<SiteCheck>("automation", { action: "site_check", account_id: id }), ["accounts", "events"]);
  // check once on opening when the site was never checked, or not for 30 days
  const stale = a.data && !["done", "deactivated", "ignored", "site_gone"].includes(a.data.status)
    && (!a.data.site_checked_at || Date.now() - new Date(a.data.site_checked_at).getTime() > 30 * 86400000);
  const [autoChecked, setAutoChecked] = useState(false);
  useEffect(() => {
    if (stale && !autoChecked) {
      setAutoChecked(true);
      siteCheck.mutate(undefined);
    }
  }, [stale, autoChecked, siteCheck]);
  const [forgetOpen, setForgetOpen] = useState(false);
  const forget = useSave(() => fn("automation", { action: "site_forget", account_id: id }), ["accounts", "events", "needs-count"], "Removed. BEraced no longer keeps this password.");
  const revoke = useSave((approval_id: string) => fn("automation", { action: "revoke", approval_id }), ["approvals"], "Approval withdrawn");

  if (!a.data) return <p className="text-muted-foreground">Loading…</p>;
  const acc = a.data;
  const auto = AUTO_FOR[acc.chosen_action];
  const byRecipe = auto ? acc.automated_actions.includes(auto) : false;
  // no recipe yet: BEraced's assistant (Claude) finds the way in a run the user watches
  const byClaude = !byRecipe && Boolean(auto) && Boolean(caps.data?.claude);
  const automated = byRecipe || (byClaude && acc.has_password);
  const active = runs.data?.find((r) => ["queued", "running", "needs_you", "waiting_final_ok"].includes(r.status) && r.tier === "automated");
  const validApproval = approvals.data?.find((p) => p.action === auto && !p.used_at && !p.revoked_at && new Date(p.expires_at) > new Date());

  return (
    <div>
      <PageHeader title={acc.site_name} subtitle={<>{acc.domain}{acc.username ? ` · ${acc.username}` : ""} · <StatusPill status={acc.status} />{acc.status_reason ? ` ${acc.status_reason}` : ""}</>}
        actions={<Button variant="outline" asChild><Link to="/accounts">All accounts</Link></Button>} />

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <section className="rounded-lg border bg-card p-4">
            <h2 className="font-medium">Security</h2>
            <div className="mt-2"><IssueBadges a={acc} /></div>
            <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
              {acc.compromised && <li>This password appears {acc.compromised_count.toLocaleString()} times in known data leaks. Attackers try leaked passwords first.</li>}
              {acc.reused_count > 0 && <li>The same password is used on {acc.reused_count} other account(s). <Link className="underline" to="/accounts?issue=reused">See them</Link>.</li>}
              {acc.weak && <li>The password is short or easy to guess.</li>}
              {acc.breaches?.map((b) => <li key={b}>Your email for this site was in the <strong>{b}</strong> breach.</li>)}
            </ul>
            <div className="mt-3">
              {mfa === "aal2" ? (
                pw ? <div className="flex items-center gap-2"><code className="rounded bg-muted px-2 py-1">{pw}</code><Button size="sm" variant="ghost" onClick={() => setPw(null)}>Hide</Button></div>
                  : acc.has_password && <Button size="sm" variant="outline" onClick={() => reveal.mutate(undefined)}><Eye className="mr-1 h-4 w-4" /> Show saved password (logged)</Button>
              ) : <span className="text-xs text-muted-foreground">Turn on two-step sign-in to view or change the saved password.</span>}
            </div>
          </section>

          <SiteSection acc={acc} checking={siteCheck.isPending} onCheck={() => siteCheck.mutate(undefined)} onForget={() => setForgetOpen(true)} onLetter={() => setLetterOpen(true)} />
          <Dialog open={forgetOpen} onOpenChange={setForgetOpen}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Remove {acc.site_name}?</DialogTitle>
                <DialogDescription>BEraced deletes its saved password for this account and takes it off your list of accounts to deal with. This can't be undone.</DialogDescription>
              </DialogHeader>
              <p className="text-sm">Then delete it from your own password manager too, so it stops showing up: open <a className="underline" href="https://passwords.google.com" target="_blank" rel="noreferrer">Google Password Manager</a>, search for <strong>{acc.domain}</strong>, and choose Delete.</p>
              <DialogFooter>
                <Button variant="outline" onClick={() => setForgetOpen(false)}>Cancel</Button>
                <Button variant="destructive" disabled={forget.isPending} onClick={() => forget.mutate(undefined, { onSuccess: () => setForgetOpen(false) })}>Remove from BEraced</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          <section className="rounded-lg border bg-card p-4">
            <h2 className="font-medium">What should happen to this account?</h2>
            <div className="mt-3 grid gap-2 md:grid-cols-2">
              {Object.entries(ACTIONS).filter(([k]) => k !== "undecided").map(([k, v]) => (
                <button key={k} onClick={() => patch.mutate({ chosen_action: k, status: k === "ignore" ? "ignored" : acc.status === "new" || acc.status === "ignored" ? "reviewed" : acc.status })}
                  className={cn("rounded-md border p-3 text-left text-sm hover:bg-muted/40", acc.chosen_action === k && "border-primary ring-1 ring-primary")}>
                  <div className="font-medium">{v.label}</div><div className="text-muted-foreground">{v.help}</div>
                </button>
              ))}
            </div>
          </section>

          {auto && (
            <section className="rounded-lg border bg-card p-4">
              <h2 className="font-medium">How BEraced will do it</h2>
              <PlanSteps action={acc.chosen_action} acc={acc} automated={automated} />
              {automated ? (
                <div className="mt-4 space-y-3">
                  <div className="flex items-center gap-2 text-sm"><Bot className="h-4 w-4 shrink-0 text-primary" />
                    {byRecipe ? "BEraced can do this automatically in a browser you can watch."
                      : "BEraced's assistant will sign in and find the way on this site, in a browser you watch. It stops for your OK before any final delete or remove button, and asks you for sign-in codes."}
                    {!ent.has("automation_runs") && <Link to="/billing" className="underline">Automated runs aren't in your plan.</Link>}</div>
                  {validApproval ? (
                    <div className="rounded-md bg-emerald-50 p-3 text-sm">
                      Approved {format(new Date(validApproval.approved_at), "PP")}{validApproval.unattended ? ", may run without you" : ", you watch the run"}, until {format(new Date(validApproval.expires_at), "PP")}.
                      <button className="ml-2 underline" onClick={() => revoke.mutate(validApproval.id)}>Withdraw</button>
                    </div>
                  ) : (
                    <Button onClick={() => setApproveOpen(true)} variant={auto === "delete_account" ? "destructive" : "default"}>Review and approve: {WORDS[auto]} on {acc.site_name}</Button>
                  )}
                  {validApproval && !active && (
                    <RequireTwoStep what="use your saved password">
                      <Button onClick={() => start.mutate(undefined)} disabled={start.isPending}><MonitorPlay className="mr-1 h-4 w-4" /> Start now and watch</Button>
                    </RequireTwoStep>
                  )}
                  {active && <LiveRun r={active} site={acc.site_name} onAction={(action) => runAction.mutate({ action, run_item_id: active.id })} />}
                  {byClaude && !active && <p className="text-xs text-muted-foreground">The first time BEraced does a site, you watch. When it works, BEraced remembers the steps for next time.</p>}
                </div>
              ) : (
                <>
                  {byClaude && !acc.has_password && (
                    <p className="mt-3 text-sm text-muted-foreground"><Bot className="mr-1 inline h-4 w-4" />BEraced's assistant could do this for you once this account's password is saved. <Link to="/import" className="underline">Import your passwords</Link>.</p>
                  )}
                  <Assisted acc={acc} canAsk={Boolean(caps.data?.claude)} onResolve={(o) => resolve.mutate(o)} />
                </>
              )}
              <div className="mt-4 border-t pt-3 text-sm">
                <button className="inline-flex items-center gap-1 underline" onClick={() => setLetterOpen(true)}><FileText className="h-4 w-4" /> Send a privacy law request instead</button>
                <span className="text-muted-foreground"> (for sites with no delete option, or that ignore you)</span>
              </div>
            </section>
          )}

          <section className="rounded-lg border bg-card p-4">
            <h2 className="font-medium">History</h2>
            <ul className="mt-2 space-y-2 text-sm">
              {events.data?.map((e) => <li key={e.id} className="flex gap-3"><span className="w-36 shrink-0 text-muted-foreground">{format(new Date(e.created_at), "PP p")}</span><span>{e.message}</span></li>)}
              {!events.data?.length && <li className="text-muted-foreground">Nothing yet.</li>}
            </ul>
          </section>
        </div>

        <aside className="space-y-4">
          <section className="rounded-lg border bg-card p-4 text-sm">
            <h2 className="font-medium">About this site</h2>
            <dl className="mt-2 space-y-1">
              <div><dt className="inline text-muted-foreground">Deletion: </dt><dd className="inline">{acc.difficulty ? DIFFICULTY[acc.difficulty] : "Unknown"}</dd></div>
              {acc.grace_period_days && <div><dt className="inline text-muted-foreground">Can be undone for: </dt><dd className="inline">{acc.grace_period_days} days after deleting</dd></div>}
              {acc.deactivates_only && <div className="text-amber-800">This site only deactivates accounts; a privacy request may be needed for full deletion.</div>}
              {acc.last_used_at && <div><dt className="inline text-muted-foreground">Last activity seen: </dt><dd className="inline">{format(new Date(acc.last_used_at), "PP")}</dd></div>}
            </dl>
            {acc.delete_url && <a href={acc.delete_url} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-primary underline">Site's delete page <ExternalLink className="h-3 w-3" /></a>}
          </section>
          {acc.chosen_action === "remove_data" && automated && (
            <section className="rounded-lg border bg-card p-4 text-sm">
              <label className="flex items-center justify-between gap-2"><span>Scheduled runs may remove data here without me</span>
                <Switch checked={acc.unattended_ok} onCheckedChange={(v) => patch.mutate({ unattended_ok: v })} /></label>
            </section>
          )}
          <section className="rounded-lg border bg-card p-4 text-sm">
            <Label>Notes</Label>
            <Textarea defaultValue={acc.notes ?? ""} onBlur={(e) => e.target.value !== (acc.notes ?? "") && patch.mutate({ notes: e.target.value })} rows={4} />
          </section>
          {runs.data?.some((r) => r.error) && (
            <section className="rounded-lg border bg-card p-4 text-sm">
              <h2 className="font-medium">Earlier runs</h2>
              <ul className="mt-2 space-y-1">{runs.data.filter((r) => r.error).map((r) => <li key={r.id}>{format(new Date(r.queued_at), "PP")}: {r.error}</li>)}</ul>
            </section>
          )}
        </aside>
      </div>

      {auto && <ApproveDialog open={approveOpen} onOpenChange={setApproveOpen} acc={acc} action={auto} canUnattended={auto !== "delete_account" || ent.has("unattended_deletions")} />}
      <LetterDialog open={letterOpen} onOpenChange={setLetterOpen} accountId={acc.id} gas={(gas.data ?? []).filter((g) => g.gmail_connected_at)} />
    </div>
  );
}

function PlanSteps({ action, acc, automated }: { action: string; acc: Detail; automated: boolean }) {
  const steps = action === "delete"
    ? ["Download a copy of your data, if the site offers one", "Cancel any paid subscription and remove saved cards and addresses",
      "Change the password to a random one, so the old leaked one stops working even if deletion stalls", `Delete the account${acc.grace_period_days ? ` (the site keeps it ${acc.grace_period_days} days before it's gone for good)` : ""}`,
      "Check that sign-in now fails, and keep the confirmation as evidence"]
    : action === "remove_data"
    ? ["Remove phone number, home address and birthday from the profile", "Remove saved cards and addresses", "Turn off marketing emails and data sharing", "Keep a record of what was removed"]
    : ["Change the password to a new random one (saved in your vault)", "Check for two-step sign-in options and show you how to turn them on"];
  return (
    <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm">
      {steps.map((s) => <li key={s}>{s}</li>)}
      {!automated && <li className="list-none text-muted-foreground">You'll do these with guided steps; BEraced can't sign in for you on this site yet.</li>}
    </ol>
  );
}

function ApproveDialog({ open, onOpenChange, acc, action, canUnattended }: { open: boolean; onOpenChange: (o: boolean) => void; acc: Detail; action: string; canUnattended: boolean }) {
  const [typed, setTyped] = useState("");
  const [unattended, setUnattended] = useState(false);
  const [tos, setTos] = useState(false);
  const del = action === "delete_account";
  const approve = useSave(() => fn("automation", { action: "approve", account_id: acc.id, action_type: action, typed_confirmation: typed, unattended }), ["approvals", "events"], "Approved");
  const okTyped = !del || typed.trim().toLowerCase() === acc.site_name.trim().toLowerCase();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{WORDS[action]} on {acc.site_name}?</DialogTitle>
          <DialogDescription asChild>
            <div className="space-y-2 text-sm">
              <p>Account: <strong>{acc.username || "(no username)"}</strong> on <strong>{acc.domain}</strong>.</p>
              {del ? <p className="font-medium text-destructive"><AlertTriangle className="mr-1 inline h-4 w-4" />Deleting can't be undone{acc.grace_period_days ? ` after ${acc.grace_period_days} days` : ""}. Anything you bought, saved or uploaded there will be gone.</p>
                : <p>This can be undone by editing your profile on the site again.</p>}
              <p>BEraced will sign in with your saved password in a private browser. Before the site's final button, it stops and waits for your OK unless you let it run without you.</p>
            </div>
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {del && <div><Label>Type <strong>{acc.site_name}</strong> to confirm</Label><Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" /></div>}
          <label className="flex items-start gap-2 text-sm"><Checkbox checked={tos} onCheckedChange={(v) => setTos(v === true)} className="mt-0.5" />
            <span>I understand some sites don't allow automated sign-ins and may lock or flag the account.</span></label>
          {canUnattended && <label className="flex items-start gap-2 text-sm"><Checkbox checked={unattended} onCheckedChange={(v) => setUnattended(v === true)} className="mt-0.5" />
            <span>Let scheduled runs do this without me watching (for 30 days). Only possible once BEraced's steps for this site have worked before.</span></label>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant={del ? "destructive" : "default"} disabled={!okTyped || !tos || approve.isPending}
            onClick={() => approve.mutate(undefined, { onSuccess: () => onOpenChange(false) })}>Approve: {WORDS[action].toLowerCase()} on {acc.site_name}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LiveRun({ r, site, onAction }: { r: RunItem; site: string; onAction: (a: "final_ok" | "stop" | "resume") => void }) {
  return (
    <div className={cn("rounded-md border p-3 text-sm", r.status === "needs_you" || r.status === "waiting_final_ok" ? "border-amber-300 bg-amber-50" : "bg-muted/40")}>
      <div className="font-medium">{r.status === "queued" ? "Waiting to start…" : r.status === "waiting_final_ok" ? `Ready for the final step on ${site}` : r.status === "needs_you" ? `${site} needs you` : "Running"}</div>
      {r.current_step && <p className="mt-1">Now: {r.current_step}</p>}
      {r.needs_you_reason === "mfa" && <p className="mt-1">Enter the sign-in code the site sent you, in the live view.</p>}
      {r.needs_you_reason === "captcha" && <p className="mt-1">Solve the CAPTCHA in the live view.</p>}
      {r.status === "needs_you" && <p className="mt-1">When you've done it in the live view, press Continue.</p>}
      {r.mode === "claude" && r.status === "running" && <p className="mt-1 text-xs text-muted-foreground">BEraced's assistant is working out the steps on this site. You can watch in the live view.</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        {r.live_view_url && <Button size="sm" variant="outline" asChild><a href={r.live_view_url} target="_blank" rel="noreferrer"><MonitorPlay className="mr-1 h-4 w-4" /> Open live view</a></Button>}
        {r.status === "waiting_final_ok" && <Button size="sm" variant="destructive" onClick={() => onAction("final_ok")}><Hand className="mr-1 h-4 w-4" /> OK: press the final button</Button>}
        {r.status === "needs_you" && <Button size="sm" onClick={() => onAction("resume")}><Play className="mr-1 h-4 w-4" /> Continue</Button>}
        <Button size="sm" variant="ghost" onClick={() => onAction("stop")}><Square className="mr-1 h-4 w-4" /> Stop now</Button>
      </div>
    </div>
  );
}

function Assisted({ acc, canAsk, onResolve }: { acc: Detail; canAsk: boolean; onResolve: (o: string) => void }) {
  const [guide, setGuide] = useState<string | null>(null);
  const ask = useSave(async () => setGuide((await fn<{ text: string }>("automation", { action: "guide", account_id: acc.id })).text), []);
  return (
    <div className="mt-4 space-y-3 text-sm">
      <div className="rounded-md bg-muted/40 p-3">
        <div className="font-medium">Guided steps</div>
        {acc.directory_notes && <p className="mt-1">{acc.directory_notes}</p>}
        <ol className="mt-2 list-decimal space-y-1 pl-5">
          <li>{acc.delete_url ? <a href={acc.delete_url} target="_blank" rel="noreferrer" className="underline">Open {acc.site_name}'s delete page</a> : <a href={acc.url ?? `https://${acc.domain}`} target="_blank" rel="noreferrer" className="underline">Open {acc.site_name}</a>} and sign in{acc.has_password ? " (your saved password is on this page)" : ""}.</li>
          <li>Follow the steps above, then come back and record what happened.</li>
        </ol>
      </div>
      {canAsk && (guide
        ? <div className="rounded-md border p-3"><div className="mb-1 flex items-center gap-1 font-medium"><Sparkles className="h-4 w-4 text-primary" /> Steps for {acc.site_name}</div>
            <p className="whitespace-pre-wrap">{guide}</p>
            <p className="mt-2 text-xs text-muted-foreground">Written by BEraced's assistant (Claude). Sites change their menus, so check as you go.</p></div>
        : <Button size="sm" variant="outline" disabled={ask.isPending} onClick={() => ask.mutate(undefined)}><Sparkles className="mr-1 h-4 w-4" />{ask.isPending ? "Writing steps…" : `Show me how on ${acc.site_name}`}</Button>)}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => onResolve("done")}>It's done</Button>
        <Button size="sm" variant="outline" onClick={() => onResolve("deactivated")}>Only deactivated</Button>
        <Button size="sm" variant="outline" onClick={() => onResolve("not_possible")}>Not possible</Button>
      </div>
    </div>
  );
}

function LetterDialog({ open, onOpenChange, accountId, gas }: { open: boolean; onOpenChange: (o: boolean) => void; accountId: string; gas: { id: string; label: string }[] }) {
  const preview = useRows<{ subject: string; body: string; recipient: string; law: string; recipient_guessed: boolean }>(["letter", accountId], () =>
    fn("google", { action: "letter_preview", account_id: accountId }).then((data) => ({ data, error: null })), open);
  const [edits, setEdits] = useState<{ recipient?: string; subject?: string; body?: string }>({});
  const create = useSave(async (draftIn?: string) => {
    const row = await fn<{ id: string }>("google", { action: "letter_create", account_id: accountId, ...edits });
    if (draftIn) {
      const r = await fn<{ gmail_url: string }>("google", { action: "letter_draft", request_id: row.id, google_account_id: draftIn });
      window.open(r.gmail_url, "_blank");
    }
  }, ["privacy_requests", "events"], "Request saved");
  const p = preview.data;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader><DialogTitle>Privacy law request</DialogTitle>
          <DialogDescription>{p ? `Using ${p.law === "gdpr" ? "GDPR" : p.law === "ccpa" ? "CCPA/CPRA" : p.law === "state" ? "your state's privacy law" : "a general request (no law applies where you live)"}. Edit anything before saving. Templates, not legal advice.` : "Preparing…"}</DialogDescription></DialogHeader>
        {p && (
          <div className="space-y-2">
            <div><Label>To</Label><Input defaultValue={p.recipient} onChange={(e) => setEdits({ ...edits, recipient: e.target.value })} />
              {p.recipient_guessed && <p className="text-xs text-amber-800">This address is a guess. Check the site's privacy policy for the right one.</p>}</div>
            <div><Label>Subject</Label><Input defaultValue={p.subject} onChange={(e) => setEdits({ ...edits, subject: e.target.value })} /></div>
            <div><Label>Letter</Label><Textarea defaultValue={p.body} rows={12} onChange={(e) => setEdits({ ...edits, body: e.target.value })} /></div>
          </div>
        )}
        <DialogFooter className="flex-wrap gap-2">
          <Button variant="outline" onClick={() => create.mutate(undefined, { onSuccess: () => onOpenChange(false) })} disabled={!p}>Save (I'll send it myself)</Button>
          {gas.map((g) => <Button key={g.id} onClick={() => create.mutate(g.id, { onSuccess: () => onOpenChange(false) })} disabled={!p}>Save as draft in {g.label} Gmail</Button>)}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Does the site still exist? BEraced's finding in plain words, what it recommends, and buttons
 * that do it. The technical evidence stays folded away for anyone who wants it.
 */
const SITE_ADVICE: Record<SiteCheck["verdict"], { title: string; advice: string; tone: string; remove: boolean; letter: boolean }> = {
  gone: { title: "This site no longer exists", advice: "There's nothing left to sign in to or delete. Remove it from your list so it stops counting against your security score.", tone: "border-red-200 bg-red-50", remove: true, letter: false },
  abandoned: { title: "This site looks abandoned", advice: "We recommend removing it from your list. If you're worried about what it still holds about you, send the owner a privacy request first.", tone: "border-amber-200 bg-amber-50", remove: true, letter: true },
  moved: { title: "This site has moved", advice: "Sign in on the new site to see whether your account is there, then come back and choose what should happen. If you'd rather not, send a privacy request or remove it from your list.", tone: "border-amber-200 bg-amber-50", remove: true, letter: true },
  insecure: { title: "This site isn't secure", advice: "Don't type your password there. Send a privacy request to have your data deleted, or remove the account from your list if it no longer matters.", tone: "border-amber-200 bg-amber-50", remove: true, letter: true },
  down: { title: "This site isn't answering", advice: "Nothing to do yet. BEraced checks again tomorrow and tells you if it's gone.", tone: "border-amber-200 bg-amber-50", remove: false, letter: false },
  up: { title: "The site is working", advice: "Choose below what should happen to this account.", tone: "bg-card", remove: false, letter: false },
};

function SiteSection({ acc, checking, onCheck, onForget, onLetter }: { acc: Detail; checking: boolean; onCheck: () => void; onForget: () => void; onLetter: () => void }) {
  const c = acc.site_check;
  if (acc.status === "site_gone") {
    return (
      <section className="rounded-lg border bg-card p-4">
        <h2 className="flex items-center gap-2 font-medium"><Globe className="h-4 w-4" /> Removed: the site is gone</h2>
        <p className="mt-1 text-sm text-muted-foreground">BEraced deleted its saved password for this account. If it still shows in <a className="underline" href="https://passwords.google.com" target="_blank" rel="noreferrer">Google Password Manager</a>, search for {acc.domain} and delete it there too.</p>
      </section>
    );
  }
  if (!c || checking) {
    return (
      <section className="rounded-lg border bg-card p-4">
        <h2 className="flex items-center gap-2 font-medium"><Globe className="h-4 w-4" /> Is the site still there?</h2>
        <p className="mt-1 text-sm text-muted-foreground">{checking ? `Checking ${acc.site_name}… this takes a few seconds.` : `BEraced checks whether ${acc.site_name} still exists before you spend time on it.`}</p>
        {!checking && <Button className="mt-2" size="sm" variant="outline" onClick={onCheck}>Check now</Button>}
      </section>
    );
  }
  const s = SITE_ADVICE[c.verdict] ?? SITE_ADVICE.up;
  return (
    <section className={cn("rounded-lg border p-4", s.tone)}>
      <h2 className="flex items-center gap-2 font-medium"><Globe className="h-4 w-4" /> {s.title}</h2>
      {c.verdict !== "up" && <p className="mt-1 text-sm">{c.reason}</p>}
      <p className="mt-1 text-sm"><strong>What we recommend:</strong> {s.advice}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {c.verdict === "moved" && c.moved_to && <Button size="sm" asChild><a href={`https://${c.moved_to}`} target="_blank" rel="noreferrer"><ExternalLink className="mr-1 h-4 w-4" /> Open {c.moved_to}</a></Button>}
        {s.remove && <Button size="sm" variant={c.verdict === "gone" || c.verdict === "abandoned" ? "default" : "outline"} onClick={onForget}>Remove from my list</Button>}
        {s.letter && <Button size="sm" variant="outline" onClick={onLetter}><FileText className="mr-1 h-4 w-4" /> Send a privacy request</Button>}
      </div>
      <div className="mt-3 text-xs text-muted-foreground">
        Checked {format(new Date(c.at), "PP")}. <button className="underline" onClick={onCheck}>Check again</button>
        <details className="mt-1 inline-block w-full">
          <summary className="cursor-pointer">Technical details</summary>
          <ul className="mt-1 space-y-0.5">
            <li>Address lookup: {c.dns === "ok" ? "found" : c.dns === "none" ? "no longer exists" : "couldn't tell"}</li>
            {c.web.map((w) => <li key={w.url}>{w.url}: {w.status ? `answered (${w.status})` : "no answer"}</li>)}
            <li>Internet Archive's last copy: {c.archive_last ?? "none found"}{c.archive_last && <> (<a className="underline" href={`https://web.archive.org/web/*/${acc.domain}`} target="_blank" rel="noreferrer">see it</a>)</>}</li>
          </ul>
        </details>
      </div>
    </section>
  );
}
