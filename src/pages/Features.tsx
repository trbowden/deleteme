import { Link } from "react-router-dom";
import { Lock } from "lucide-react";
import { PageHeader } from "@/components/AppLayout";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { supabase, useRows, useSave } from "@/hooks/useDb";
import { useAuth } from "@/lib/auth";
import { money, useEntitlements, type Entitlement } from "@/lib/entitlements";

const CATEGORY: Record<string, string> = { core: "Basics", monitoring: "Monitoring", automation: "Automation", extras: "Extras" };

export default function Features() {
  const { profile } = useAuth();
  const ent = useEntitlements();
  const save = useSave(
    async ({ key, on }: { key: string; on: boolean }) => {
      const { error } = await supabase.from("user_feature_prefs").upsert({ user_id: profile!.id, feature_key: key, enabled: on });
      if (error) throw error;
    },
    ["entitlements"],
  );
  // features not built yet are kept off this page (features.listed)
  const hidden = useRows<{ key: string }[]>(["features", "unlisted"], () => supabase.from("features").select("key").eq("listed", false));
  const skip = new Set((hidden.data ?? []).map((f) => f.key));
  const groups = new Map<string, Entitlement[]>();
  for (const e of (ent.data ?? []).filter((x) => !skip.has(x.feature_key))) groups.set(e.category, [...(groups.get(e.category) ?? []), e]);

  return (
    <div>
      <PageHeader title="Features" subtitle="Switch off anything you don't want BEraced to do. Features your plan doesn't include show what they need." />
      {[...groups.entries()].map(([cat, list]) => (
        <section key={cat} className="mb-6">
          <h2 className="mb-2 font-semibold">{CATEGORY[cat] ?? cat}</h2>
          <div className="divide-y rounded-lg border">
            {list.map((e) => {
              const available = e.in_plan || e.addon_owned;
              return (
                <div key={e.feature_key} className="flex items-center gap-3 p-3">
                  <div className="flex-1">
                    <div className="font-medium">{e.name}</div>
                    <div className="text-xs text-muted-foreground">{e.description}</div>
                  </div>
                  {available ? (
                    e.optional ? (
                      <Switch checked={e.switched_on} disabled={save.isPending} onCheckedChange={(on) => save.mutate({ key: e.feature_key, on })} aria-label={`${e.name} on or off`} />
                    ) : <span className="text-xs text-muted-foreground">Always on</span>
                  ) : (
                    <Button size="sm" variant="outline" asChild>
                      <Link to="/billing"><Lock className="mr-1 h-3.5 w-3.5" />{e.addon_price_month_cents ? `Add-on, ${money(e.addon_price_month_cents)}/mo` : "Upgrade"}</Link>
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
