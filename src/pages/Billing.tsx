import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/notes";
import { format } from "date-fns";
import { PageHeader } from "@/components/AppLayout";
import { PricingTable, type Plan } from "@/components/Pricing";
import { Confirm, Stat } from "@/components/Confirm";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { supabase, useRows } from "@/hooks/useDb";
import { fn } from "@/integrations/supabase/client";
import { money, useEntitlements, useUsage } from "@/lib/entitlements";

interface Sub {
  plan_id: string; status: string; billing_interval: string | null; current_period_end: string | null;
  cancel_at_period_end: boolean; trial_end: string | null; addons: string[]; stripe_customer_id: string | null;
}

const SUB_STATUS: Record<string, string> = {
  active: "Active", trialing: "Free trial", past_due: "Payment failed: update your card", canceled: "Cancelled",
  unpaid: "Unpaid", incomplete: "Waiting for payment", incomplete_expired: "Payment not completed",
};

export default function Billing() {
  const [params, setParams] = useSearchParams();
  const qc = useQueryClient();
  const ent = useEntitlements();
  const usage = useUsage();
  const [interval, setInterval] = useState<"month" | "year">("month");
  const [busy, setBusy] = useState<string | null>(null);
  const sub = useRows<Sub>(["subscription"], () => supabase.from("subscriptions").select("*").maybeSingle());
  const s = sub.data;

  const refreshAll = () => ["subscription", "entitlements", "usage"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));

  useEffect(() => {
    const c = params.get("checkout");
    if (c === "done") {
      fn("billing", { action: "sync" }).then(() => { refreshAll(); toast.success("Thanks! Your plan is active."); }).catch((e) => toast.error(e.message));
      setParams({}, { replace: true });
    } else if (c === "cancelled") {
      toast("Checkout cancelled. Nothing was charged.");
      setParams({}, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function choose(p: Plan) {
    setBusy(p.id);
    try {
      const r = await fn<{ url?: string }>("billing", { action: "checkout", plan_id: p.id, interval });
      if (r.url) { window.location.href = r.url; return; }
      refreshAll();
      toast.success(p.id === "free" ? "You'll move to Free at the end of this billing period." : `Switched to ${p.name}.`);
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  }

  // ?plan=plus after sign-up: start checkout for that plan once
  useEffect(() => {
    const want = params.get("plan");
    if (!want || !s || want === s.plan_id || want === "free") return;
    setParams({}, { replace: true });
    supabase.from("plans").select("*").eq("id", want).maybeSingle().then(({ data }) => { if (data) choose(data as Plan); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s]);

  async function portal() {
    setBusy("portal");
    try { const r = await fn<{ url: string }>("billing", { action: "portal" }); window.location.href = r.url; }
    catch (e) { toast.error((e as Error).message); setBusy(null); }
  }

  async function addon(key: string, on: boolean) {
    setBusy(key);
    try { await fn("billing", { action: "addon", feature_key: key, on }); refreshAll(); toast.success(on ? "Add-on added. The price is prorated." : "Add-on removed."); }
    catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  }

  const paid = s && s.plan_id !== "free" && ["active", "trialing", "past_due"].includes(s.status);
  const addons = (ent.data ?? []).filter((e) => e.addon_price_month_cents && !e.in_plan);
  const lim = (k: string) => { const v = ent.limit(k); return v == null ? "no limit" : v.toLocaleString(); };

  return (
    <div className="space-y-8">
      <PageHeader title="Plan and billing" subtitle="Payments are handled by Stripe. BEraced never sees your card number." />

      {s && (
        <section className="rounded-lg border p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="text-sm text-muted-foreground">Your plan</div>
              <div className="text-2xl font-semibold capitalize">{s.plan_id}</div>
              <div className="text-sm">
                {SUB_STATUS[s.status] ?? s.status}
                {s.billing_interval && `, billed ${s.billing_interval}ly`}
                {s.status === "trialing" && s.trial_end && `. Trial ends ${format(new Date(s.trial_end), "d MMM yyyy")}; you're charged then unless you cancel.`}
                {s.cancel_at_period_end && s.current_period_end && `. Ends ${format(new Date(s.current_period_end), "d MMM yyyy")}, then you move to Free.`}
                {!s.cancel_at_period_end && s.status === "active" && s.current_period_end && paid && `. Renews ${format(new Date(s.current_period_end), "d MMM yyyy")}.`}
              </div>
            </div>
            {s.stripe_customer_id && <Button variant="outline" onClick={portal} disabled={busy === "portal"}>Invoices, card and cancelling</Button>}
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <Stat label="Email accounts" value={usage.data?.google_accounts ?? "–"} sub={`of ${lim("google_accounts")}`} />
            <Stat label="Accounts tracked" value={usage.data?.inventory_items?.toLocaleString() ?? "–"} sub={`of ${lim("inventory_items")}`} />
            <Stat label="Automated runs this month" value={usage.data?.automation_runs ?? "–"} sub={`of ${lim("automation_runs")}`} />
          </div>
          {s.status === "past_due" && (
            <div className="mt-3 rounded border border-red-200 bg-red-50 p-3 text-sm">Your last payment didn't go through. Update your card under "Invoices, card and cancelling" to keep your plan.</div>
          )}
        </section>
      )}

      {addons.length > 0 && (
        <section>
          <h2 className="mb-2 font-semibold">Add-ons</h2>
          <div className="divide-y rounded-lg border">
            {addons.map((a) => (
              <div key={a.feature_key} className="flex items-center gap-3 p-3">
                <div className="flex-1"><div className="font-medium">{a.name} <span className="text-sm font-normal text-muted-foreground">{money(a.addon_price_month_cents!)}/month</span></div><div className="text-xs text-muted-foreground">{a.description}</div></div>
                {paid ? (
                  a.addon_owned ? (
                    <Confirm trigger={<Switch checked aria-label={`Remove ${a.name}`} disabled={busy === a.feature_key} />} title={`Remove ${a.name}?`}
                      body="It stops straight away and the unused part is credited to your next invoice." confirm="Remove" onConfirm={() => addon(a.feature_key, false)} />
                  ) : (
                    <Confirm trigger={<Switch checked={false} aria-label={`Add ${a.name}`} disabled={busy === a.feature_key} />} title={`Add ${a.name}?`}
                      body={`${money(a.addon_price_month_cents!)} a month is added to your subscription, prorated for the rest of this period.`} confirm="Add it" onConfirm={() => addon(a.feature_key, true)} />
                  )
                ) : <span className="text-xs text-muted-foreground">Needs a paid plan</span>}
              </div>
            ))}
          </div>
        </section>
      )}

      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Plans</h2>
          <div className="flex items-center gap-2 text-sm">
            <span className={interval === "month" ? "font-medium" : "text-muted-foreground"}>Monthly</span>
            <Switch checked={interval === "year"} onCheckedChange={(v) => setInterval(v ? "year" : "month")} aria-label="Pay yearly" />
            <span className={interval === "year" ? "font-medium" : "text-muted-foreground"}>Yearly (2 months free)</span>
          </div>
        </div>
        <PricingTable
          interval={interval}
          action={(p) => {
            const current = s?.plan_id === p.id && (p.id === "free" || s?.billing_interval === interval || !s?.billing_interval);
            if (current) return <Button size="sm" variant="outline" disabled>Your plan</Button>;
            if (p.id === "free") {
              return (
                <Confirm trigger={<Button size="sm" variant="outline" disabled={!!busy}>Move to Free</Button>} title="Move to the Free plan?"
                  body="You keep your paid features until the end of this billing period. After that, schedules and automation above the Free limits stop, and nothing you saved is deleted."
                  confirm="Move to Free" onConfirm={() => choose(p)} />
              );
            }
            const label = paid ? `Switch to ${p.name}` : p.trial_days && !s?.trial_end ? `Start ${p.trial_days}-day trial` : `Choose ${p.name}`;
            return paid ? (
              <Confirm trigger={<Button size="sm" disabled={!!busy}>{label}</Button>} title={`Switch to ${p.name}?`}
                body="The change is immediate. Stripe charges or credits the difference for the rest of this period on your next invoice." confirm="Switch" onConfirm={() => choose(p)} />
            ) : <Button size="sm" onClick={() => choose(p)} disabled={!!busy}>{busy === p.id ? "Opening Stripe…" : label}</Button>;
          }}
        />
      </section>
    </div>
  );
}
