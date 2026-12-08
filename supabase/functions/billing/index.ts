// Billing for the signed-in user.
//   checkout { plan_id, interval }      -> { url }  (Stripe Checkout; or switches an existing subscription)
//   addon    { feature_key, on }        -> add or remove a paid add-on on the current subscription
//   portal   {}                         -> { url }  (Stripe Customer Portal: card, invoices, cancel)
//   sync     {}                         -> re-reads the subscription from Stripe (after Checkout returns)
import { HttpError, requireUser, serve, str } from "../_shared/auth.ts";
import { addonPrice, ensureCustomer, fetchSubscription, mirrorSubscription, planPrice } from "../_shared/billing.ts";
import { stripe } from "../_shared/stripe.ts";
import { logEvent } from "../_shared/events.ts";

const origin = () => (Deno.env.get("APP_ORIGIN") ?? "https://deleteme.marketplatformpro.com").split(",")[0].trim();

serve(async (req, body) => {
  const caller = await requireUser(req);
  const { admin, user } = caller;
  const action = String(body.action ?? "");
  const { data: current } = await admin.from("subscriptions").select("*").eq("user_id", user.id).maybeSingle();
  const liveSub = current?.stripe_subscription_id && ["active", "trialing", "past_due"].includes(current.status) ? current.stripe_subscription_id : null;

  if (action === "checkout") {
    const planId = str(body.plan_id, "Plan", 20);
    const interval = body.interval === "year" ? "year" : "month";
    const { data: plan } = await admin.from("plans").select("*").eq("id", planId).eq("active", true).maybeSingle();
    if (!plan) throw new HttpError(404, "That plan isn't available");
    if (planId === "free") {
      if (liveSub) await stripe("POST", `subscriptions/${liveSub}`, { cancel_at_period_end: true });
      if (liveSub) await mirrorSubscription(admin, await fetchSubscription(liveSub));
      await logEvent(admin, user.id, null, "billing", "Chose the Free plan; paid features end at the close of the billing period");
      return { ok: true };
    }
    const price = await planPrice(plan, interval);
    if (liveSub) {
      // switch plan on the same subscription, charging or crediting the difference
      const sub = await fetchSubscription(liveSub);
      const item = sub.items.data.find((i) => i.price.metadata?.plan_id);
      await stripe("POST", `subscriptions/${liveSub}`, {
        cancel_at_period_end: false,
        proration_behavior: "create_prorations",
        items: [item ? { id: item.id, price } : { price }],
      });
      await mirrorSubscription(admin, await fetchSubscription(liveSub));
      await logEvent(admin, user.id, null, "billing", `Changed plan to ${plan.name} (${interval}ly)`);
      return { ok: true };
    }
    const customer = await ensureCustomer(admin, user.id, user.email ?? "");
    const hadTrial = Boolean(current?.trial_end);
    const session = await stripe<{ url: string }>("POST", "checkout/sessions", {
      mode: "subscription",
      customer,
      line_items: [{ price, quantity: 1 }],
      allow_promotion_codes: true,
      client_reference_id: user.id,
      subscription_data: {
        metadata: { user_id: user.id },
        ...(plan.trial_days && !hadTrial ? { trial_period_days: plan.trial_days } : {}),
      },
      success_url: `${origin()}/billing?checkout=done`,
      cancel_url: `${origin()}/billing?checkout=cancelled`,
    });
    return { url: session.url };
  }

  if (action === "addon") {
    const key = str(body.feature_key, "Add-on", 60);
    if (!liveSub) throw new HttpError(400, "Choose a paid plan first; add-ons are added to it");
    const planId = current!.plan_id;
    const { data: pf } = await admin.from("plan_features").select("addon_price_month_cents, features(name)").eq("plan_id", planId).eq("feature_key", key).maybeSingle();
    if (!pf?.addon_price_month_cents) throw new HttpError(400, "That add-on isn't offered on your plan");
    const sub = await fetchSubscription(liveSub);
    const existing = sub.items.data.find((i) => i.price.metadata?.addon === key);
    if (body.on && !existing) {
      // deno-lint-ignore no-explicit-any
      const name = (pf as any).features?.name ?? key;
      const price = await addonPrice(key, name, pf.addon_price_month_cents, (current!.billing_interval as "month" | "year") ?? "month");
      await stripe("POST", "subscription_items", { subscription: liveSub, price, proration_behavior: "create_prorations" });
    } else if (!body.on && existing) {
      await stripe("DELETE", `subscription_items/${existing.id}`);
    }
    await mirrorSubscription(admin, await fetchSubscription(liveSub));
    await logEvent(admin, user.id, null, "billing", `${body.on ? "Added" : "Removed"} add-on ${key}`);
    return { ok: true };
  }

  if (action === "portal") {
    const customer = await ensureCustomer(admin, user.id, user.email ?? "");
    const s = await stripe<{ url: string }>("POST", "billing_portal/sessions", { customer, return_url: `${origin()}/billing` });
    return { url: s.url };
  }

  if (action === "sync") {
    if (current?.stripe_customer_id && !liveSub) {
      const list = await stripe<{ data: { id: string }[] }>("GET", "subscriptions", { customer: current.stripe_customer_id, status: "all", limit: 1 });
      if (list.data[0]) await mirrorSubscription(admin, await fetchSubscription(list.data[0].id));
    } else if (liveSub) {
      await mirrorSubscription(admin, await fetchSubscription(liveSub));
    }
    return { ok: true };
  }

  throw new HttpError(400, "Unknown action");
});
