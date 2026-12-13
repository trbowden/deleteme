import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/notes";
import { ExternalLink, Eye, KeyRound, Mail, Plus, Search, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/AppLayout";
import { Confirm } from "@/components/Confirm";
import { Grade } from "@/components/Badges";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { RequireTwoStep } from "@/components/RequireTwoStep";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { supabase, useRows, useSave } from "@/hooks/useDb";
import { fn } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { useEntitlements, useUsage } from "@/lib/entitlements";
import { mailboxLoginFor, otherAddresses, type LoginRow } from "@/lib/addresses";

type Provider = "google" | "microsoft" | "yahoo" | "aol" | "icloud" | "other";
interface GA {
  id: string; label: string; color: string; email: string | null; aliases: string[]; gmail_connected_at: string | null; gmail_last_scan_at: string | null;
  last_import_at: string | null; security_checklist: Record<string, boolean>; score: number | null; provider: Provider; imap_host: string | null;
  source: "manual" | "found"; created_at: string;
}

/** Each kind of mailbox: how BEraced reads it, and where its own security settings live. */
export const PROVIDERS: Record<Provider, { label: string; mail: string; example: string; how: "google" | "microsoft" | "app_password"; appPasswordUrl?: string; appPasswordSteps?: string[] }> = {
  google: { label: "Gmail / Google", mail: "Gmail", example: "you@gmail.com", how: "google" },
  microsoft: { label: "Outlook, Hotmail or Live", mail: "Outlook", example: "you@outlook.com", how: "microsoft" },
  yahoo: { label: "Yahoo Mail", mail: "Yahoo Mail", example: "you@yahoo.com", how: "app_password", appPasswordUrl: "https://login.yahoo.com/account/security/app-passwords",
    appPasswordSteps: ["Open Yahoo's App passwords page (link below) and sign in.", "Choose Generate app password, name it BEraced, and press Generate.", "Copy the password Yahoo shows and paste it here."] },
  aol: { label: "AOL Mail", mail: "AOL Mail", example: "you@aol.com", how: "app_password", appPasswordUrl: "https://login.aol.com/account/security/app-passwords",
    appPasswordSteps: ["Open AOL's App passwords page (link below) and sign in.", "Choose Generate app password, name it BEraced, and press Generate.", "Copy the password AOL shows and paste it here."] },
  icloud: { label: "iCloud Mail", mail: "iCloud Mail", example: "you@icloud.com", how: "app_password", appPasswordUrl: "https://account.apple.com/account/manage/section/security",
    appPasswordSteps: ["Open your Apple Account's Sign-In and Security page (link below) and sign in.", "Choose App-Specific Passwords, then the + button, and name it BEraced.", "Copy the password Apple shows and paste it here."] },
  other: { label: "Other (IMAP)", mail: "mailbox", example: "you@example.com", how: "app_password",
    appPasswordSteps: ["In your email provider's security settings, create an app password (or use your mail password if it has no app passwords).", "Enter your provider's IMAP server below, for example imap.example.com.", "Paste the password here."] },
};

/** Guess the provider from the address. */
export function providerFor(email: string): Provider {
  const d = email.split("@")[1]?.toLowerCase() ?? "";
  if (/^(gmail|googlemail)\.com$/.test(d)) return "google";
  if (/^(outlook|hotmail|live|msn)\./.test(d)) return "microsoft";
  if (/^(yahoo|ymail|rocketmail)\./.test(d)) return "yahoo";
  if (/^(aol|aim)\.com$/.test(d)) return "aol";
  if (/^(icloud|me|mac)\.com$/.test(d)) return "icloud";
  return "other";
}

const COLORS = ["#2563eb", "#16a34a", "#9333ea", "#ea580c", "#0891b2", "#db2777", "#4b5563", "#ca8a04"];
const CHECKLIST: { key: string; label: string; link: string }[] = [
  { key: "two_step", label: "2-Step Verification is on", link: "https://myaccount.google.com/signinoptions/two-step-verification" },
  { key: "recovery_phone", label: "Recovery phone is current", link: "https://myaccount.google.com/signinoptions/rescuephone" },
  { key: "recovery_email", label: "Recovery email is current", link: "https://myaccount.google.com/recovery/email" },
  { key: "third_party_reviewed", label: "Reviewed apps and sites with access to this account", link: "https://myaccount.google.com/connections" },
  { key: "devices_reviewed", label: "Reviewed signed-in devices", link: "https://myaccount.google.com/device-activity" },
  { key: "checkup_done", label: "Ran Google's Password Checkup", link: "https://passwords.google.com/checkup" },
];

function AddAccount({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { profile } = useAuth();
  const [label, setLabel] = useState("");
  const [email, setEmail] = useState("");
  const [color, setColor] = useState(COLORS[0]);
  const [provider, setProvider] = useState<Provider | "">("");
  const [host, setHost] = useState("");
  const prov: Provider = provider || (email.includes("@") ? providerFor(email) : "google");
  const save = useSave(async () => {
    const addr = email.trim().toLowerCase();
    const { error } = await supabase.from("google_accounts").insert({ user_id: profile!.id, label: label.trim(), email: addr || null, color, provider: prov, imap_host: prov === "other" ? host.trim().toLowerCase() || null : null });
    if (error?.code === "23505") throw new Error(`${addr} is already on your list.`);
    if (error?.code === "23514") throw new Error("Check the mail server address (for example imap.example.com).");
    if (error) throw new Error(error.message);
  }, ["google_accounts", "usage"], "Email account added");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild><Button><Plus className="mr-1 h-4 w-4" /> Add email account</Button></DialogTrigger>
      <DialogContent>
        <DialogHeader><DialogTitle>Add an email account</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>Its email address</Label><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@gmail.com, you@outlook.com, you@yahoo.com…" />
            <p className="mt-1 text-xs text-muted-foreground">Used for breach checks, to find accounts in this mailbox, and to make sure you connect the right one.</p></div>
          <div><Label>Email provider</Label>
            <Select value={prov} onValueChange={(v) => setProvider(v as Provider)}>
              <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
              <SelectContent>{(Object.keys(PROVIDERS) as Provider[]).map((k) => <SelectItem key={k} value={k}>{PROVIDERS[k].label}</SelectItem>)}</SelectContent>
            </Select></div>
          {prov === "other" && <div><Label>Mail server (IMAP)</Label><Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="imap.example.com" /></div>}
          <div><Label>Name it</Label><Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Personal, Work, Old Yahoo…" /></div>
          <div><Label>Color</Label><div className="mt-1 flex gap-2">{COLORS.map((c) => <button key={c} type="button" aria-label={`Color ${c}`} onClick={() => setColor(c)} className={`h-7 w-7 rounded-full border-2 ${color === c ? "border-foreground" : "border-transparent"}`} style={{ background: c }} />)}</div></div>
        </div>
        <DialogFooter><Button disabled={!label.trim() || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: () => { onOpenChange(false); setLabel(""); setEmail(""); } })}>Add account</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Yahoo, AOL, iCloud and other mailboxes: BEraced reads them with an app password the user creates. */
function AppPasswordDialog({ g, onClose }: { g: GA | null; onClose: () => void }) {
  const [pw, setPw] = useState("");
  const p = g ? PROVIDERS[g.provider] : null;
  const save = useSave(() => fn("google", { action: "connect_imap", google_account_id: g!.id, app_password: pw }), ["google_accounts"], "Mailbox connected");
  return (
    <Dialog open={Boolean(g)} onOpenChange={(o) => { if (!o) { setPw(""); onClose(); } }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Connect {p?.mail} for {g?.email}</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">BEraced only reads who sent your sign-up and receipt emails. It never sends, changes or deletes mail. You can remove the app password at your provider anytime.</p>
        <ol className="list-decimal space-y-1 pl-5 text-sm">{p?.appPasswordSteps?.map((t) => <li key={t}>{t}</li>)}</ol>
        {p?.appPasswordUrl && <a className="inline-flex items-center gap-1 text-sm text-primary underline" href={p.appPasswordUrl} target="_blank" rel="noreferrer">Open {p.mail}'s app passwords <ExternalLink className="h-3 w-3" /></a>}
        <RequireTwoStep what="save an app password">
          <div><Label>App password</Label><Input value={pw} onChange={(e) => setPw(e.target.value)} type="password" autoComplete="off" placeholder="xxxx xxxx xxxx xxxx" /></div>
          <DialogFooter className="mt-3"><Button disabled={pw.replace(/\s/g, "").length < 8 || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: () => { setPw(""); onClose(); } })}>{save.isPending ? "Checking with the mail server…" : "Check and connect"}</Button></DialogFooter>
        </RequireTwoStep>
      </DialogContent>
    </Dialog>
  );
}

export default function EmailAccounts() {
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState(params.get("first") === "1");
  const q = useRows<GA[]>(["google_accounts"], () => supabase.from("google_accounts").select("*").order("created_at"));
  const ent = useEntitlements();
  const usage = useUsage();
  const limit = ent.limit("google_accounts");
  const qc = useQueryClient();

  useEffect(() => {
    const g = params.get("gmail");
    if (!g) return;
    const msg: Record<string, string> = {
      connected: "Mailbox connected", declined: "Access wasn't granted", expired: "That took too long; please try again",
      failed: "The mailbox couldn't be connected. Try again.", wrong_account: `You signed in as ${params.get("email")}, which isn't this account's address.`,
      duplicate: `${params.get("email")} is already on your list as another account. Connect that one instead.`,
    };
    (g === "connected" ? toast.success : toast.error)(msg[g] ?? "Connection finished");
    setParams({}, { replace: true });
  }, [params, setParams]);

  const update = useSave(async (v: { id: string; patch: Partial<GA> }) => {
    const { error } = await supabase.from("google_accounts").update({ ...v.patch, ...(v.patch.security_checklist ? { security_checklist_at: new Date().toISOString() } : {}) }).eq("id", v.id);
    if (error) throw error;
  }, ["google_accounts"]);
  const { profile } = useAuth();
  // every login in the password list, to find the user's other addresses and their mailbox passwords
  const logins = useRows<LoginRow[]>(["accounts", "logins"], () => supabase.from("accounts").select("id,site_name,domain,username,has_password").limit(5000));
  const ignored = useRows<{ ignored_addresses: string[] }>(["profiles", "ignored"], () => supabase.from("profiles").select("ignored_addresses").eq("id", profile?.id ?? "").maybeSingle(), Boolean(profile?.id));
  const known = (q.data ?? []).flatMap((g) => [g.email ?? "", ...(g.aliases ?? [])]).filter(Boolean);
  const remove = useSave(async (g: GA) => {
    const { error } = await supabase.from("google_accounts").delete().eq("id", g.id);
    if (error) throw error;
    // a found address the user removed isn't added again
    if (g.source === "found" && g.email && profile?.id) {
      const list = [...new Set([...(ignored.data?.ignored_addresses ?? []), g.email.toLowerCase()])];
      await supabase.from("profiles").update({ ignored_addresses: list }).eq("id", profile.id);
    }
  }, ["google_accounts", "accounts", "usage", "profiles"], "Email account removed");

  // add the other addresses found in the password list (once each; never one the user removed)
  const adding_ = useRef(false);
  // the plan's limit applies to using addresses, not listing them: added by hand first, then found ones, oldest first
  // (the same order as email_account_in_plan() in the database, which enforces it)
  const ordered = [...(q.data ?? [])].sort((a, b) => Number(a.source === "found") - Number(b.source === "found") || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  const inPlan = new Set(limit == null ? ordered.map((g) => g.id) : ordered.slice(0, limit).map((g) => g.id));
  const over = (q.data?.length ?? 0) - inPlan.size;
  useEffect(() => {
    if (adding_.current || !q.data || !logins.data || !ignored.data || !profile?.id) return;
    const found = otherAddresses(logins.data, known, ignored.data.ignored_addresses ?? []);
    if (!found.length) return;
    adding_.current = true;
    (async () => {
      let added = 0;
      // every address is listed; the plan decides how many BEraced works on (inPlan below)
      for (const [i, f] of found.entries()) {
        const { error } = await supabase.from("google_accounts").insert({
          user_id: profile.id, label: f.email, email: f.email, color: COLORS[(q.data!.length + i) % COLORS.length], provider: providerFor(f.email), source: "found",
        });
        if (!error) added++;
      }
      if (added) {
        toast.success(`Added ${added} email address${added === 1 ? "" : "es"} found in your passwords`);
        qc.invalidateQueries({ queryKey: ["google_accounts"] });
        qc.invalidateQueries({ queryKey: ["usage"] });
      }
    })();
  }, [q.data, logins.data, ignored.data, profile?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [shown, setShown] = useState<Record<string, string>>({});
  const reveal = useSave(async (v: { gaId: string; accountId: string }) => {
    const { password } = await fn<{ password: string }>("vault", { action: "reveal", account_id: v.accountId });
    setShown((m) => ({ ...m, [v.gaId]: password }));
  }, ["events"]);
  const connect = useSave(async (id: string) => {
    const { url } = await fn<{ url: string }>("google", { action: "connect", google_account_id: id });
    window.location.href = url;
  }, []);
  const disconnect = useSave((id: string) => fn("google", { action: "disconnect", google_account_id: id }), ["google_accounts"], "Mailbox disconnected");
  const [appPw, setAppPw] = useState<GA | null>(null);
  const discover = useSave(() => fn("google", { action: "discover" }), ["accounts"], undefined);

  return (
    <div>
      <PageHeader title="Email accounts" subtitle={`Add each email address you sign up to things with: Gmail, Outlook, Yahoo, iCloud or any other. Each gets its own security score. ${limit != null ? `Your plan covers ${limit}; you have ${q.data?.length ?? 0}.` : ""}`}
        actions={<AddAccount open={adding} onOpenChange={setAdding} />} />
      {limit != null && !over && (usage.data?.google_accounts ?? 0) >= limit && <p className="mb-4 text-sm">Need more? <Link to="/billing" className="underline">Upgrade your plan</Link>.</p>}
      {over > 0 && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm">
          <div><div className="font-medium">You have {q.data?.length} email addresses. Your plan covers {limit}.</div>
            <div className="text-muted-foreground">BEraced shows them all, but imports passwords, reads mail and checks accounts only for the {limit} your plan covers. Upgrade to use the other {over}.</div></div>
          <Button asChild><Link to="/billing">Upgrade to use all {q.data?.length}</Link></Button>
        </div>
      )}
      <div className="space-y-4">
        {ordered.map((g) => !inPlan.has(g.id) ? (
          <div key={g.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed bg-muted/30 p-4" style={{ borderLeft: `4px solid ${g.color}` }}>
            <div>
              <div className="font-medium text-muted-foreground">{g.email ?? g.label}</div>
              <div className="text-xs text-muted-foreground">{g.source === "found" ? `Found in your passwords: ${(logins.data ?? []).filter((l) => (l.username ?? "").trim().toLowerCase() === g.email?.toLowerCase()).length} accounts use it. ` : ""}Over your plan's limit of {limit}: not imported, read or checked.</div>
            </div>
            <div className="flex gap-2">
              <Button size="sm" asChild><Link to="/billing">Upgrade to use it</Link></Button>
              <Confirm destructive trigger={<Button variant="ghost" size="sm" aria-label={`Remove ${g.label}`}><Trash2 className="h-4 w-4" /></Button>}
                title={`Remove ${g.label} from BEraced?`} body="It won't be added again." confirm="Remove" onConfirm={() => remove.mutate(g)} />
            </div>
          </div>
        ) : (
          <div key={g.id} className="rounded-lg border bg-card p-4" style={{ borderLeft: `4px solid ${g.color}` }}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="text-lg font-medium">{g.label}</div>
                <div className="text-sm text-muted-foreground">{g.email ?? "No address"} · {PROVIDERS[g.provider]?.label ?? g.provider}{g.aliases?.length ? ` · also ${g.aliases.join(", ")}` : ""}</div>
                <div className="mt-1 text-sm">Score: <Grade score={g.score} /></div>
                {g.source === "found" && <div className="mt-1 inline-flex items-center gap-1 rounded-full bg-sky-100 px-2 py-0.5 text-xs text-sky-800"><Search className="h-3 w-3" />Found in your passwords: {(logins.data ?? []).filter((l) => (l.username ?? "").trim().toLowerCase() === g.email?.toLowerCase()).length} accounts use it</div>}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" asChild><Link to={`/import?ga=${g.id}`}>Import passwords</Link></Button>
                {g.gmail_connected_at
                  ? <Button variant="outline" size="sm" onClick={() => disconnect.mutate(g.id)}><Mail className="mr-1 h-4 w-4" /> Disconnect {PROVIDERS[g.provider]?.mail}</Button>
                  : PROVIDERS[g.provider]?.how === "app_password"
                    ? <Button variant="outline" size="sm" onClick={() => setAppPw(g)} disabled={!g.email}><Mail className="mr-1 h-4 w-4" /> Connect {PROVIDERS[g.provider].mail}</Button>
                    : <Button variant="outline" size="sm" onClick={() => connect.mutate(g.id)} disabled={connect.isPending}><Mail className="mr-1 h-4 w-4" /> Connect {PROVIDERS[g.provider]?.mail}</Button>}
                <Confirm destructive trigger={<Button variant="ghost" size="sm" aria-label={`Remove ${g.label}`}><Trash2 className="h-4 w-4" /></Button>}
                  title={`Remove ${g.label} from BEraced?`} body="Its mailbox connection is removed. Accounts found only through it stay in your inventory until you delete them." confirm="Remove" onConfirm={() => remove.mutate(g)} />
              </div>
            </div>
            {g.email && !g.last_import_at && (() => {
              const login = mailboxLoginFor(logins.data ?? [], g.email);
              return (
                <div className="mt-3 rounded-md border bg-muted/40 p-3 text-sm">
                  <div className="font-medium">Import this address's passwords</div>
                  <p className="text-muted-foreground">Sign in to {g.email} on its password manager ({PROVIDERS[g.provider]?.label ?? "its provider"}), export the passwords, and import the file here.</p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span className="font-mono">{g.email}</span>
                    {login ? (
                      shown[g.id] ? <span className="rounded bg-background px-2 py-0.5 font-mono">{shown[g.id]}</span> : (
                        <RequireTwoStep what="show a saved password">
                          <Button size="sm" variant="outline" onClick={() => reveal.mutate({ gaId: g.id, accountId: login.id })} disabled={reveal.isPending}><Eye className="mr-1 h-4 w-4" />Show its password (logged)</Button>
                        </RequireTwoStep>
                      )
                    ) : <span className="flex items-center gap-1 text-muted-foreground"><KeyRound className="h-3.5 w-3.5" />Its password isn't in the file you imported.</span>}
                    <Button size="sm" asChild><Link to={`/import?ga=${g.id}${g.provider === "google" ? "&from=google" : ""}`}>Import passwords</Link></Button>
                  </div>
                  {login && <p className="mt-1 text-xs text-muted-foreground">From your saved login on <Link to={`/accounts/${login.id}`} className="underline">{login.site_name}</Link>.</p>}
                </div>
              );
            })()}
            {g.gmail_connected_at && (
              <p className="mt-2 text-sm text-muted-foreground">{PROVIDERS[g.provider]?.mail} connected (BEraced reads who sent sign-up and receipt emails{g.provider === "google" ? ", and can save request letters as drafts" : ""}). {g.gmail_last_scan_at ? `Last scanned ${new Date(g.gmail_last_scan_at).toLocaleDateString()}.` : ""}{" "}
                {ent.has("gmail_discovery") ? <button className="underline" onClick={() => discover.mutate(undefined, { onSuccess: (r: { report?: string }) => toast.success(r?.report ?? "Done") })}>{discover.isPending ? "Scanning…" : "Find accounts in my email now"}</button>
                  : <Link to="/billing" className="underline">Finding accounts in your email needs Plus</Link>}</p>
            )}
            {g.provider === "google" && <div className="mt-4">
              <div className="text-sm font-medium">Google Security Checkup</div>
              <p className="text-xs text-muted-foreground">Google has no way for apps to read these, so open each link, check, and tick it here. Ticks raise the score.</p>
              <div className="mt-2 grid gap-1 md:grid-cols-2">
                {CHECKLIST.map((c) => (
                  <label key={c.key} className="flex items-center gap-2 text-sm">
                    <Checkbox checked={g.security_checklist?.[c.key] === true}
                      onCheckedChange={(v) => update.mutate({ id: g.id, patch: { security_checklist: { ...g.security_checklist, [c.key]: v === true } } })} />
                    {c.label}
                    <a href={c.link} target="_blank" rel="noreferrer" className="text-primary" aria-label={`Open: ${c.label}`}><ExternalLink className="h-3 w-3" /></a>
                  </label>
                ))}
              </div>
            </div>}
            <div className="mt-4 max-w-md">
              <Label className="text-sm">Other addresses for this account (for breach checks)</Label>
              <Input defaultValue={(g.aliases ?? []).join(", ")} placeholder="alias@example.com, old@yahoo.com"
                onBlur={(e) => update.mutate({ id: g.id, patch: { aliases: e.target.value.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean) } })} />
            </div>
          </div>
        ))}
        {q.data && !q.data.length && <p className="text-muted-foreground">No email accounts yet. Add your first one to begin.</p>}
      </div>
      <AppPasswordDialog g={appPw} onClose={() => setAppPw(null)} />
    </div>
  );
}
