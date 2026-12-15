import { Check, Minus } from "lucide-react";
import { supabase, useRows } from "@/hooks/useDb";
import { money } from "@/lib/entitlements";
import { cn } from "@/lib/utils";
import type { ReactNode } from "react";

export interface Plan { id: string; name: string; description: string; price_month_cents: number; price_year_cents: number; trial_days: number; sort: number }
interface PF { plan_id: string; feature_key: string; enabled: boolean; limit_value: number | null; addon_price_month_cents: number | null }
interface Feature { key: string; name: string; description: string; sort: number; only_beraced: boolean; listed: boolean }

function cell(f: Feature, pf?: PF): ReactNode {
  if (!pf) return <Minus className="mx-auto h-4 w-4 text-muted-foreground" aria-label="Not included" />;
  if (!pf.enabled && pf.addon_price_month_cents) return <span className="text-xs">Add-on, {money(pf.addon_price_month_cents)}/mo</span>;
  if (!pf.enabled) return <Minus className="mx-auto h-4 w-4 text-muted-foreground" aria-label="Not included" />;
  if (pf.limit_value != null) {
    if (f.key === "password_checks") return pf.limit_value === 1 ? "Daily" : pf.limit_value === 7 ? "Weekly" : pf.limit_value === 30 ? "Monthly" : `Every ${pf.limit_value} days`;
    if (f.key === "automation_runs") return `${pf.limit_value} a month`;
    return pf.limit_value.toLocaleString();
  }
  return <Check className="mx-auto h-4 w-4 text-emerald-700" aria-label="Included" />;
}

export function PricingTable({ interval, action }: { interval: "month" | "year"; action: (p: Plan) => ReactNode }) {
  const plans = useRows<Plan[]>(["plans"], () => supabase.from("plans").select("*").eq("active", true).order("sort"));
  const pfs = useRows<PF[]>(["plan_features"], () => supabase.from("plan_features").select("*"));
  const feats = useRows<Feature[]>(["features", "pricing"], () => supabase.from("features").select("key,name,description,sort,only_beraced,listed").eq("listed", true).order("sort"));
  if (!plans.data || !pfs.data || !feats.data) return <p className="text-muted-foreground">Loading plans…</p>;
  const find = (p: string, f: string) => pfs.data!.find((x) => x.plan_id === p && x.feature_key === f);
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            <th className="w-1/3" />
            {plans.data.map((p) => (
              <th key={p.id} className={cn("border-b p-3 text-center align-bottom", p.id === "plus" && "bg-accent/40")}>
                <div className="text-base font-semibold">{p.name}</div>
                <div className="mt-1 text-2xl font-semibold">
                  {p.price_month_cents === 0 ? "$0" : interval === "month" ? `${money(p.price_month_cents)}` : `${money(p.price_year_cents)}`}
                  <span className="text-sm font-normal text-muted-foreground">{p.price_month_cents === 0 ? "" : interval === "month" ? "/month" : "/year"}</span>
                </div>
                <div className="mt-1 text-xs font-normal text-muted-foreground">{p.description}</div>
                {p.trial_days > 0 && <div className="mt-1 text-xs font-normal text-emerald-700">{p.trial_days}-day free trial</div>}
                <div className="mt-3">{action(p)}</div>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {[
            { title: "Only BEraced", note: "Works from your own logins and email: finds the accounts you forgot, closes them and changes passwords.", rows: feats.data.filter((f) => f.only_beraced) },
            { title: "Also in other privacy services", note: "", rows: feats.data.filter((f) => !f.only_beraced) },
          ].map((g) => [
            <tr key={g.title}>
              <td colSpan={plans.data!.length + 1} className="pt-5 pb-1">
                <div className="font-semibold text-primary">{g.title}</div>
                {g.note && <div className="text-xs text-muted-foreground">{g.note}</div>}
              </td>
            </tr>,
            ...g.rows.map((f) => (
              <tr key={f.key} className="border-b">
                <td className="p-2"><div className="font-medium">{f.name}</div><div className="text-xs text-muted-foreground">{f.description}</div></td>
                {plans.data!.map((p) => <td key={p.id} className={cn("p-2 text-center", p.id === "plus" && "bg-accent/40")}>{cell(f, find(p.id, f.key))}</td>)}
              </tr>
            )),
          ])}
        </tbody>
      </table>
    </div>
  );
}
