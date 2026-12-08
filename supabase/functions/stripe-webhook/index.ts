// Stripe webhook (public; every event is checked against STRIPE_WEBHOOK_SECRET).
// Events to send: checkout.session.completed, customer.subscription.created,
// customer.subscription.updated, customer.subscription.deleted, invoice.payment_failed.
import { adminClient } from "../_shared/auth.ts";
import { fetchSubscription, mirrorSubscription, type Sub } from "../_shared/billing.ts";
import { verifyStripeSignature } from "../_shared/stripe.ts";
import { notify } from "../_shared/notify.ts";

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const secret = Deno.env.get("STRIPE_WEBHOOK_SECRET");
  const payload = await req.text();
  if (!secret || !(await verifyStripeSignature(payload, req.headers.get("Stripe-Signature"), secret))) {
    return new Response("Bad signature", { status: 400 });
  }
  const event = JSON.parse(payload) as { type: string; data: { object: Record<string, unknown> } };
  const admin = adminClient();
  try {
    const obj = event.data.object;
    switch (event.type) {
      case "checkout.session.completed":
        if (obj.subscription) await mirrorSubscription(admin, await fetchSubscription(String(obj.subscription)));
        break;
      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted":
        // re-read so out-of-order events can't leave stale state
        await mirrorSubscription(admin, event.type.endsWith("deleted") ? (obj as unknown as Sub) : await fetchSubscription(String(obj.id)));
        break;
      case "invoice.payment_failed": {
        const { data } = await admin.from("subscriptions").select("user_id").eq("stripe_customer_id", String(obj.customer)).maybeSingle();
        if (data) {
          await notify(admin, data.user_id, {
            kind: "billing",
            title: "Your DeleteMe payment didn't go through",
            body: "Please update your card so your plan's features keep working. Scheduled checks continue on the Free plan until it's fixed.",
            link: "/billing",
          });
        }
        break;
      }
    }
  } catch (e) {
    console.error(event.type, e);
    return new Response("Error", { status: 500 }); // Stripe retries
  }
  return new Response(JSON.stringify({ received: true }), { headers: { "Content-Type": "application/json" } });
});
