// Gmail: OAuth tokens (encrypted with the user's data key), account discovery from sign-up
// and receipt emails, and drafting request letters. Scopes: gmail.readonly, gmail.compose.
// Needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (Google Cloud project, OAuth web client).
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { decryptFor, encryptFor, userKeys } from "./vault.ts";
import { addSender, type Senders } from "./senders.ts";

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

export const SIGNUP_QUERY = 'newer_than:10y (subject:(welcome OR "verify your email" OR "confirm your email" OR "confirm your account" OR "activate your account" OR "account created" OR "thanks for signing up" OR "thank you for registering" OR "your new account"))';
export const RECEIPT_QUERY = 'newer_than:2y (subject:(receipt OR "your order" OR invoice OR "payment received" OR "subscription" OR "renewal"))';

interface MsgMeta { id: string; payload?: { headers?: { name: string; value: string }[] }; internalDate?: string }

/** Senders of the Gmail messages matching a search (see mailbox.ts for the rest of discovery). */
export async function gmailSenders(token: string, q: string, max: number): Promise<Senders> {
  const out: Senders = new Map();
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
        addSender(out, from, subject, Number(m.internalDate ?? 0));
      }
    }
    seen += ids.length;
    pageToken = list.nextPageToken;
    if (!pageToken) break;
  }
  return out;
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
