// Admin: people and subscriptions. Admins only, with two-step sign-in (requireUser admin).
//   list    { q?, page? }                        -> { users, total }
//   detail  { user_id }                          -> profile, subscription, counts, recent activity
//   set_comp      { user_id, plan_id|null, until?, note? }   complimentary plan (overrides Stripe while it lasts)
//   set_admin     { user_id, on }
//   suspend       { user_id, on, reason? }       blocks sign-in (auth ban) and pauses their schedules
//   resend_confirmation { user_id }
//   reset_two_step { user_id }                    removes their authenticator entries (lost phone)
//   delete_user   { user_id, confirm_email }     cancels Stripe, deletes the login and all their data
// Never returns or touches saved passwords.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { HttpError, requireUser, serve, str, uuid } from "../_shared/auth.ts";
import { stripe } from "../_shared/stripe.ts";
import { logEvent } from "../_shared/events.ts";

type AuthInfo = { last_sign_in_at: string | null; email_confirmed_at: string | null; banned_until: string | null };

async function authUsers(admin: SupabaseClient): Promise<Map<string, AuthInfo>> {
  const map = new Map<string, AuthInfo>();
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    for (const u of data.users) {
      map.set(u.id, {
        last_sign_in_at: u.last_sign_in_at ?? null,
        email_confirmed_at: u.email_confirmed_at ?? null,
        // deno-lint-ignore no-explicit-any
        banned_until: (u as any).banned_until ?? null,
      });
    }
    if (data.users.length < 1000) break;
  }
  return map;
}

async function counts(admin: SupabaseClient, table: string): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  // small tables per user; read user_id only, paging past PostgREST's 1000-row limit
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin.from(table).select("user_id").range(from, from + 999);
    if (error) throw error;
    for (const r of data ?? []) map.set(r.user_id, (map.get(r.user_id) ?? 0) + 1);
    if (!data || data.length < 1000) break;
  }
  return map;
}

serve(async (req, body) => {
  const caller = await requireUser(req, { admin: true });
  const { admin, user } = caller;
  const action = String(body.action ?? "");

  if (action === "list") {
    const q = typeof body.q === "string" ? body.q.trim().toLowerCase() : "";
    const { data: profiles, error } = await admin.from("profiles")
      .select("id, email, full_name, country, region, is_admin, suspended_at, created_at, subscriptions(plan_id, status, comp_plan_id, comp_until, current_period_end, cancel_at_period_end, stripe_customer_id)")
      .order("created_at", { ascending: false }).limit(5000);
    if (error) throw error;
    const [auth, accounts, googles] = await Promise.all([authUsers(admin), counts(admin, "accounts"), counts(admin, "google_accounts")]);
    const users = (profiles ?? [])
      .filter((p) => !q || p.email.toLowerCase().includes(q) || (p.full_name ?? "").toLowerCase().includes(q))
      .map((p) => {
        // deno-lint-ignore no-explicit-any
        const s = (Array.isArray(p.subscriptions) ? p.subscriptions[0] : p.subscriptions) as any;
        const compActive = s?.comp_plan_id && (!s.comp_until || new Date(s.comp_until) > new Date());
        const plan = compActive ? s.comp_plan_id : ["active", "trialing"].includes(s?.status) ? s.plan_id : "free";
        return {
          id: p.id, email: p.email, full_name: p.full_name, country: p.country, region: p.region, is_admin: p.is_admin,
          suspended_at: p.suspended_at, created_at: p.created_at,
          plan, paid_plan: s?.plan_id ?? "free", status: s?.status ?? "active", comp: compActive ? { plan_id: s.comp_plan_id, until: s.comp_until } : null,
          renews: s?.current_period_end ?? null, cancelling: Boolean(s?.cancel_at_period_end),
          last_sign_in_at: auth.get(p.id)?.last_sign_in_at ?? null, confirmed: Boolean(auth.get(p.id)?.email_confirmed_at),
          accounts: accounts.get(p.id) ?? 0, google_accounts: googles.get(p.id) ?? 0,
        };
      });
    return { users, total: users.length };
  }

  const id = uuid(body.user_id, "User");
  const { data: target } = await admin.from("profiles").select("id, email, is_admin").eq("id", id).maybeSingle();
  if (!target) throw new HttpError(404, "User not found");

  if (action === "detail") {
    const [{ data: profile }, { data: sub }, { data: events }, { data: runs }, { data: gas }, auth] = await Promise.all([
      admin.from("profiles").select("*").eq("id", id).single(),
      admin.from("subscriptions").select("*").eq("user_id", id).maybeSingle(),
      admin.from("account_events").select("kind, message, created_at").eq("user_id", id).neq("kind", "vault_read").order("created_at", { ascending: false }).limit(30),
      admin.from("runs").select("job_type, status, started_at").eq("user_id", id).order("started_at", { ascending: false }).limit(10),
      admin.from("google_accounts").select("label, email, gmail_connected_at, last_import_at").eq("user_id", id),
      admin.auth.admin.getUserById(id),
    ]);
    const { count: accounts } = await admin.from("accounts").select("id", { count: "exact", head: true }).eq("user_id", id);
    const { count: requests } = await admin.from("privacy_requests").select("id", { count: "exact", head: true }).eq("user_id", id);
    const { count: reveals } = await admin.from("account_events").select("id", { count: "exact", head: true }).eq("user_id", id).eq("kind", "vault_read");
    const { data: plan } = await admin.rpc("effective_plan", { p_user: id });
    return {
      profile, subscription: sub, effective_plan: plan, google_accounts: gas ?? [], accounts: accounts ?? 0, requests: requests ?? 0,
      password_reveals: reveals ?? 0, events: events ?? [], runs: runs ?? [],
      last_sign_in_at: auth.data.user?.last_sign_in_at ?? null, confirmed: Boolean(auth.data.user?.email_confirmed_at),
      mfa: (auth.data.user?.factors ?? []).some((f) => f.status === "verified"),
      stripe_url: sub?.stripe_customer_id ? `https://dashboard.stripe.com/customers/${sub.stripe_customer_id}` : null,
    };
  }

  if (action === "set_comp") {
    const planId = body.plan_id === null ? null : str(body.plan_id, "Plan", 20);
    if (planId) {
      const { data: plan } = await admin.from("plans").select("id").eq("id", planId).maybeSingle();
      if (!plan) throw new HttpError(400, "Unknown plan");
    }
    const until = planId && typeof body.until === "string" && body.until ? new Date(body.until) : null;
    if (until && isNaN(+until)) throw new HttpError(400, "End date isn't valid");
    const note = typeof body.note === "string" ? body.note.slice(0, 300) : null;
    await admin.from("subscriptions").upsert({ user_id: id, comp_plan_id: planId, comp_until: until?.toISOString() ?? null, comp_note: planId ? note : null }, { onConflict: "user_id" });
    await logEvent(admin, id, null, "admin", planId ? `Admin gave a free ${planId} plan${until ? ` until ${until.toDateString()}` : ""}` : "Admin ended the free plan");
    return { ok: true };
  }

  if (action === "set_admin") {
    const on = body.on === true;
    if (!on && id === user.id) throw new HttpError(400, "You can't remove your own admin rights");
    await admin.from("profiles").update({ is_admin: on }).eq("id", id);
    await logEvent(admin, id, null, "admin", on ? "Made an admin" : "Admin rights removed");
    return { ok: true };
  }

  if (action === "suspend") {
    const on = body.on === true;
    if (on && id === user.id) throw new HttpError(400, "You can't suspend yourself");
    const reason = typeof body.reason === "string" ? body.reason.slice(0, 300) : null;
    const { error } = await admin.auth.admin.updateUserById(id, { ban_duration: on ? "876000h" : "none" });
    if (error) throw error;
    await admin.from("profiles").update(on ? { suspended_at: new Date().toISOString(), suspended_reason: reason } : { suspended_at: null, suspended_reason: null }).eq("id", id);
    await logEvent(admin, id, null, "admin", on ? `Account suspended${reason ? `: ${reason}` : ""}` : "Account restored");
    return { ok: true };
  }

  if (action === "reset_two_step") {
    // For someone who lost their phone: removes their authenticator entries so they can set it up again.
    // Their saved passwords stay encrypted and can't be shown until they turn two-step on again.
    if (id === user.id) throw new HttpError(400, "Ask another admin to reset your own two-step sign-in");
    const { data, error } = await admin.auth.admin.mfa.listFactors({ userId: id });
    if (error) throw error;
    for (const f of data?.factors ?? []) {
      const { error: e } = await admin.auth.admin.mfa.deleteFactor({ userId: id, id: f.id });
      if (e) throw e;
    }
    await logEvent(admin, id, null, "admin", "Admin reset two-step sign-in");
    return { ok: true };
  }

  if (action === "resend_confirmation") {
    const { error } = await admin.auth.resend({ type: "signup", email: target.email });
    if (error) throw error;
    return { ok: true };
  }

  if (action === "delete_user") {
    if (id === user.id) throw new HttpError(400, "Delete your own account from Settings instead");
    if (String(body.confirm_email ?? "").trim().toLowerCase() !== target.email.toLowerCase()) throw new HttpError(400, "Type the person's email to confirm");
    const { data: sub } = await admin.from("subscriptions").select("stripe_subscription_id").eq("user_id", id).maybeSingle();
    if (sub?.stripe_subscription_id) {
      try {
        await stripe("DELETE", `subscriptions/${sub.stripe_subscription_id}`);
      } catch (e) {
        console.error("cancel subscription", e);
      }
    }
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) throw error;
    return { ok: true };
  }

  throw new HttpError(400, "Unknown action");
});
