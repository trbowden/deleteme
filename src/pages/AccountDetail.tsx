import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { toast } from "@/lib/notes";
import { format } from "date-fns";
import { AlertTriangle, Bot, CheckCircle2, ChevronRight, Eye, ExternalLink, FileText, Hand, Info, MonitorPlay, Play, Sparkles, Square } from "lucide-react";
import { PageHeader } from "@/components/AppLayout";
import { StatusPill } from "@/components/Badges";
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
import { DIFFICULTY } from "@/lib/labels";
import { CHOICES, FINISHED, choicesFor, plainError, recommend, type Ability, type Choice, type SignInCheck, type Verdict } from "@/lib/accountFlow";
import { cn } from "@/lib/utils";
import type { InvRow } from "@/pages/Inventory";

interface Detail extends Omit<InvRow, "site_check"> {
  notes: string | null; unattended_ok: boolean; delete_url: string | null; privacy_url: string | null; privacy_email: string | null;
  directory_notes: string | null; grace_period_days: number | null; deactivates_only: boolean; compromised_count: number;
  site_check: SiteCheck | null; site_checked_at: string | null; site_check_due: boolean;
  sign_in_check: SignInCheck | null; sign_in_checked_at: string | null;
}
interface SiteCheck { at: string; dns: string; web: { url: string; ok: boolean; status?: number; error?: string }[]; archive_last: string | null; verdict: Verdict; reason: string; moved_to?: string }
interface RunItem { id: string; action: string; tier: string; mode: string; status: string; current_step: string | null; needs_you_reason: string | null; live_view_url: string | null; error: string | null; queued_at: string }
interface Approval { id: string; action: string; unattended: boolean; approved_at: string; expires_at: string; used_at: string | null; revoked_at: string | null }
interface PrivacyReq { id: string; status: string; recipient: string | null; created_at: string; sent_at: string | null; deadline_at: string | null; answered_at: string | null }

const AUTO_FOR: Record<string, string> = { delete: "delete_account", remove_data: "remove_data", keep_secure: "change_password" };
const WORDS: Record<string, string> = { sign_in_check: "The sign-in check", delete_account: "Delete the account", remove_data: "Remove your personal data", change_password: "Change the password", export_data: "Download your data" };

export default function AccountDetail() {
  const { id } = useParams();
  const { mfa } = useAuth();
  const ent = useEntitlements();
  const a = useRows<Detail>(["accounts", id], () => supabase.from("my_accounts").select("*").eq("id", id).single());
  const runs = useRows<RunItem[]>(["run_items", id], () => supabase.from("run_items").select("*").eq("account_id", id).order("queued_at", { ascending: false }).limit(10));
  const approvals = useRows<Approval[]>(["approvals", id], () => supabase.from("approvals").select("*").eq("account_id", id).order("approved_at", { ascending: false }));
  const requests = useRows<PrivacyReq[]>(["privacy_requests", id], () => supabase.from("privacy_requests").select("id,status,recipient,created_at,sent_at,deadline_at,answered_at").eq("account_id", id).order("created_at", { ascending: false }).limit(1));
  const caps = useRows<{ claude: boolean; checks?: boolean }>(["automation", "capabilities"], () => fn<{ claude: boolean; checks?: boolean }>("automation", { action: "capabilities" }).then((data) => ({ data, error: null })));
  const gas = useRows<{ id: string; label: string; gmail_connected_at: string | null; provider: string }[]>(["google_accounts", "list2"], () => supabase.from("google_accounts").select("id,label,gmail_connected_at,provider"));
  // while a run is going, refresh its status every few seconds (final OK, codes, progress)
  const qc = useQueryClient();
  const running = runs.data?.some((r) => ["queued", "running", "needs_you", "waiting_final_ok"].includes(r.status));
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => {
      qc.invalidateQueries({ queryKey: ["run_items", id] });
      qc.invalidateQueries({ queryKey: ["accounts", id] });
    }, 4000);
    return () => clearInterval(t);
  }, [running, qc, id]);
  const [pw, setPw] = useState<string | null>(null);
  const [approveOpen, setApproveOpen] = useState(false);
  const [letterOpen, setLetterOpen] = useState(false);
  const [forgetOpen, setForgetOpen] = useState(false);
  const [picked, setPicked] = useState<Choice | null>(null);
  const [choosing, setChoosing] = useState(false);

  const patch = useSave(async (p: Partial<Detail>) => {
    const { error } = await supabase.from("accounts").update(p).eq("id", id);
    if (error) throw error;
  }, ["accounts", "events", "needs-count"]);
  const reveal = useSave(async () => setPw((await fn<{ password: string }>("vault", { action: "reveal", account_id: id })).password), ["events"]);
  const start = useSave(async () => {
    const r = await fn<{ ok: boolean; reason?: string }>("automation", { action: "start", account_id: id });
    if (!r.ok) toast.message(r.reason ?? "This needs you first");
  }, ["run_items", "accounts", "events", "needs-count"]);
  const runAction = useSave((v: { action: string; run_item_id: string }) => fn("automation", v), ["run_items", "accounts", "events", "needs-count"]);
  const resolve = useSave((outcome: string) => fn("automation", { action: "resolve", account_id: id, outcome }), ["accounts", "events", "run_items", "needs-count"], "Saved");
  // the result shows under "What BEraced found", not in a passing toast
  const siteCheck = useSave(() => fn("automation", { action: "site_check", account_id: id }), ["accounts", "events"]);
  // check once on opening when the site was never checked, or not for 30 days
  const stale = a.data && !FINISHED.includes(a.data.status)
    && (!a.data.site_checked_at || Date.now() - new Date(a.data.site_checked_at).getTime() > 30 * 86400000);
  const [autoChecked, setAutoChecked] = useState(false);
  useEffect(() => {
    if (stale && !autoChecked) {
      setAutoChecked(true);
      siteCheck.mutate(undefined);
    }
  }, [stale, autoChecked, siteCheck]);
  const forget = useSave(() => fn("automation", { action: "site_forget", account_id: id }), ["accounts", "events", "needs-count"], "Removed. BEraced no longer keeps this password.");
  const checkStart = useSave(async (teach?: boolean) => {
    const r = await fn<{ ok: boolean; reason?: string }>("automation", { action: "check_start", account_id: id, teach: teach === true });
    if (!r.ok) toast.message(r.reason ?? "BEraced couldn't start the check");
  }, ["run_items", "accounts", "events"]);
  const revoke = useSave((approval_id: string) => fn("automation", { action: "revoke", approval_id }), ["approvals"], "Approval withdrawn");

  if (!a.data) return <p className="text-muted-foreground">Loading…</p>;
  const acc = a.data;
  const checking = siteCheck.isPending || (!acc.site_check && Boolean(stale));
  const active = runs.data?.find((r) => ["queued", "running", "needs_you", "waiting_final_ok"].includes(r.status) && r.tier === "automated");
  const finished = FINISHED.includes(acc.status) && !choosing;
  const canCheck = Boolean(caps.data?.checks) && acc.has_password;
  const needsTeach = Boolean(acc.sign_in_check?.teach || acc.sign_in_check?.failed);
  const rec = recommend(acc, Date.now(), { canCheck });
  const options = choicesFor(acc, { canCheck });
  // a run in progress decides what's shown; otherwise what the user picked, else the recommendation
  const runChoice = active ? (active.action === "sign_in_check" ? "check" : Object.entries(AUTO_FOR).find(([, v]) => v === active.action)?.[0] as Choice | undefined) : undefined;
  const choice: Choice = runChoice ?? (picked && options.includes(picked) ? picked : rec.choice);
  const auto = AUTO_FOR[choice];
  const byRecipe = auto ? acc.automated_actions.includes(auto) : false;
  // no recipe yet: BEraced's assistant (Claude) finds the way in a run the user watches
  const byClaude = !byRecipe && Boolean(auto) && Boolean(caps.data?.claude);
  const automated = byRecipe || (byClaude && acc.has_password);
  const validApproval = approvals.data?.find((p) => p.action === auto && !p.used_at && !p.revoked_at && new Date(p.expires_at) > new Date());

  const pick = (c: Choice) => {
    setPicked(c);
    // remember the plan so lists, schedules and the robot use it too
    if (AUTO_FOR[c] && (acc.chosen_action !== c || FINISHED.includes(acc.status))) patch.mutate({ chosen_action: c, status: acc.status === "new" || FINISHED.includes(acc.status) ? "reviewed" : acc.status });
  };

  return (
    <div>
      <PageHeader title={acc.site_name} subtitle={<>{acc.domain}{acc.username ? ` · ${acc.username}` : ""} · <StatusPill status={acc.status} /></>}
        actions={<Button variant="outline" asChild><Link to="/accounts">All accounts</Link></Button>} />

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Found acc={acc} checking={checking} onCheck={() => siteCheck.mutate(undefined)} lastRun={runs.data?.find((r) => r.action !== "sign_in_check" && !["queued", "running", "needs_you", "waiting_final_ok"].includes(r.status))}
            request={requests.data?.[0]}
            password={mfa === "aal2" ? (
              pw ? <div className="flex items-center gap-2"><code className="rounded bg-muted px-2 py-1">{pw}</code><Button size="sm" variant="ghost" onClick={() => setPw(null)}>Hide</Button></div>
                : acc.has_password && <Button size="sm" variant="outline" onClick={() => reveal.mutate(undefined)}><Eye className="mr-1 h-4 w-4" /> Show saved password (logged)</Button>
            ) : acc.has_password && <span className="text-xs text-muted-foreground">Turn on two-step sign-in to see the saved password.</span>} />

          <section className="rounded-lg border bg-card p-4">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">2. What to do next</h2>
            {finished ? (
              <div className="mt-2 text-sm">
                <p className="font-medium"><CheckCircle2 className="mr-1 inline h-4 w-4 text-emerald-600" />{FINISHED_WORDS[acc.status]}</p>
                {acc.status === "site_gone" && <p className="mt-1 text-muted-foreground">If it still shows in <a className="underline" href="https://passwords.google.com" target="_blank" rel="noreferrer">Google Password Manager</a>, search for {acc.domain} and delete it there too.</p>}
                {acc.status !== "site_gone" && <button className="mt-2 underline" onClick={() => setChoosing(true)}>Change your mind</button>}
              </div>
            ) : checking && !active ? (
              <p className="mt-2 text-sm text-muted-foreground">Waiting for the site check, so the advice fits.</p>
            ) : (
              <>
                <div className="mt-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-lg font-semibold">{CHOICES[choice].label}</h3>
                    {!runChoice && choice === rec.choice && <span className={cn("rounded-full px-2 py-0.5 text-xs", rec.mine ? "bg-slate-100 text-slate-700" : "bg-primary/10 text-primary")}>{rec.mine ? "Your choice" : "Recommended"}</span>}
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">{!runChoice && choice === rec.choice && !rec.mine ? rec.why : CHOICES[choice].help}</p>
                </div>

                <div className="mt-4">
                  {auto ? (
                    <>
                      <PlanSteps action={choice} acc={acc} automated={automated} />
                      {automated ? (
                        <div className="mt-4 space-y-3">
                          <div className="flex items-start gap-2 text-sm"><Bot className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                            <span>{byRecipe ? "BEraced can do this for you in a browser you can watch."
                              : "BEraced's assistant will sign in and find the way, in a browser you watch. It stops for your OK before any final delete or remove button, and asks you for sign-in codes."}
                              {!ent.has("automation_runs") && <> <Link to="/billing" className="underline">Automated runs aren't in your plan.</Link></>}</span></div>
                          {active ? <LiveRun r={active} site={acc.site_name} onAction={(action) => runAction.mutate({ action, run_item_id: active.id })} />
                            : validApproval ? (
                              <div className="space-y-2">
                                <RequireTwoStep what="use your saved password">
                                  <Button onClick={() => start.mutate(undefined)} disabled={start.isPending}><MonitorPlay className="mr-1 h-4 w-4" /> Start now and watch</Button>
                                </RequireTwoStep>
                                <p className="text-xs text-muted-foreground">You approved this on {format(new Date(validApproval.approved_at), "PP")}{validApproval.unattended ? " and let it run without you" : ""}, until {format(new Date(validApproval.expires_at), "PP")}. <button className="underline" onClick={() => revoke.mutate(validApproval.id)}>Withdraw</button></p>
                              </div>
                            ) : (
                              <Button onClick={() => setApproveOpen(true)} variant={auto === "delete_account" ? "destructive" : "default"}>Review and approve</Button>
                            )}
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
                    </>
                  ) : choice === "check" ? (
                    active ? <LiveRun r={active} site={acc.site_name} onAction={(action) => runAction.mutate({ action, run_item_id: active.id })} /> : (
                      <div className="space-y-2 text-sm">
                        <ul className="list-disc space-y-1 pl-5">
                          <li>BEraced signs in {acc.site_check?.verdict === "moved" && acc.site_check.moved_to ? <>at <strong>{acc.site_check.moved_to}</strong> </> : ""}with your saved password, in a private browser.</li>
                          <li>It looks through the account's settings and changes nothing.</li>
                          <li>You don't need to watch. If the site sends a sign-in code, BEraced tells you.</li>
                        </ul>
                        <RequireTwoStep what="let BEraced sign in with your saved password">
                          <div className="flex flex-wrap gap-2">
                            <Button variant={needsTeach ? "outline" : "default"} onClick={() => checkStart.mutate(false)} disabled={checkStart.isPending}><Bot className="mr-1 h-4 w-4" /> {acc.sign_in_check ? "Check again" : "Check now"}</Button>
                            {acc.sign_in_check && <Button variant={needsTeach ? "default" : "outline"} onClick={() => checkStart.mutate(true)} disabled={checkStart.isPending}>Show BEraced once</Button>}
                          </div>
                          {needsTeach && <p className="text-xs text-muted-foreground">BEraced couldn't find the way in by itself. Press "Show BEraced once", sign in yourself in the live view, and BEraced remembers the steps for this site (it records which buttons you press, never what you type).</p>}
                        </RequireTwoStep>
                        {!ent.has("automation_runs") && <p className="text-xs text-muted-foreground"><Link to="/billing" className="underline">Automated runs aren't in your plan.</Link></p>}
                      </div>
                    )
                  ) : choice === "privacy" ? (
                    <div className="space-y-2 text-sm">
                      <p>BEraced writes the letter under the privacy law where you live. You check it and send it from your own email; BEraced then watches for the reply and the legal deadline.</p>
                      <Button onClick={() => setLetterOpen(true)}><FileText className="mr-1 h-4 w-4" /> Write the request</Button>
                    </div>
                  ) : choice === "remove" ? (
                    <div className="space-y-2 text-sm">
                      <p>BEraced deletes its saved password and stops counting this account in your security score.</p>
                      <Button onClick={() => setForgetOpen(true)}>Remove {acc.site_name} from my list</Button>
                    </div>
                  ) : choice === "open_moved" ? (
                    <div className="space-y-2 text-sm">
                      <Button asChild><a href={`https://${acc.site_check?.moved_to ?? acc.domain}`} target="_blank" rel="noreferrer"><ExternalLink className="mr-1 h-4 w-4" /> Open {acc.site_check?.moved_to ?? acc.domain}</a></Button>
                      <p className="text-muted-foreground">If your account is there, change its password or delete it on the new site. If it isn't, remove this one from your list.</p>
                    </div>
                  ) : choice === "ignore" ? (
                    <Button variant="outline" onClick={() => patch.mutate({ chosen_action: "ignore", status: "ignored" }, { onSuccess: () => { setPicked(null); setChoosing(false); } })}>Leave {acc.site_name} as it is</Button>
                  ) : (
                    <p className="text-sm text-muted-foreground">You'll see the answer here and in your notifications.</p>
                  )}
                </div>

                {!active && options.length > 1 && (
                  <details className="mt-5 border-t pt-3 text-sm" key={choice}>
                    <summary className="cursor-pointer font-medium text-primary">Do something else instead</summary>
                    <div className="mt-2 grid gap-2">
                      {options.filter((c) => c !== choice).map((c) => (
                        <button key={c} onClick={() => pick(c)} className="flex items-start justify-between gap-3 rounded-md border p-3 text-left hover:bg-muted/40">
                          <span><span className="font-medium">{CHOICES[c].label}</span>{c === rec.choice && !rec.mine && <span className="ml-2 text-xs text-primary">Recommended</span>}
                            <span className="block text-muted-foreground">{CHOICES[c].help}</span></span>
                          <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                        </button>
                      ))}
                    </div>
                  </details>
                )}
              </>
            )}
          </section>
        </div>

        <aside className="space-y-4">
          <section className="rounded-lg border bg-card p-4 text-sm">
            <h2 className="font-medium">About this site</h2>
            <dl className="mt-2 space-y-1">
              <div><dt className="inline text-muted-foreground">Deleting an account here: </dt><dd className="inline">{acc.difficulty ? DIFFICULTY[acc.difficulty] : "Unknown"}</dd></div>
              {acc.grace_period_days && <div><dt className="inline text-muted-foreground">Can be undone for: </dt><dd className="inline">{acc.grace_period_days} days after deleting</dd></div>}
              {acc.deactivates_only && <div className="text-amber-800">This site only deactivates accounts; a privacy request may be needed for full deletion.</div>}
              {acc.last_used_at && <div><dt className="inline text-muted-foreground">You last used it: </dt><dd className="inline">{format(new Date(acc.last_used_at), "PP")}</dd></div>}
            </dl>
            {acc.delete_url && <a href={acc.delete_url} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-primary underline">Site's delete page <ExternalLink className="h-3 w-3" /></a>}
          </section>
          {choice === "remove_data" && automated && (
            <section className="rounded-lg border bg-card p-4 text-sm">
              <label className="flex items-center justify-between gap-2"><span>Scheduled runs may remove data here without me</span>
                <Switch checked={acc.unattended_ok} onCheckedChange={(v) => patch.mutate({ unattended_ok: v })} /></label>
            </section>
          )}
          <section className="rounded-lg border bg-card p-4 text-sm">
            <Label>Notes</Label>
            <Textarea defaultValue={acc.notes ?? ""} onBlur={(e) => e.target.value !== (acc.notes ?? "") && patch.mutate({ notes: e.target.value })} rows={4} />
          </section>
        </aside>
      </div>

      <Dialog open={forgetOpen} onOpenChange={setForgetOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {acc.site_name}?</DialogTitle>
            <DialogDescription>BEraced deletes its saved password for this account and takes it off your list of accounts to deal with. This can't be undone.</DialogDescription>
          </DialogHeader>
          <p className="text-sm">Then delete it from your own password manager too, so it stops showing up: open <a className="underline" href="https://passwords.google.com" target="_blank" rel="noreferrer">Google Password Manager</a>, search for <strong>{acc.domain}</strong>, and choose Delete.</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setForgetOpen(false)}>Cancel</Button>
            <Button variant="destructive" disabled={forget.isPending} onClick={() => forget.mutate(undefined, { onSuccess: () => { setForgetOpen(false); setPicked(null); } })}>Remove from BEraced</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {auto && <ApproveDialog open={approveOpen} onOpenChange={setApproveOpen} acc={acc} action={auto} canUnattended={auto !== "delete_account" || ent.has("unattended_deletions")} />}
      <LetterDialog open={letterOpen} onOpenChange={setLetterOpen} accountId={acc.id} gas={(gas.data ?? []).filter((g) => g.gmail_connected_at && g.provider === "google")} />
    </div>
  );
}

const FINISHED_WORDS: Record<string, string> = {
  done: "Finished. Nothing more to do.",
  deactivated: "The account is deactivated. Nothing more to do unless you want it fully deleted.",
  ignored: "You chose to leave this account as it is.",
  site_gone: "Removed from your list. BEraced deleted its saved password.",
};

const SITE_WORDS: Record<Verdict, { text: string; tone: Tone }> = {
  up: { text: "The site is working.", tone: "ok" },
  gone: { text: "The site no longer exists.", tone: "bad" },
  abandoned: { text: "The site looks abandoned.", tone: "warn" },
  moved: { text: "The site has moved.", tone: "warn" },
  insecure: { text: "The site isn't secure.", tone: "warn" },
  down: { text: "The site isn't answering right now.", tone: "warn" },
};

type Tone = "ok" | "warn" | "bad" | "info";
function Line({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  const Icon = tone === "ok" ? CheckCircle2 : tone === "info" ? Info : AlertTriangle;
  return (
    <li className="flex gap-2">
      <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", tone === "ok" ? "text-emerald-600" : tone === "bad" ? "text-red-600" : tone === "warn" ? "text-amber-600" : "text-muted-foreground")} />
      <div className="min-w-0 flex-1">{children}</div>
    </li>
  );
}

const CAN: Record<Ability, string> = { yes: "yes", no: "no", unknown: "not sure" };

/** What the robot found when it signed in. */
function CheckLine({ c }: { c: SignInCheck }) {
  const head = c.signed_in ? `BEraced signed in to ${c.domain}.`
    : c.problem === "password_refused" ? `${c.domain} refused the saved password.`
    : c.problem === "no_account" ? `There's no account with your sign-in on ${c.domain}.`
    : c.problem === "needs_code" ? `${c.domain} asked for a sign-in code, so BEraced couldn't finish the check.`
    : c.problem === "captcha" ? `${c.domain} showed a "prove you're human" test, so BEraced couldn't finish the check.`
    : `BEraced couldn't finish signing in to ${c.domain}.`;
  return (
    <Line tone={c.signed_in ? "ok" : c.problem === "password_refused" || c.problem === "no_account" ? "warn" : "info"}>
      <span className="font-medium">{head}</span>{c.summary && <span> {c.summary}</span>}
      {c.signed_in && (
        <ul className="mt-1 grid gap-x-4 text-muted-foreground sm:grid-cols-2">
          <li>Can delete the account: {CAN[c.can_delete]}</li>
          <li>Can remove personal details: {CAN[c.can_remove_data]}</li>
          <li>Can change the password: {CAN[c.can_change_password]}</li>
          <li>Two-step sign-in: {c.two_step === "unknown" ? "not sure" : c.two_step}</li>
        </ul>
      )}
      <div className="mt-0.5 text-xs text-muted-foreground">Checked {format(new Date(c.at), "PP")}.</div>
    </Line>
  );
}

/** Step 1: the results of BEraced's checks and of anything already tried, in plain words. */
function Found({ acc, checking, onCheck, lastRun, request, password }: { acc: Detail; checking: boolean; onCheck: () => void; lastRun?: RunItem; request?: PrivacyReq; password: React.ReactNode }) {
  const c = acc.site_check;
  const site = c ? SITE_WORDS[c.verdict] ?? SITE_WORDS.up : null;
  const pwOk = acc.has_password && !acc.compromised && !acc.reused_count && !acc.weak;
  return (
    <section className="rounded-lg border bg-card p-4">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">1. What BEraced found</h2>
      <p className="mt-1 text-xs text-muted-foreground">The latest results of BEraced's checks on this account.</p>
      <ul className="mt-3 space-y-3 text-sm">
        <Line tone={checking ? "info" : site?.tone ?? "info"}>
          {checking ? <span>Checking whether {acc.site_name} still exists… this takes a few seconds.</span>
            : c && site ? (
              <>
                <span className="font-medium">{site.text}</span>{c.verdict !== "up" && <span> {c.reason}</span>}
                <div className="mt-0.5 text-xs text-muted-foreground">
                  Checked {format(new Date(c.at), "PP")}. <button className="underline" onClick={onCheck}>Check again</button>
                  <details className="mt-1">
                    <summary className="cursor-pointer">How BEraced checked</summary>
                    <ul className="mt-1 space-y-0.5">
                      <li>Address lookup: {c.dns === "ok" ? "found" : c.dns === "none" ? "no longer exists" : "couldn't tell"}</li>
                      {c.web.map((w) => <li key={w.url}>{w.url}: {w.status ? `answered (${w.status})` : "no answer"}</li>)}
                      <li>Internet Archive's last copy: {c.archive_last ?? "none found"}{c.archive_last && <> (<a className="underline" href={`https://web.archive.org/web/*/${acc.domain}`} target="_blank" rel="noreferrer">see it</a>)</>}</li>
                    </ul>
                  </details>
                </div>
              </>
            ) : <span>Not checked yet. <button className="underline" onClick={onCheck}>Check now</button></span>}
        </Line>

        {!acc.has_password && <Line tone="info">BEraced has no saved password for this account.</Line>}
        {acc.compromised && <Line tone="bad"><span className="font-medium">The password has leaked.</span> It appears {acc.compromised_count.toLocaleString()} times in known data leaks, and attackers try leaked passwords first.</Line>}
        {acc.reused_count > 0 && <Line tone="warn"><span className="font-medium">The password is reused</span> on {acc.reused_count} other account{acc.reused_count === 1 ? "" : "s"}. <Link className="underline" to="/accounts?issue=reused">See them</Link></Line>}
        {acc.weak && <Line tone="warn"><span className="font-medium">The password is weak:</span> short or easy to guess.</Line>}
        {pwOk && <Line tone="ok">No problems with the saved password.</Line>}
        {acc.breaches?.map((b) => <Line key={b} tone="warn">Your email for this site was in the <strong>{b}</strong> data breach.</Line>)}

        {acc.sign_in_check && <CheckLine c={acc.sign_in_check} />}

        {lastRun && (
          <Line tone={lastRun.status === "done" ? "ok" : lastRun.status === "stopped" ? "info" : "bad"}>
            <span className="font-medium">Last attempt ({format(new Date(lastRun.queued_at), "PP")}):</span>{" "}
            {lastRun.status === "done" ? `${WORDS[lastRun.action] ?? "The run"} finished.` : lastRun.status === "stopped" ? "Stopped before it finished." : plainError(lastRun.error)}
          </Line>
        )}
        {request && (
          <Line tone={request.answered_at ? "ok" : "info"}>
            <span className="font-medium">Privacy request:</span>{" "}
            {request.answered_at ? `answered ${format(new Date(request.answered_at), "PP")}.`
              : request.sent_at ? `sent ${format(new Date(request.sent_at), "PP")}${request.deadline_at ? `; they must answer by ${format(new Date(request.deadline_at), "PP")}` : ""}.`
              : `written ${format(new Date(request.created_at), "PP")}, not sent yet.`}{" "}
            <Link className="underline" to="/requests">Open requests</Link>
          </Line>
        )}
      </ul>
      {password && <div className="mt-3">{password}</div>}
      <div className="mt-3 border-t pt-2 text-xs text-muted-foreground"><Link className="underline" to="/activity">Full activity log</Link></div>
    </section>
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
      <div className="font-medium">{r.status === "queued" ? "Waiting to start…" : r.status === "waiting_final_ok" ? `Ready for the final step on ${site}` : r.status === "needs_you" ? `${site} needs you` : r.action === "sign_in_check" ? `Signing in to ${site} and looking around` : "Running"}</div>
      {r.current_step && <p className="mt-1">Now: {r.current_step}</p>}
      {r.needs_you_reason === "mfa" && <p className="mt-1">Enter the sign-in code the site sent you, in the live view.</p>}
      {r.needs_you_reason === "captcha" && <p className="mt-1">Solve the CAPTCHA in the live view.</p>}
      {r.needs_you_reason === "teach" && <p className="mt-1">Open the live view and sign in to {site} yourself, the way you normally do. BEraced records which buttons you press, never what you type.</p>}
      {r.status === "needs_you" && <p className="mt-1">When you've done it in the live view, press Continue.</p>}
      {r.action === "sign_in_check" && r.mode !== "teach" && r.status !== "needs_you" && <p className="mt-1 text-xs text-muted-foreground">You don't need to watch. BEraced changes nothing and shows what it found here when it's done.</p>}
      {r.mode === "claude" && r.status === "running" && r.action !== "sign_in_check" && <p className="mt-1 text-xs text-muted-foreground">BEraced's assistant is working out the steps on this site. You can watch in the live view.</p>}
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

