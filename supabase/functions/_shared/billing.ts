// Stripe Billing for BEraced plans and add-ons.
// Products and prices are created on first use from the plans table, found again by lookup key:
//   plan:  deleteme_<plan>_<month|year>_<cents>     (price metadata plan_id)
//   addon: deleteme_addon_<feature>_<cents>         (price metadata addon)
// Changing a price in Super Admin makes a new lookup key, so existing subscribers keep theirs.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { stripe } from "./stripe.ts";

type Price = { id: string; lookup_key: string | null; metadata: Record<string, string> };
type Sub = {
  id: string;
  customer: string;
  status: string;
  current_period_end: number;
  cancel_at_period_end: boolean;
  trial_end: number | null;
  metadata: Record<string, string>;
  items: { data: { id: string; price: Price & { recurring?: { interval: string } } }[] };
};

async function product(id: string, name: string): Promise<string> {
  try {
    const p = await stripe<{ id: string; name: string }>("GET", `products/${id}`);
    if (p.name !== name) await stripe("POST", `products/${id}`, { name }); // keeps the name current after a rename
    return p.id;
  } catch {
    const p = await stripe<{ id: string }>("POST", "products", { id, name }, `product-${id}`);
    return p.id;
  }
}

export async function priceFor(lookup: string, make: () => Promise<Record<string, unknown>>): Promise<string> {
  const found = await stripe<{ data: Price[] }>("GET", "prices", { "lookup_keys[]": lookup, active: true, limit: 1 });
  if (found.data[0]) return found.data[0].id;
  const p = await stripe<{ id: string }>("POST", "prices", { ...(await make()), lookup_key: lookup }, `price-${lookup}`);
  return p.id;
}

export async function planPrice(plan: { id: string; name: string; price_month_cents: number; price_year_cents: number }, interval: "month" | "year") {
  const cents = interval === "month" ? plan.price_month_cents : plan.price_year_cents;
  if (!cents) throw new Error("This plan has no price for that billing period");
  const lookup = `deleteme_${plan.id}_${interval}_${cents}`;
  return priceFor(lookup, async () => ({
    product: await product(`deleteme_${plan.id}`, `BEraced ${plan.name}`),
    currency: "usd",
    unit_amount: cents,
    recurring: { interval },
    metadata: { plan_id: plan.id },
  }));
}

export async function addonPrice(featureKey: string, featureName: string, cents: number, interval: "month" | "year") {
  const yearly = interval === "year" ? cents * 10 : cents; // two months free on yearly, like the plans
  const lookup = `deleteme_addon_${featureKey}_${interval}_${yearly}`;
  return priceFor(lookup, async () => ({
    product: await product(`deleteme_addon_${featureKey}`, `BEraced add-on: ${featureName}`),
    currency: "usd",
    unit_amount: yearly,
    recurring: { interval },
    metadata: { addon: featureKey },
  }));
}

export async function ensureCustomer(admin: SupabaseClient, userId: string, email: string): Promise<string> {
  const { data } = await admin.from("subscriptions").select("stripe_customer_id").eq("user_id", userId).maybeSingle();
  if (data?.stripe_customer_id) return data.stripe_customer_id;
  const c = await stripe<{ id: string }>("POST", "customers", { email, metadata: { user_id: userId } }, `customer-${userId}`);
  await admin.from("subscriptions").upsert({ user_id: userId, stripe_customer_id: c.id }, { onConflict: "user_id" });
  return c.id;
}

/** Copies a Stripe subscription into public.subscriptions (the only writer of plan state). */
export async function mirrorSubscription(admin: SupabaseClient, sub: Sub): Promise<void> {
  let userId = sub.metadata?.user_id;
  if (!userId) {
    const { data } = await admin.from("subscriptions").select("user_id").eq("stripe_customer_id", sub.customer).maybeSingle();
    userId = data?.user_id;
  }
  if (!userId) {
    console.error("mirrorSubscription: no user for", sub.id);
    return;
  }
  const planItem = sub.items.data.find((i) => i.price.metadata?.plan_id);
  const addons = sub.items.data.map((i) => i.price.metadata?.addon).filter(Boolean) as string[];
  const ended = ["canceled", "incomplete_expired"].includes(sub.status);
  const row = ended
    ? { user_id: userId, plan_id: "free", status: "active", stripe_subscription_id: null, billing_interval: null, current_period_end: null, cancel_at_period_end: false, trial_end: null, addons: [] }
    : {
      user_id: userId,
      plan_id: planItem?.price.metadata.plan_id ?? "free",
      status: sub.status,
      stripe_customer_id: sub.customer,
      stripe_subscription_id: sub.id,
      billing_interval: planItem?.price.recurring?.interval ?? null,
      current_period_end: sub.current_period_end ? new Date(sub.current_period_end * 1000).toISOString() : null,
      cancel_at_period_end: sub.cancel_at_period_end,
      trial_end: sub.trial_end ? new Date(sub.trial_end * 1000).toISOString() : null,
      addons,
    };
  const { error } = await admin.from("subscriptions").upsert({ ...row, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
  if (error) throw error;
}

export async function fetchSubscription(id: string): Promise<Sub> {
  return stripe<Sub>("GET", `subscriptions/${id}`);
}

export type { Sub };
