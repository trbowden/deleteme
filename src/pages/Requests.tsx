import { useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "@/lib/notes";
import { differenceInCalendarDays, format } from "date-fns";
import { Copy, ExternalLink, Mail } from "lucide-react";
import { PageHeader } from "@/components/AppLayout";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { supabase, useRows, useSave } from "@/hooks/useDb";
import { fn } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";

interface Req {
  id: string; account_id: string | null; law: string; recipient: string | null; subject: string; body: string; status: string;
  sent_at: string | null; deadline_at: string | null; answered_at: string | null; followup_count: number; created_at: string;
  accounts: { site_name: string; domain: string } | null;
}
interface GA { id: string; label: string; email: string | null; gmail_connected_at: string | null; provider: string }

const RSTATUS: Record<string, { label: string; tone: string }> = {
  draft: { label: "Draft", tone: "bg-slate-100 text-slate-800" },
  drafted_in_gmail: { label: "In your Gmail drafts", tone: "bg-blue-100 text-blue-900" },
  sent: { label: "Sent, waiting for an answer", tone: "bg-violet-100 text-violet-900" },
  answered: { label: "Answered", tone: "bg-emerald-100 text-emerald-900" },
  overdue: { label: "Overdue", tone: "bg-red-100 text-red-900" },
  closed: { label: "Closed", tone: "bg-slate-50 text-slate-500" },
};
const LAW: Record<string, string> = { gdpr: "GDPR (EU/UK)", ccpa: "CCPA (California)", state: "State privacy law", generic: "General request" };

function Deadline({ r }: { r: Req }) {
  if (!r.deadline_at || ["answered", "closed", "draft", "drafted_in_gmail"].includes(r.status)) return null;
  const d = differenceInCalendarDays(new Date(r.deadline_at), new Date());
  return (
    <span className={cn("text-xs", d < 0 ? "text-red-700" : d <= 7 ? "text-amber-700" : "text-muted-foreground")}>
      {d < 0 ? `Deadline passed ${-d} day${d === -1 ? "" : "s"} ago` : `Answer due by ${format(new Date(r.deadline_at), "d MMM yyyy")} (${d} day${d === 1 ? "" : "s"})`}
    </span>
  );
}

export default function Requests() {
  const [filter, setFilter] = useState("open");
  const [open, setOpen] = useState<Req | null>(null);
  const reqs = useRows<Req[]>(["privacy_requests"], () =>
    supabase.from("privacy_requests").select("*, accounts(site_name, domain)").order("created_at", { ascending: false }));
  const gas = useRows<GA[]>(["google_accounts", "requests"], () => supabase.from("google_accounts").select("id,label,email,gmail_connected_at,provider").order("created_at"));
  const rows = (reqs.data ?? []).filter((r) => filter === "all" || (filter === "open" ? !["answered", "closed"].includes(r.status) : r.status === filter));
  const overdue = (reqs.data ?? []).filter((r) => r.status === "overdue").length;

  return (
    <div>
      <PageHeader
        title="Privacy requests"
        subtitle="Letters asking a company to delete your data, for sites BEraced can't do by itself. The law gives most companies 30 or 45 days to answer."
        actions={
          <Select value={filter} onValueChange={setFilter}>
            <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="open">Open requests</SelectItem>
              <SelectItem value="overdue">Overdue</SelectItem>
              <SelectItem value="answered">Answered</SelectItem>
              <SelectItem value="closed">Closed</SelectItem>
              <SelectItem value="all">All</SelectItem>
            </SelectContent>
          </Select>
        }
      />
      {overdue > 0 && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm">
          {overdue} request{overdue === 1 ? " is" : "s are"} past the legal deadline. Send a follow-up, or close the request if you've given up on it.
        </div>
      )}
      {reqs.isLoading ? <p className="text-muted-foreground">Loading…</p> : rows.length === 0 ? (
        <div className="rounded-lg border p-6 text-sm text-muted-foreground">
          No requests here. To write one, open an account on the <Link className="underline" to="/accounts">Accounts</Link> page and choose "Write a deletion request".
        </div>
      ) : (
        <div className="divide-y rounded-lg border">
          {rows.map((r) => (
            <button key={r.id} className="flex w-full flex-wrap items-center gap-3 p-3 text-left hover:bg-muted/50" onClick={() => setOpen(r)}>
              <div className="min-w-0 flex-1">
                <div className="font-medium">{r.accounts?.site_name ?? r.recipient ?? "Request"}</div>
                <div className="truncate text-xs text-muted-foreground">{LAW[r.law]} · to {r.recipient ?? "no address yet"}{r.followup_count ? ` · ${r.followup_count} follow-up${r.followup_count > 1 ? "s" : ""}` : ""}</div>
                <Deadline r={r} />
              </div>
              <span className={cn("rounded px-2 py-0.5 text-xs", RSTATUS[r.status]?.tone)}>{RSTATUS[r.status]?.label ?? r.status}</span>
            </button>
          ))}
        </div>
      )}
      {open && <RequestDialog r={open} gas={gas.data ?? []} onClose={() => setOpen(null)} />}
    </div>
  );
}

function RequestDialog({ r, gas, onClose }: { r: Req; gas: GA[]; onClose: () => void }) {
  const connected = gas.filter((g) => g.gmail_connected_at && g.provider === "google");
  const [ga, setGa] = useState(connected[0]?.id ?? "");
  const act = useSave((b: Record<string, unknown>) => fn("google", b), ["privacy_requests", "accounts", "my_accounts"]);
  const draft = () => act.mutate({ action: "letter_draft", request_id: r.id, google_account_id: ga }, {
    onSuccess: (res: unknown) => { toast.success("Saved in your Gmail drafts. Review it and press Send there."); const u = (res as { gmail_url?: string }).gmail_url; if (u) window.open(u, "_blank", "noopener"); onClose(); },
  });
  const status = (s: string, msg: string) => act.mutate({ action: "letter_status", request_id: r.id, status: s }, { onSuccess: () => { toast.success(msg); onClose(); } });
  const followup = () => act.mutate({ action: "letter_followup", request_id: r.id }, { onSuccess: () => { toast.success("Follow-up letter written. It's at the top of your open requests."); onClose(); } });
  const copy = () => navigator.clipboard.writeText(`To: ${r.recipient ?? ""}\nSubject: ${r.subject}\n\n${r.body}`).then(() => toast.success("Copied"));
  const mailto = `mailto:${encodeURIComponent(r.recipient ?? "")}?subject=${encodeURIComponent(r.subject)}&body=${encodeURIComponent(r.body)}`;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader><DialogTitle>{r.accounts?.site_name ?? "Privacy request"}: {RSTATUS[r.status]?.label}</DialogTitle></DialogHeader>
        <div className="space-y-2 text-sm">
          <div><span className="text-muted-foreground">To:</span> {r.recipient ?? <em>no address found; look for a privacy contact on the site</em>}</div>
          <div><span className="text-muted-foreground">Subject:</span> {r.subject}</div>
          <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded border bg-muted/30 p-3 font-sans text-sm">{r.body}</pre>
          <Deadline r={r} />
          {r.sent_at && <div className="text-xs text-muted-foreground">Sent {format(new Date(r.sent_at), "d MMM yyyy")}</div>}
        </div>
        {["draft", "drafted_in_gmail"].includes(r.status) && (
          <div className="space-y-2 rounded-lg border p-3 text-sm">
            <div className="font-medium">How to send it</div>
            {connected.length > 0 ? (
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-56 flex-1">
                  <Label>Put it in the Gmail drafts of</Label>
                  <Select value={ga} onValueChange={setGa}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>{connected.map((g) => <SelectItem key={g.id} value={g.id}>{g.label} ({g.email})</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <Button onClick={draft} disabled={!ga || !r.recipient || act.isPending}><Mail className="mr-1 h-4 w-4" />Save as Gmail draft</Button>
              </div>
            ) : (
              <p className="text-muted-foreground">Connect Gmail on <Link className="underline" to="/email-accounts">Email accounts</Link> to save this as a draft, or copy it into your own email.</p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={copy}><Copy className="mr-1 h-4 w-4" />Copy letter</Button>
              <Button variant="outline" size="sm" asChild><a href={mailto}><ExternalLink className="mr-1 h-4 w-4" />Open in my email app</a></Button>
            </div>
            <p className="text-xs text-muted-foreground">BEraced never sends these for you. Once you've sent it, press "I sent it" so the deadline clock starts.</p>
          </div>
        )}
        <DialogFooter className="flex-wrap gap-2">
          {["draft", "drafted_in_gmail"].includes(r.status) && <Button onClick={() => status("sent", "Marked as sent. BEraced will remind you when the deadline passes.")}>I sent it</Button>}
          {["sent", "overdue"].includes(r.status) && <Button onClick={() => status("answered", "Marked as answered")}>They answered</Button>}
          {["sent", "overdue"].includes(r.status) && <Button variant="outline" onClick={followup}>Write a follow-up</Button>}
          {r.status !== "closed" && <Button variant="ghost" onClick={() => status("closed", "Request closed")}>Close request</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
