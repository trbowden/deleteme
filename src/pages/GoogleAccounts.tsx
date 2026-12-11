import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { ExternalLink, Mail, Plus, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/AppLayout";
import { Confirm } from "@/components/Confirm";
import { Grade } from "@/components/Badges";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { supabase, useRows, useSave } from "@/hooks/useDb";
import { fn } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { useEntitlements, useUsage } from "@/lib/entitlements";

interface GA {
  id: string; label: string; color: string; email: string | null; aliases: string[]; gmail_connected_at: string | null; gmail_last_scan_at: string | null;
  last_import_at: string | null; security_checklist: Record<string, boolean>; score: number | null;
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
  const save = useSave(async () => {
    const addr = email.trim().toLowerCase();
    const { error } = await supabase.from("google_accounts").insert({ user_id: profile!.id, label: label.trim(), email: addr || null, color });
    if (error?.code === "23505") throw new Error(`${addr} is already on your list. To connect its Gmail, use Connect Gmail on that account below.`);
    if (error) throw new Error(error.message);
  }, ["google_accounts", "usage"], "Google account added");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild><Button><Plus className="mr-1 h-4 w-4" /> Add Google account</Button></DialogTrigger>
      <DialogContent>
        <DialogHeader><DialogTitle>Add a Google account</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div><Label>Name it</Label><Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Personal, Work, Old Gmail…" /></div>
          <div><Label>Its Gmail address</Label><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@gmail.com" />
            <p className="mt-1 text-xs text-muted-foreground">Used for breach checks and to make sure you connect the right Gmail.</p></div>
          <div><Label>Color</Label><div className="mt-1 flex gap-2">{COLORS.map((c) => <button key={c} type="button" aria-label={`Color ${c}`} onClick={() => setColor(c)} className={`h-7 w-7 rounded-full border-2 ${color === c ? "border-foreground" : "border-transparent"}`} style={{ background: c }} />)}</div></div>
        </div>
        <DialogFooter><Button disabled={!label.trim() || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: () => { onOpenChange(false); setLabel(""); setEmail(""); } })}>Add account</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function GoogleAccounts() {
  const [params, setParams] = useSearchParams();
  const [adding, setAdding] = useState(params.get("first") === "1");
  const q = useRows<GA[]>(["google_accounts"], () => supabase.from("google_accounts").select("*").order("created_at"));
  const ent = useEntitlements();
  const usage = useUsage();
  const limit = ent.limit("google_accounts");

  useEffect(() => {
    const g = params.get("gmail");
    if (!g) return;
    const msg: Record<string, string> = {
      connected: "Gmail connected", declined: "Gmail access wasn't granted", expired: "That took too long; please try again",
      failed: "Gmail couldn't be connected. Try again.", wrong_account: `You signed in to Google as ${params.get("email")}, which isn't this account's address.`,
      duplicate: `${params.get("email")} is already on your list as another account. Connect Gmail on that one instead.`,
    };
    (g === "connected" ? toast.success : toast.error)(msg[g] ?? "Gmail connection finished");
    setParams({}, { replace: true });
  }, [params, setParams]);

  const update = useSave(async (v: { id: string; patch: Partial<GA> }) => {
    const { error } = await supabase.from("google_accounts").update({ ...v.patch, ...(v.patch.security_checklist ? { security_checklist_at: new Date().toISOString() } : {}) }).eq("id", v.id);
    if (error) throw error;
  }, ["google_accounts"]);
  const remove = useSave(async (id: string) => {
    const { error } = await supabase.from("google_accounts").delete().eq("id", id);
    if (error) throw error;
  }, ["google_accounts", "accounts", "usage"], "Google account removed");
  const connect = useSave(async (id: string) => {
    const { url } = await fn<{ url: string }>("google", { action: "connect", google_account_id: id });
    window.location.href = url;
  }, []);
  const disconnect = useSave((id: string) => fn("google", { action: "disconnect", google_account_id: id }), ["google_accounts"], "Gmail disconnected");
  const discover = useSave(() => fn("google", { action: "discover" }), ["accounts"], undefined);

  return (
    <div>
      <PageHeader title="Google accounts" subtitle={`Connect each Google account you use. Each gets its own security score. ${limit != null ? `Your plan allows ${limit}; you have ${usage.data?.google_accounts ?? 0}.` : ""}`}
        actions={<AddAccount open={adding} onOpenChange={setAdding} />} />
      {limit != null && (usage.data?.google_accounts ?? 0) >= limit && <p className="mb-4 text-sm">Need more? <Link to="/billing" className="underline">Upgrade your plan</Link>.</p>}
      <div className="space-y-4">
        {q.data?.map((g) => (
          <div key={g.id} className="rounded-lg border bg-card p-4" style={{ borderLeft: `4px solid ${g.color}` }}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="text-lg font-medium">{g.label}</div>
                <div className="text-sm text-muted-foreground">{g.email ?? "No address"}{g.aliases?.length ? ` · also ${g.aliases.join(", ")}` : ""}</div>
                <div className="mt-1 text-sm">Score: <Grade score={g.score} /></div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" asChild><Link to={`/import?ga=${g.id}`}>Import passwords</Link></Button>
                {g.gmail_connected_at
                  ? <Button variant="outline" size="sm" onClick={() => disconnect.mutate(g.id)}><Mail className="mr-1 h-4 w-4" /> Disconnect Gmail</Button>
                  : <Button variant="outline" size="sm" onClick={() => connect.mutate(g.id)} disabled={connect.isPending}><Mail className="mr-1 h-4 w-4" /> Connect Gmail (optional)</Button>}
                <Confirm destructive trigger={<Button variant="ghost" size="sm" aria-label={`Remove ${g.label}`}><Trash2 className="h-4 w-4" /></Button>}
                  title={`Remove ${g.label} from BEraced?`} body="Its Gmail connection is removed. Accounts found only through it stay in your inventory until you delete them." confirm="Remove" onConfirm={() => remove.mutate(g.id)} />
              </div>
            </div>
            {g.gmail_connected_at && (
              <p className="mt-2 text-sm text-muted-foreground">Gmail connected (read sign-up and receipt emails, save drafts). {g.gmail_last_scan_at ? `Last scanned ${new Date(g.gmail_last_scan_at).toLocaleDateString()}.` : ""}{" "}
                {ent.has("gmail_discovery") ? <button className="underline" onClick={() => discover.mutate(undefined, { onSuccess: (r: { report?: string }) => toast.success(r?.report ?? "Done") })}>{discover.isPending ? "Scanning…" : "Find accounts in Gmail now"}</button>
                  : <Link to="/billing" className="underline">Finding accounts in Gmail needs Plus</Link>}</p>
            )}
            <div className="mt-4">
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
            </div>
            <div className="mt-4 max-w-md">
              <Label className="text-sm">Other addresses for this account (for breach checks)</Label>
              <Input defaultValue={(g.aliases ?? []).join(", ")} placeholder="alias@example.com, old@yahoo.com"
                onBlur={(e) => update.mutate({ id: g.id, patch: { aliases: e.target.value.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean) } })} />
            </div>
          </div>
        ))}
        {q.data && !q.data.length && <p className="text-muted-foreground">No Google accounts yet. Add your first one to begin.</p>}
      </div>
    </div>
  );
}
