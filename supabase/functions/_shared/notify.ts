// Notifications: an in-app row always, then each channel the user turned on.
//   desktop  Web Push (VAPID: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT)
//   email    Resend (RESEND_API_KEY, NOTIFY_FROM e.g. "DeleteMe <deleteme@marketplatformpro.com>")
//   text     Twilio (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM), only with the sms_alerts
//            feature, a phone and SMS consent; every text ends "Reply STOP to opt out."
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

export interface Note {
  kind: string;
  title: string;
  body: string;
  link?: string; // app path, e.g. "/accounts/<id>"
  urgent?: boolean; // texts only go out for urgent notes (needs you, deadlines)
}

const appOrigin = () => (Deno.env.get("APP_ORIGIN") ?? "https://deleteme.marketplatformpro.com").split(",")[0].trim();

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export async function sendEmail(to: string, subject: string, text: string, link?: string): Promise<boolean> {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) return false;
  const url = link ? `${appOrigin()}${link}` : appOrigin();
  const html = `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:auto;color:#111">
    <h2 style="font-size:18px">${esc(subject)}</h2>
    <p style="white-space:pre-line;line-height:1.5">${esc(text)}</p>
    <p><a href="${esc(url)}" style="display:inline-block;background:#1d4ed8;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">Open DeleteMe</a></p>
    <p style="color:#666;font-size:12px">You get these emails because of your notification settings in DeleteMe. Change them at ${esc(appOrigin())}/settings.</p></div>`;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: Deno.env.get("NOTIFY_FROM") ?? "DeleteMe <deleteme@marketplatformpro.com>",
      to: [to],
      subject,
      text: `${text}\n\n${url}`,
      html,
    }),
  });
  if (!res.ok) console.error("resend", res.status, await res.text());
  return res.ok;
}

async function sendSms(to: string, text: string): Promise<boolean> {
  const sid = Deno.env.get("TWILIO_ACCOUNT_SID");
  const token = Deno.env.get("TWILIO_AUTH_TOKEN");
  const from = Deno.env.get("TWILIO_FROM");
  if (!sid || !token || !from) return false;
  const body = new URLSearchParams({ To: to, From: from, Body: `DeleteMe: ${text.slice(0, 280)} Reply STOP to opt out.` });
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: "POST",
    headers: { Authorization: `Basic ${btoa(`${sid}:${token}`)}`, "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) console.error("twilio", res.status, await res.text());
  return res.ok;
}

let vapidReady = false;
function vapid(): boolean {
  if (vapidReady) return true;
  const pub = Deno.env.get("VAPID_PUBLIC_KEY");
  const priv = Deno.env.get("VAPID_PRIVATE_KEY");
  if (!pub || !priv) return false;
  webpush.setVapidDetails(Deno.env.get("VAPID_SUBJECT") ?? "mailto:deleteme@marketplatformpro.com", pub, priv);
  vapidReady = true;
  return true;
}

async function sendPush(admin: SupabaseClient, userId: string, n: Note): Promise<boolean> {
  return (await pushTo(admin, userId, n)).sent > 0;
}

/** Sends to every device the user turned on; returns how many devices there are and how many took it. */
export async function pushTo(admin: SupabaseClient, userId: string, n: Note): Promise<{ configured: boolean; devices: number; sent: number }> {
  if (!vapid()) return { configured: false, devices: 0, sent: 0 };
  const { data: subs } = await admin.from("push_subscriptions").select("id, endpoint, p256dh, auth").eq("user_id", userId);
  let sent = 0;
  for (const s of subs ?? []) {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify({ title: n.title, body: n.body, link: n.link ?? "/" }),
        { TTL: 86400 },
      );
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await admin.from("push_subscriptions").delete().eq("id", s.id);
      else console.error("push", code, e);
    }
  }
  return { configured: true, devices: subs?.length ?? 0, sent };
}

export async function notify(admin: SupabaseClient, userId: string, n: Note): Promise<void> {
  const { data: row } = await admin.from("notifications").insert({
    user_id: userId, kind: n.kind, title: n.title, body: n.body, link: n.link ?? null,
  }).select("id").single();
  const { data: p } = await admin.from("profiles").select("email, notify_email, notify_push, notify_sms, phone, sms_opt_in_at").eq("id", userId).maybeSingle();
  if (!p || !row) return;
  const sent: Record<string, string> = {};
  const now = new Date().toISOString();
  if (p.notify_push && (await sendPush(admin, userId, n))) sent.push_sent_at = now;
  if (p.notify_email && p.email && (await sendEmail(p.email, n.title, n.body, n.link))) sent.email_sent_at = now;
  if (n.urgent && p.notify_sms && p.phone && p.sms_opt_in_at) {
    const { data: ok } = await admin.rpc("has_feature", { p_user: userId, p_feature: "sms_alerts" });
    if (ok && (await sendSms(p.phone, `${n.title}. ${appOrigin()}${n.link ?? ""}`))) sent.sms_sent_at = now;
  }
  if (Object.keys(sent).length) await admin.from("notifications").update(sent).eq("id", row.id);
}
