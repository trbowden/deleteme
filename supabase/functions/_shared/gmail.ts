// Gmail: OAuth tokens (encrypted with the user's data key), account discovery from sign-up
// and receipt emails, and drafting request letters. Scopes: gmail.readonly, gmail.compose.
// Needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (Google Cloud project, OAuth web client).
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { decryptFor, encryptFor, userKeys } from "./vault.ts";
import { registrableDomain, siteNameFor } from "./sites.ts";
import { logEvent } from "./events.ts";
import type { JobResult } from "./jobs.ts";

export const GMAIL_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.compose",
];

export async function accessToken(admin: SupabaseClient, userId: string, googleAccountId: string): Promise<string | null> {
  const { data: t } = await admin.from("google_tokens").select("refresh_token_ciphertext").eq("google_account_id", googleAccountId).eq("user_id", userId).maybeSingle();
  if (!t) return null;
  const keys = await userKeys(admin, userId);
  const refresh = await decryptFor(keys, t.refresh_token_ciphertext, `gmail:${googleAccountId}`);
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: Deno.env.get("GOOGLE_CLIENT_ID") ?? "",
      client_secret: Deno.env.get("GOOGLE_CLIENT_SECRET") ?? "",
      refresh_token: refresh,
      grant_type: "refresh_token",
    }),
  });
  if (!res.ok) {
    const txt = await res.text();
    if (txt.includes("invalid_grant")) {
      await admin.from("google_tokens").delete().eq("google_account_id", googleAccountId);
      await admin.from("google_accounts").update({ gmail_connected_at: null }).eq("id", googleAccountId);
    }
    console.error("google token", res.status, txt);
    return null;
  }
  return (await res.json()).access_token as string;
}

export async function storeRefreshToken(admin: SupabaseClient, userId: string, googleAccountId: string, refresh: string, scopes: string) {
  const keys = await userKeys(admin, userId);
  await admin.from("google_tokens").upsert({
    google_account_id: googleAccountId,
    user_id: userId,
    refresh_token_ciphertext: await encryptFor(keys, refresh, `gmail:${googleAccountId}`),
    scopes,
    updated_at: new Date().toISOString(),
  });
  await admin.from("google_accounts").update({ gmail_connected_at: new Date().toISOString() }).eq("id", googleAccountId);
}

async function gmail<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`Gmail answered ${res.status}`);
  return res.json();
}

// Senders that are mail services, not the sites people sign up to.
const SKIP = new Set(["gmail.com", "google.com", "googlemail.com", "yahoo.com", "outlook.com", "hotmail.com", "icloud.com", "me.com",
  "aol.com", "proton.me", "protonmail.com", "mailchimp.com", "mcsv.net", "sendgrid.net", "amazonses.com", "mailgun.org", "sparkpostmail.com",
  "constantcontact.com", "rsgsv.net", "list-manage.com", "exacttarget.com", "marketo.org", "hubspotemail.net", "zendesk.com", "intercom-mail.com"]);

const SIGNUP_QUERY = 'newer_than:10y (subject:(welcome OR "verify your email" OR "confirm your email" OR "confirm your account" OR "activate your account" OR "account created" OR "thanks for signing up" OR "thank you for registering" OR "your new account"))';
const RECEIPT_QUERY = 'newer_than:2y (subject:(receipt OR "your order" OR invoice OR "payment received" OR "subscription" OR "renewal"))';

interface MsgMeta { id: string; payload?: { headers?: { name: string; value: string }[] }; internalDate?: string }

async function senders(token: string, q: string, max: number): Promise<Map<string, { last: number; subjects: string[] }>> {
  const out = new Map<string, { last: number; subjects: string[] }>();
  let pageToken: string | undefined;
  let seen = 0;
  while (seen < max) {
    const list = await gmail<{ messages?: { id: string }[]; nextPageToken?: string }>(token,
      `messages?q=${encodeURIComponent(q)}&maxResults=100${pageToken ? `&pageToken=${pageToken}` : ""}`);
    const ids = (list.messages ?? []).map((m) => m.id);
    for (let i = 0; i < ids.length; i += 20) {
      const metas = await Promise.all(ids.slice(i, i + 20).map((id) =>
        gmail<MsgMeta>(token, `messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`).catch(() => null)));
      for (const m of metas) {
        if (!m) continue;
        const from = m.payload?.headers?.find((h) => h.name.toLowerCase() === "from")?.value ?? "";
        const subject = m.payload?.headers?.find((h) => h.name.toLowerCase() === "subject")?.value ?? "";
        const addr = /<([^>]+)>/.exec(from)?.[1] ?? from;
        const domain = registrableDomain(addr.split("@")[1] ?? "");
        if (!domain || SKIP.has(domain)) continue;
        const cur = out.get(domain) ?? { last: 0, subjects: [] };
        cur.last = Math.max(cur.last, Number(m.internalDate ?? 0));
        if (cur.subjects.length < 3) cur.subjects.push(subject.slice(0, 120));
        out.set(domain, cur);
      }
    }
    seen += ids.length;
    pageToken = list.nextPageToken;
    if (!pageToken) break;
  }
  return out;
}

export async function gmailDiscovery(admin: SupabaseClient, userId: string): Promise<JobResult> {
  const { data: on } = await admin.rpc("has_feature", { p_user: userId, p_feature: "gmail_discovery" });
  if (!on) return { status: "done", summary: {}, report: "Finding accounts in Gmail isn't part of your plan or is switched off." };
  const { data: gas } = await admin.from("google_accounts").select("id, label, email").eq("user_id", userId).not("gmail_connected_at", "is", null);
  if (!gas?.length) return { status: "done", summary: {}, report: "No Gmail is connected." };
  let found = 0;
  let paid = 0;
  for (const ga of gas) {
    const token = await accessToken(admin, userId, ga.id);
    if (!token) continue;
    const signups = await senders(token, SIGNUP_QUERY, 1500);
    const receipts = await senders(token, RECEIPT_QUERY, 800);
    const { data: existing } = await admin.from("accounts").select("id, domain").eq("user_id", userId);
    const known = new Map((existing ?? []).map((a) => [a.domain, a.id as string]));
    const { data: lim } = await admin.rpc("feature_limit", { p_user: userId, p_feature: "inventory_items" });
    let room = lim == null ? Infinity : Number(lim) - (existing?.length ?? 0);
    for (const [domain, info] of signups) {
      let id = known.get(domain);
      if (!id) {
        if (room <= 0) break;
        const { data: row } = await admin.from("accounts").insert({
          user_id: userId, site_name: siteNameFor(domain), domain, url: `https://${domain}`, username: ga.email ?? "",
          last_used_at: info.last ? new Date(info.last).toISOString() : null,
          notes: `Found in Gmail (${ga.label}): "${info.subjects[0] ?? ""}"`,
        }).select("id").single();
        if (!row) continue;
        id = row.id as string;
        known.set(domain, id);
        room--;
        found++;
      }
      await admin.from("account_sources").upsert({ account_id: id, google_account_id: ga.id, user_id: userId, source: "gmail" }, { onConflict: "account_id,google_account_id", ignoreDuplicates: true });
    }
    for (const [domain, info] of receipts) {
      const id = known.get(domain);
      if (!id) continue;
      paid++;
      await admin.from("account_events").insert({
        user_id: userId, account_id: id, kind: "payment_seen",
        message: `Receipts or subscription emails found (latest ${new Date(info.last).toDateString()}). Cancel any subscription and remove saved cards before deleting.`,
        data: { subjects: info.subjects },
      });
    }
    await admin.from("google_accounts").update({ gmail_last_scan_at: new Date().toISOString() }).eq("id", ga.id);
  }
  await logEvent(admin, userId, null, "gmail_discovery", `Gmail scan found ${found} new account(s); ${paid} account(s) show receipts or subscriptions`);
  return { status: "done", summary: { found, paid }, report: `Found ${found} new account(s) in Gmail; ${paid} with receipts or subscriptions.` };
}

/** Creates a Gmail draft (never sends). */
export async function createDraft(token: string, from: string, to: string, subject: string, body: string): Promise<string> {
  const mime = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: =?UTF-8?B?${btoa(unescape(encodeURIComponent(subject)))}?=`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: 8bit",
    "",
    body,
  ].join("\r\n");
  const raw = btoa(unescape(encodeURIComponent(mime))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const d = await gmail<{ id: string }>(token, "drafts", { method: "POST", body: JSON.stringify({ message: { raw } }) });
  return d.id;
}
