import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/notes";
import { format, formatDistanceToNow } from "date-fns";
import { ExternalLink, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Confirm, Stat } from "@/components/Confirm";
import { fn } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";

interface Row {
  id: string; email: string; full_name: string | null; country: string | null; region: string | null; is_admin: boolean;
  suspended_at: string | null; created_at: string; plan: string; paid_plan: string; status: string;
  comp: { plan_id: string; until: string | null } | null; renews: string | null; cancelling: boolean;
  last_sign_in_at: string | null; confirmed: boolean; accounts: number; google_accounts: number;
}
interface Detail {
  profile: Record<string, unknown> & { email: string; full_name: string | null; suspended_at: string | null; suspended_reason: string | null; is_admin: boolean; country: string | null; region: string | null; created_at: string };
  subscription: { plan_id: string; status: string; billing_interval: string | null; current_period_end: string | null; cancel_at_period_end: boolean; trial_end: string | null; addons: string[]; comp_plan_id: string | null; comp_until: string | null; comp_note: string | null } | null;
  effective_plan: string; google_accounts: { label: string; email: string | null; gmail_connected_at: string | null; last_import_at: string | null }[];
  accounts: number; requests: number; password_reveals: number; events: { kind: string; message: string; created_at: string }[];
  runs: { job_type: string; status: string; started_at: string }[]; last_sign_in_at: string | null; confirmed: boolean; mfa: boolean; stripe_url: string | null;
}

const STATUS: Record<string, string> = { active: "Active", trialing: "Trial", past_due: "Payment failed", canceled: "Cancelled", unpaid: "Unpaid", incomplete: "Incomplete" };
const ago = (d: string | null) => (d ? formatDistanceToNow(new Date(d), { addSuffix: true }) : "never");

export function AdminUsers() {
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("all");
  const [open, setOpen] = useState<string | null>(null);
  const list = useQuery({ queryKey: ["admin-users"], queryFn: () => fn<{ users: Row[] }>("admin", { action: "list" }) });
  const users = (list.data?.users ?? []).filter((u) =>
    (!q || u.email.toLowerCase().includes(q.toLowerCase()) || (u.full_name ?? "").toLowerCase().includes(q.toLowerCase())) &&
    (filter === "all" || (filter === "paid" ? u.plan !== "free" && !u.comp : filter === "comp" ? !!u.comp : filter === "suspended" ? !!u.suspended_at
      : filter === "unconfirmed" ? !u.confirmed : filter === "problem" ? ["past_due", "unpaid", "incomplete"].includes(u.status) : u.plan === filter)));
  const all = list.data?.users ?? [];

  return (
    <div>
      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <Stat label="People" value={all.length} />
        <Stat label="Paying" value={all.filter((u) => u.plan !== "free" && !u.comp && ["active", "trialing"].includes(u.status)).length} sub={`${all.filter((u) => u.status === "trialing").length} on trial`} />
        <Stat label="Free plan given" value={all.filter((u) => u.comp).length} />
        <Stat label="Payment problems" value={all.filter((u) => ["past_due", "unpaid", "incomplete"].includes(u.status)).length} />
      </div>
      <div className="mb-3 flex flex-wrap gap-2">
        <div className="relative max-w-xs flex-1"><Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" /><Input className="pl-8" placeholder="Search email or name" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <Select value={filter} onValueChange={setFilter}>
          <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Everyone</SelectItem><SelectItem value="free">Free plan</SelectItem><SelectItem value="plus">Plus</SelectItem><SelectItem value="pro">Pro</SelectItem><SelectItem value="max">Max</SelectItem><SelectItem value="max">Max</SelectItem>
            <SelectItem value="paid">Paying</SelectItem><SelectItem value="comp">Free plan given</SelectItem><SelectItem value="problem">Payment problems</SelectItem>
            <SelectItem value="unconfirmed">Email not confirmed</SelectItem><SelectItem value="suspended">Suspended</SelectItem>
          </SelectContent>
        </Select>
        <Button variant="outline" onClick={() => list.refetch()}>Refresh</Button>
      </div>
      {list.isLoading ? <p className="text-muted-foreground">Loading people…</p> : list.error ? <p className="text-red-700">{(list.error as Error).message}</p> : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead><tr className="border-b bg-muted/40 text-left text-xs text-muted-foreground">
              <th className="p-2">Person</th><th className="p-2">Plan</th><th className="p-2">Status</th><th className="p-2">Joined</th><th className="p-2">Last sign-in</th><th className="p-2 text-right">Accounts</th>
            </tr></thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} className="cursor-pointer border-b hover:bg-muted/40" onClick={() => setOpen(u.id)}>
                  <td className="p-2"><div className="font-medium">{u.email}{u.is_admin && <span className="ml-1 rounded bg-blue-100 px-1 text-xs text-blue-900">admin</span>}</div><div className="text-xs text-muted-foreground">{u.full_name ?? "–"}{u.region ? ` · ${u.region}` : u.country ? ` · ${u.country}` : ""}</div></td>
                  <td className="p-2 capitalize">{u.plan}{u.comp && <span className="ml-1 text-xs text-emerald-700">(given)</span>}</td>
                  <td className="p-2">
                    {u.suspended_at ? <span className="text-red-700">Suspended</span> : !u.confirmed ? <span className="text-amber-700">Email not confirmed</span>
                      : <span className={cn(["past_due", "unpaid", "incomplete"].includes(u.status) && "text-red-700")}>{STATUS[u.status] ?? u.status}{u.cancelling ? ", ending" : ""}</span>}
                  </td>
                  <td className="p-2 text-xs">{format(new Date(u.created_at), "d MMM yyyy")}</td>
                  <td className="p-2 text-xs">{ago(u.last_sign_in_at)}</td>
                  <td className="p-2 text-right tabular-nums">{u.accounts}<span className="text-xs text-muted-foreground"> / {u.google_accounts} Google</span></td>
                </tr>
              ))}
              {users.length === 0 && <tr><td colSpan={6} className="p-4 text-center text-muted-foreground">Nobody matches.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {open && <UserSheet id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function UserSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const { profile: me } = useAuth();
  const qc = useQueryClient();
  const d = useQuery({ queryKey: ["admin-user", id], queryFn: () => fn<Detail>("admin", { action: "detail", user_id: id }) });
  const [compPlan, setCompPlan] = useState("plus");
  const [compUntil, setCompUntil] = useState("");
  const [compNote, setCompNote] = useState("");
  const [reason, setReason] = useState("");
  const [confirmEmail, setConfirmEmail] = useState("");
  const [busy, setBusy] = useState(false);

  async function act(body: Record<string, unknown>, msg: string, close = false) {
    setBusy(true);
    try {
      await fn("admin", { ...body, user_id: id });
      toast.success(msg);
      qc.invalidateQueries({ queryKey: ["admin-users"] });
      if (close) onClose(); else d.refetch();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  }

  const x = d.data;
  const s = x?.subscription;
  const self = id === me?.id;
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
        <SheetHeader><SheetTitle>{x?.profile.email ?? "Loading…"}</SheetTitle></SheetHeader>
        {x && (
          <div className="mt-4 space-y-5 text-sm">
            <div className="grid grid-cols-3 gap-2">
              <Stat label="Plan" value={<span className="capitalize">{x.effective_plan}</span>} sub={s?.comp_plan_id ? "given free" : s ? STATUS[s.status] ?? s.status : undefined} />
              <Stat label="Accounts" value={x.accounts} sub={`${x.google_accounts.length} Google`} />
              <Stat label="Requests" value={x.requests} />
            </div>
            <dl className="grid grid-cols-[9rem_1fr] gap-y-1">
              <dt className="text-muted-foreground">Name</dt><dd>{x.profile.full_name ?? "–"}</dd>
              <dt className="text-muted-foreground">Location</dt><dd>{[x.profile.region, x.profile.country].filter(Boolean).join(", ") || "–"}</dd>
              <dt className="text-muted-foreground">Joined</dt><dd>{format(new Date(x.profile.created_at), "d MMM yyyy")}</dd>
              <dt className="text-muted-foreground">Last sign-in</dt><dd>{ago(x.last_sign_in_at)}</dd>
              <dt className="text-muted-foreground">Email confirmed</dt><dd>{x.confirmed ? "Yes" : "No"}</dd>
              <dt className="text-muted-foreground">Two-step sign-in</dt><dd>{x.mfa ? "On" : "Off"}</dd>
              <dt className="text-muted-foreground">Passwords shown</dt><dd>{x.password_reveals} times (by them)</dd>
              {s && <><dt className="text-muted-foreground">Paid plan</dt><dd className="capitalize">{s.plan_id}, {STATUS[s.status] ?? s.status}{s.billing_interval ? `, ${s.billing_interval}ly` : ""}{s.current_period_end ? `, ${s.cancel_at_period_end ? "ends" : "renews"} ${format(new Date(s.current_period_end), "d MMM yyyy")}` : ""}{s.addons?.length ? `, add-ons: ${s.addons.join(", ")}` : ""}</dd></>}
            </dl>
            {x.stripe_url && <a className="inline-flex items-center gap-1 underline" href={x.stripe_url} target="_blank" rel="noreferrer">Open in Stripe <ExternalLink className="h-3 w-3" /></a>}

            <section className="space-y-2 rounded-lg border p-3">
              <div className="font-medium">Free plan (comp)</div>
              {s?.comp_plan_id ? (
                <div className="flex items-center justify-between gap-2">
                  <span>Free <b className="capitalize">{s.comp_plan_id}</b> {s.comp_until ? `until ${format(new Date(s.comp_until), "d MMM yyyy")}` : "with no end date"}{s.comp_note ? ` (${s.comp_note})` : ""}</span>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => act({ action: "set_comp", plan_id: null }, "Free plan ended")}>End it</Button>
                </div>
              ) : (
                <>
                  <p className="text-xs text-muted-foreground">Overrides any paid plan while it lasts. Stripe isn't charged or changed.</p>
                  <div className="flex flex-wrap items-end gap-2">
                    <div><Label className="text-xs">Plan</Label><Select value={compPlan} onValueChange={setCompPlan}><SelectTrigger className="w-28"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="plus">Plus</SelectItem><SelectItem value="pro">Pro</SelectItem><SelectItem value="max">Max</SelectItem></SelectContent></Select></div>
                    <div><Label className="text-xs">Until (blank = no end)</Label><Input type="date" value={compUntil} onChange={(e) => setCompUntil(e.target.value)} /></div>
                    <div className="flex-1"><Label className="text-xs">Note</Label><Input value={compNote} onChange={(e) => setCompNote(e.target.value)} placeholder="e.g. beta tester" /></div>
                    <Button size="sm" disabled={busy} onClick={() => act({ action: "set_comp", plan_id: compPlan, until: compUntil ? `${compUntil}T23:59:59` : null, note: compNote }, "Free plan given")}>Give</Button>
                  </div>
                </>
              )}
            </section>

            <section className="space-y-2 rounded-lg border p-3">
              <div className="font-medium">Access</div>
              {x.mfa && <Confirm trigger={<Button size="sm" variant="outline" disabled={busy}>Reset two-step sign-in</Button>} destructive
                title="Reset two-step sign-in?" body="Use this only when the person has lost their phone and you're sure it's really them. Their authenticator entry is removed; they sign in with their password and set two-step up again before passwords can be shown."
                confirm="Reset" onConfirm={() => act({ action: "reset_two_step" }, "Two-step sign-in reset")} />}
              {!x.confirmed && <Button size="sm" variant="outline" disabled={busy} onClick={() => act({ action: "resend_confirmation" }, "Confirmation email sent")}>Resend confirmation email</Button>}
              <div className="flex items-center justify-between gap-2">
                <span>{x.profile.is_admin ? "Admin" : "Not an admin"}</span>
                {!self && <Confirm trigger={<Button size="sm" variant="outline" disabled={busy}>{x.profile.is_admin ? "Remove admin" : "Make admin"}</Button>}
                  title={x.profile.is_admin ? "Remove admin rights?" : "Make this person an admin?"} body={x.profile.is_admin ? "They lose access to Admin straight away." : "Admins can change plans and prices, recipes and every person's account. They can't see saved passwords."}
                  onConfirm={() => act({ action: "set_admin", on: !x.profile.is_admin }, "Saved")} />}
              </div>
              {!self && (x.profile.suspended_at ? (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-red-700">Suspended {ago(x.profile.suspended_at)}{x.profile.suspended_reason ? `: ${x.profile.suspended_reason}` : ""}</span>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => act({ action: "suspend", on: false }, "Account restored")}>Restore</Button>
                </div>
              ) : (
                <div className="flex items-end gap-2">
                  <div className="flex-1"><Label className="text-xs">Reason (optional)</Label><Input value={reason} onChange={(e) => setReason(e.target.value)} /></div>
                  <Confirm trigger={<Button size="sm" variant="outline" disabled={busy}>Suspend</Button>} title="Suspend this account?"
                    body="They're signed out and can't sign in, and their schedules stop. Nothing is deleted, and their paid plan keeps billing until you cancel it in Stripe."
                    confirm="Suspend" destructive onConfirm={() => act({ action: "suspend", on: true, reason }, "Account suspended")} />
                </div>
              ))}
            </section>

            {x.google_accounts.length > 0 && (
              <section><div className="mb-1 font-medium">Email accounts</div>
                <ul className="space-y-0.5 text-xs">{x.google_accounts.map((g, i) => <li key={i}>{g.label} ({g.email ?? "no address"}) · Gmail {g.gmail_connected_at ? "connected" : "not connected"} · last import {ago(g.last_import_at)}</li>)}</ul>
              </section>
            )}
            <section><div className="mb-1 font-medium">Recent activity</div>
              <ul className="space-y-0.5 text-xs">{x.events.map((e, i) => <li key={i}><span className="text-muted-foreground">{format(new Date(e.created_at), "d MMM, h:mm a")}</span> {e.message}</li>)}{x.events.length === 0 && <li className="text-muted-foreground">Nothing yet.</li>}</ul>
            </section>

            {!self && (
              <section className="space-y-2 rounded-lg border border-red-200 p-3">
                <div className="font-medium text-red-800">Delete this person's account</div>
                <p className="text-xs text-muted-foreground">Cancels their subscription now and deletes their login and everything they saved. This can't be undone.</p>
                <div className="flex items-end gap-2">
                  <div className="flex-1"><Label className="text-xs">Type their email to confirm</Label><Input value={confirmEmail} onChange={(e) => setConfirmEmail(e.target.value)} /></div>
                  <Confirm trigger={<Button size="sm" variant="destructive" disabled={busy || confirmEmail.trim().toLowerCase() !== x.profile.email.toLowerCase()}>Delete</Button>}
                    title={`Delete ${x.profile.email}?`} body="Everything they saved is erased now." confirm="Delete" destructive
                    onConfirm={() => act({ action: "delete_user", confirm_email: confirmEmail }, "Account deleted", true)} />
                </div>
              </section>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
