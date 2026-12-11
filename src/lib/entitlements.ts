import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { run } from "@/hooks/useDb";

export interface Entitlement {
  feature_key: string;
  name: string;
  description: string;
  category: string;
  optional: boolean;
  plan_id: string;
  in_plan: boolean;
  limit_value: number | null;
  addon_price_month_cents: number | null;
  addon_owned: boolean;
  switched_on: boolean;
  active: boolean;
}

export function useEntitlements() {
  const q = useQuery({
    queryKey: ["entitlements"],
    queryFn: () => run<Entitlement[]>(supabase.from("my_entitlements").select("*")),
  });
  const map = new Map((q.data ?? []).map((e) => [e.feature_key, e]));
  return {
    ...q,
    plan: q.data?.[0]?.plan_id ?? "free",
    has: (k: string) => Boolean(map.get(k)?.active),
    limit: (k: string) => map.get(k)?.limit_value ?? null,
    get: (k: string) => map.get(k),
  };
}

export function useUsage() {
  return useQuery({
    queryKey: ["usage"],
    queryFn: () => run<{ automation_runs: number; inventory_items: number; google_accounts: number }>(supabase.from("my_usage").select("*").single()),
  });
}

export const money = (cents: number) => (cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`);
