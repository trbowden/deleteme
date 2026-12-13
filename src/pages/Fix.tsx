/**
 * "Fix 5 today" (Tim, 2026-12-13): one account at a time, what's wrong in a sentence, and one or two
 * buttons. Answers stick ("Keep it" is never asked again). Closing and changing passwords happen on the
 * site itself, in a new tab; BEraced shows the way, makes the new password and saves it afterwards.
 */
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowRight, Check, Copy, ExternalLink, PartyPopper, RefreshCw } from "lucide-react";
import { toast } from "@/lib/notes";
import { PageHeader } from "@/components/AppLayout";
import { RequireTwoStep } from "@/components/RequireTwoStep";
import { Button } from "@/components/ui/button";
import { supabase, useRows, useSave } from "@/hooks/useDb";
import { fn } from "@/integrations/supabase/client";
import { CLEAN_FIELDS } from "@/pages/Dashboard";
import type { CloseWays } from "@/lib/accountFlow";
import { changePasswordUrl, groupOf, progress, queue, strongPassword, why, type CleanAccount } from "@shared/cleanup.ts";

type Row = CleanAccount & {
  url: string | null; delete_url: string | null; privacy_email: string | null; privacy_form_url: string | null; change_password_url: string | null;
  sign_in_check: (CleanAccount["sign_in_check"] & { delete_page?: string; close?: CloseWays }) | null;
};

const PER_DAY = 5;

export default function Fix() {
  const [params] = useSearchParams();
  const rows = useRows<Row[]>(["accounts", "fix"], () => supabase.from("my_accounts")
    .select(`${CLEAN_FIELDS},url,delete_url,privacy_email,privacy_form_url,change_password_url`).limit(5000));
  const [doneIds, setDoneIds] = useState<string[]>([]);
  const [skipped, setSkipped] = useState<string[]>([]);
  const group = params.get("group");
  const first = params.get("id");

  // the day's accounts, fixed when the page opens so answering one doesn't reshuffle the rest
  const todays = useMemo(() => {
    const list = rows.data ?? [];
    let q = queue(list);
    if (group) q = q.filter((a) => groupOf(a) === group);
    const pick = first ? list.find((a) => a.id === first) : undefined;
    if (pick) q = [pick, ...q.filter((a) => a.id !== pick.id)];
    return q.slice(0, PER_DAY + 10).map((a) => a.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(rows.data), group, first]);

  if (!rows.data) return <p className="text-muted-foreground">Loading…</p>;
  const byId = new Map(rows.data.map((a) => [a.id, a]));
  const left = todays.filter((id) => !doneIds.includes(id) && !skipped.includes(id)).map((id) => byId.get(id)!).filter(Boolean);
  const current = doneIds.length < PER_DAY ? left[0] : undefined;
  const p = progress(rows.data);
  const finish = (id: string) => setDoneIds((d) => [...d, id]);

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="Fix 5 today" subtitle={`About 10 minutes. ${p.pct}% cleaned up so far.`} />
      <div className="mb-4 flex gap-1" aria-label={`${doneIds.length} of ${PER_DAY} done`}>
        {Array.from({ length: PER_DAY }, (_, i) => <div key={i} className={`h-2 flex-1 rounded-full ${i < doneIds.length ? "bg-emerald-600" : "bg-muted"}`} />)}
      </div>
      {current ? (
        <Card key={current.id} a={current} onDone={() => finish(current.id)} onSkip={() => setSkipped((s) => [...s, current.id])} />
      ) : (
        <div className="rounded-lg border bg-card p-8 text-center">
          <PartyPopper className="mx-auto h-10 w-10 text-emerald-600" />
          <h2 className="mt-3 text-xl font-semibold">{doneIds.length ? "Done for today" : "Nothing left to fix here"}</h2>
          <p className="mt-1 text-muted-foreground">{doneIds.length ? `You fixed ${doneIds.length} account${doneIds.length === 1 ? "" : "s"}. Your accounts are ${p.pct}% cleaned up.` : "Every account in this group is taken care of."}</p>
          <div className="mt-4 flex justify-center gap-2">
            <Button asChild><Link to="/dashboard">Back to Today</Link></Button>
            {doneIds.length >= PER_DAY && left.length > 0 && <Button variant="outline" onClick={() => setDoneIds([])}>Do 5 more</Button>}
          </div>
        </div>
      )}
    </div>
  );
}

function Card({ a, onDone, onSkip }: { a: Row; onDone: () => void; onSkip: () => void }) {
  const g = groupOf(a);
  const v = a.site_check?.verdict;
  const removeOnly = a.sign_in_check?.problem === "no_account" || v === "abandoned" || v === "insecure";
  const [mode, setMode] = useState<"ask" | "change" | "close">(() => (g === "close" ? "close" : a.in_use ? "change" : "ask"));
  const save = useSave(async (patch: Record<string, unknown>) => {
    const { error } = await supabase.from("accounts").update(patch).eq("id", a.id);
    if (error) throw error;
  }, ["accounts", "needs-count"]);
  const forget = useSave(() => fn("automation", { action: "site_forget", account_id: a.id }), ["accounts", "events", "needs-count"]);

  const answer = (in_use: "yes" | "no" | "unsure") => save.mutate({ in_use }, { onSuccess: () => setMode(in_use === "no" ? "close" : "change") });
  const closed = () => save.mutate({ status: "done", done_at: new Date().toISOString(), status_reason: "You closed it.", in_use: "no" }, { onSuccess: () => { toast.success(`${a.site_name} closed. Nice.`); onDone(); } });
  const keep = () => save.mutate({ in_use: "yes", chosen_action: "keep_secure", status: a.status === "new" ? "reviewed" : a.status }, { onSuccess: onDone });
  const remove = () => forget.mutate(undefined, { onSuccess: () => { toast.success(`${a.site_name} removed from your list.`); onDone(); } });

  return (
    <div className="rounded-lg border bg-card p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate text-xl font-semibold">{a.site_name}</h2>
          <div className="truncate text-sm text-muted-foreground">{a.domain}{a.username ? ` · ${a.username}` : ""}</div>
        </div>
        <Link to={`/accounts/${a.id}`} className="shrink-0 text-sm text-muted-foreground underline">More options</Link>
      </div>
      <p className="mt-3">{mode === "close" && g !== "close" ? "You don't use it any more. Close it so it can't leak." : why(a)}</p>

      {removeOnly ? (
        <div className="mt-4 flex flex-wrap gap-2">
          <Button onClick={remove} disabled={forget.isPending}>Remove it from my list</Button>
          {a.sign_in_check?.problem === "no_account" && <Button variant="outline" onClick={keep}>It's there, keep it</Button>}
        </div>
      ) : mode === "ask" ? (
        <div className="mt-4">
          <div className="font-medium">Do you still use {a.site_name}?</div>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button onClick={() => answer("yes")}>Yes</Button>
            <Button variant="outline" onClick={() => answer("no")}>No</Button>
            <Button variant="outline" onClick={() => answer("unsure")}>Not sure</Button>
          </div>
        </div>
      ) : mode === "close" ? (
        <CloseSteps a={a} onClosed={closed} onKeep={() => setMode("change")} onRemove={remove} />
      ) : (
        <ChangeSteps a={a} onChanged={onDone} onClose={() => setMode("close")} unsure={a.in_use === "unsure"} />
      )}

      <div className="mt-5 flex justify-between border-t pt-3 text-sm">
        <button className="text-muted-foreground underline" onClick={onSkip}>Skip for now</button>
        {!removeOnly && <button className="text-muted-foreground underline" onClick={remove}>Not mine, remove it</button>}
      </div>
    </div>
  );
}

/** How to close it: the delete page BEraced knows, else the help page, the request form or the privacy email. */
function CloseSteps({ a, onClosed, onKeep, onRemove }: { a: Row; onClosed: () => void; onKeep: () => void; onRemove: () => void }) {
  const c = a.sign_in_check?.close;
  const page = a.sign_in_check?.delete_page || a.delete_url || c?.help_page || "";
  const form = c?.privacy_form || a.privacy_form_url || "";
  const email = c?.privacy_email || a.privacy_email || "";
  const letter = `mailto:${email}?subject=${encodeURIComponent("Please delete my account and personal data")}&body=${encodeURIComponent(
    `Hello,\n\nPlease close my ${a.site_name} account${a.username ? ` (${a.username})` : ""} and delete the personal data you hold about me. Please confirm when it's done.\n\nThank you.`)}`;
  return (
    <div className="mt-4 space-y-3">
      <ol className="list-decimal space-y-2 pl-5 text-sm">
        {page ? <li>Open {a.site_name}'s page for closing the account and follow its steps. You may need to sign in.</li>
          : form ? <li>{a.site_name} takes deletion requests through a form. Fill it in with your email address.</li>
          : email ? <li>Send {a.site_name} a short email asking them to close the account. BEraced has written it; check it and press Send.</li>
          : <li>BEraced doesn't know {a.site_name}'s way yet. Sign in and look under Settings or Account for "Delete" or "Close", or search for it.</li>}
        <li>Come back and press "I closed it".</li>
      </ol>
      <div className="flex flex-wrap gap-2">
        {page ? <Button asChild><a href={page} target="_blank" rel="noreferrer"><ExternalLink className="mr-1 h-4 w-4" /> Open the page</a></Button>
          : form ? <Button asChild><a href={form} target="_blank" rel="noreferrer"><ExternalLink className="mr-1 h-4 w-4" /> Open the form</a></Button>
          : email ? <Button asChild><a href={letter}><ExternalLink className="mr-1 h-4 w-4" /> Write the email</a></Button>
          : <Button asChild><a href={`https://duckduckgo.com/?q=${encodeURIComponent(`how to delete ${a.site_name} account`)}`} target="_blank" rel="noreferrer"><ExternalLink className="mr-1 h-4 w-4" /> Search how to close it</a></Button>}
        <Button variant="outline" onClick={onClosed}><Check className="mr-1 h-4 w-4" /> I closed it</Button>
      </div>
      <div className="flex flex-wrap gap-4 text-sm">
        <button className="underline" onClick={onKeep}>I want to keep it</button>
        <button className="underline" onClick={onRemove}>It's already gone, remove it from my list</button>
      </div>
    </div>
  );
}

/** A new password: BEraced makes a strong one, the user changes it on the site, and BEraced saves it. */
function ChangeSteps({ a, onChanged, onClose, unsure }: { a: Row; onChanged: () => void; onClose: () => void; unsure: boolean }) {
  const [pw, setPw] = useState(() => strongPassword());
  const [copied, setCopied] = useState(false);
  const save = useSave(() => fn("vault", { action: "set_password", account_id: a.id, password: pw, changed: true }), ["accounts", "manager-sync", "events"]);
  const copy = async () => {
    await navigator.clipboard.writeText(pw);
    setCopied(true);
    toast.success("Copied. Paste it as the new password on the site.");
  };
  const link = changePasswordUrl(a.domain, a.change_password_url || a.sign_in_check?.close?.change_password);
  return (
    <div className="mt-4 space-y-3">
      {unsure && <p className="text-sm text-muted-foreground">Not sure? Changing the password is safe either way. If you find you don't need it, close it instead.</p>}
      <ol className="list-decimal space-y-3 pl-5 text-sm">
        <li>
          Copy this new password:
          <div className="mt-1 flex items-center gap-2">
            <code className="rounded bg-muted px-2 py-1 font-mono text-base">{pw}</code>
            <Button size="sm" variant="outline" onClick={copy} aria-label="Copy the new password"><Copy className="h-4 w-4" /></Button>
            <Button size="sm" variant="ghost" onClick={() => { setPw(strongPassword()); setCopied(false); }} aria-label="Make another password"><RefreshCw className="h-4 w-4" /></Button>
          </div>
        </li>
        <li>Open {a.site_name}'s change-password page, sign in if it asks, and paste it as the new password. <a href={link} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">Open it <ExternalLink className="h-3 w-3" /></a></li>
        <li>Come back and save it here, so BEraced and your password manager have it.</li>
      </ol>
      <RequireTwoStep what="save your new password">
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => save.mutate(undefined, { onSuccess: () => { toast.success(`Saved. ${a.site_name} has a strong password now.`); onChanged(); } })} disabled={save.isPending || !copied}>
            <Check className="mr-1 h-4 w-4" /> I changed it, save it
          </Button>
          <Button variant="outline" onClick={onClose}>Close it instead <ArrowRight className="ml-1 h-4 w-4" /></Button>
        </div>
      </RequireTwoStep>
      {!copied && <p className="text-xs text-muted-foreground">Copy the password first, so the one you save is the one you used.</p>}
    </div>
  );
}
