// Finding accounts in any mailbox: Gmail (Google sign-in), Outlook/Hotmail/Live (Microsoft sign-in) and
// Yahoo, AOL, iCloud or another IMAP mailbox (an app password). Every provider gives the same thing: the
// senders of sign-up and receipt emails, which become accounts on the user's list.
// Microsoft needs MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET (an app registration in Microsoft Entra).
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { decryptFor, encryptFor, userKeys } from "./vault.ts";
import { siteNameFor } from "./sites.ts";
import { logEvent } from "./events.ts";
import type { JobResult } from "./jobs.ts";
import { accessToken as googleToken, gmailSenders, RECEIPT_QUERY, SIGNUP_QUERY } from "./gmail.ts";
import { IMAP_HOSTS, type HeaderMeta } from "./imap.ts";
import { imapSenders } from "./imap-net.ts";
import { addSender, type Senders } from "./senders.ts";

export type Provider = "google" | "microsoft" | "yahoo" | "aol" | "icloud" | "other";
export const IMAP_PROVIDERS: Provider[] = ["yahoo", "aol", "icloud", "other"];

export const MS_SCOPES = ["openid", "email", "offline_access", "https://graph.microsoft.com/Mail.Read"];
export const SIGNUP_WORDS = ["welcome", "verify your email", "confirm your email", "confirm your account", "activate your account", "account created", "thanks for signing up", "thank you for registering", "your new account"];
export const RECEIPT_WORDS = ["receipt", "your order", "invoice", "payment received", "subscription", "renewal"];

export function sendersFrom(list: HeaderMeta[], words: string[]): Senders {
  const out: Senders = new Map();
  for (const m of list) if (words.some((w) => m.subject.toLowerCase().includes(w))) addSender(out, m.from, m.subject, m.date);
  return out;
}

// ------------------------------------------------------------------ Microsoft

export async function microsoftToken(admin: SupabaseClient, userId: string, mailboxId: string): Promise<string | null> {
  const { data: t } = await admin.from("google_tokens").select("refresh_token_ciphertext").eq("google_account_id", mailboxId).eq("user_id", userId).maybeSingle();
  if (!t) return null;
  const keys = await userKeys(admin, userId);
  const refresh = await decryptFor(keys, t.refresh_token_ciphertext, `mail:${mailboxId}`);
  const res = await fetch("https://login.microsoftonline.com/common/oauth2/v2.0/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: Deno.env.get("MICROSOFT_CLIENT_ID") ?? "", client_secret: Deno.env.get("MICROSOFT_CLIENT_SECRET") ?? "",
      refresh_token: refresh, grant_type: "refresh_token", scope: MS_SCOPES.join(" "),
    }),
  });
  const tok = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (tok?.error === "invalid_grant") await disconnectMailbox(admin, mailboxId);
    console.error("microsoft token", res.status, tok?.error);
    return null;
  }
  // Microsoft may hand out a new refresh token each time: keep the newest
  if (tok.refresh_token && tok.refresh_token !== refresh) await storeSecret(admin, userId, mailboxId, tok.refresh_token, String(tok.scope ?? ""));
  return tok.access_token as string;
}

async function graphSenders(token: string, words: string[], max: number): Promise<Senders> {
  const out: Senders = new Map();
  const search = words.map((w) => `subject:"${w}"`).join(" OR ");
  let url: string | null = `https://graph.microsoft.com/v1.0/me/messages?$search=${encodeURIComponent(`"${search.replace(/"/g, "\\\"")}"`)}&$select=from,subject,receivedDateTime&$top=100`;
  let seen = 0;
  while (url && seen < max) {
    const res: Response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`Outlook answered ${res.status}`);
    const page = await res.json() as { value?: { from?: { emailAddress?: { address?: string } }; subject?: string; receivedDateTime?: string }[]; "@odata.nextLink"?: string };
    for (const m of page.value ?? []) addSender(out, m.from?.emailAddress?.address ?? "", m.subject ?? "", Date.parse(m.receivedDateTime ?? "") || 0);
    seen += page.value?.length ?? 0;
    url = page["@odata.nextLink"] ?? null;
  }
  return out;
}

// ------------------------------------------------------------------ stored secrets (refresh token or app password)

export async function storeSecret(admin: SupabaseClient, userId: string, mailboxId: string, secret: string, scopes: string) {
  const keys = await userKeys(admin, userId);
  await admin.from("google_tokens").upsert({
    google_account_id: mailboxId, user_id: userId, refresh_token_ciphertext: await encryptFor(keys, secret, `mail:${mailboxId}`), scopes, updated_at: new Date().toISOString(),
  });
  await admin.from("google_accounts").update({ gmail_connected_at: new Date().toISOString() }).eq("id", mailboxId);
}

async function readSecret(admin: SupabaseClient, userId: string, mailboxId: string): Promise<string | null> {
  const { data: t } = await admin.from("google_tokens").select("refresh_token_ciphertext").eq("google_account_id", mailboxId).eq("user_id", userId).maybeSingle();
  if (!t) return null;
  return await decryptFor(await userKeys(admin, userId), t.refresh_token_ciphertext, `mail:${mailboxId}`);
}

export async function disconnectMailbox(admin: SupabaseClient, mailboxId: string) {
  await admin.from("google_tokens").delete().eq("google_account_id", mailboxId);
  await admin.from("google_accounts").update({ gmail_connected_at: null }).eq("id", mailboxId);
}

export const imapHostFor = (provider: string, custom: string | null) => IMAP_HOSTS[provider] ?? custom ?? "";

// ------------------------------------------------------------------ discovery

interface Mailbox { id: string; label: string; email: string | null; provider: Provider; imap_host: string | null }

async function mailboxSenders(admin: SupabaseClient, userId: string, mb: Mailbox): Promise<{ signups: Senders; receipts: Senders } | null> {
  if (mb.provider === "google") {
    const token = await googleToken(admin, userId, mb.id);
    if (!token) return null;
    return { signups: await gmailSenders(token, SIGNUP_QUERY, 1500), receipts: await gmailSenders(token, RECEIPT_QUERY, 800) };
  }
  if (mb.provider === "microsoft") {
    const token = await microsoftToken(admin, userId, mb.id);
    if (!token) return null;
    return { signups: await graphSenders(token, SIGNUP_WORDS, 1500), receipts: await graphSenders(token, RECEIPT_WORDS, 800) };
  }
  const pass = await readSecret(admin, userId, mb.id);
  if (!pass || !mb.email) return null;
  const host = imapHostFor(mb.provider, mb.imap_host);
  const since = new Date(Date.now() - 10 * 365 * 86400000);
  try {
    const list = await imapSenders(host, mb.email, pass, { since, subjects: [...SIGNUP_WORDS, ...RECEIPT_WORDS], max: 2500, timeoutMs: 90_000 });
    const recent = list.filter((m) => m.date > Date.now() - 2 * 365 * 86400000);
    return { signups: sendersFrom(list, SIGNUP_WORDS), receipts: sendersFrom(recent, RECEIPT_WORDS) };
  } catch (e) {
    if ((e as Error).message === "sign_in_failed") {
      // the app password was revoked: show the mailbox as not connected so the user can add a new one
      await disconnectMailbox(admin, mb.id);
      return null;
    }
    throw e;
  }
}

/** Every connected mailbox of a user: new accounts from sign-up emails, notes from receipts. */
export async function mailDiscovery(admin: SupabaseClient, userId: string): Promise<JobResult> {
  const { data: on } = await admin.rpc("has_feature", { p_user: userId, p_feature: "gmail_discovery" });
  if (!on) return { status: "done", summary: {}, report: "Finding accounts in your email isn't part of your plan or is switched off." };
  const { data: boxes } = await admin.from("google_accounts").select("id, label, email, provider, imap_host").eq("user_id", userId).not("gmail_connected_at", "is", null);
  if (!boxes?.length) return { status: "done", summary: {}, report: "No mailbox is connected." };
  let found = 0;
  let paid = 0;
  const failed: string[] = [];
  for (const mb of boxes as Mailbox[]) {
    // addresses past the plan's limit are listed but not searched
    if (!(await admin.rpc("email_account_in_plan", { p_id: mb.id })).data) continue;
    let got: Awaited<ReturnType<typeof mailboxSenders>>;
    try {
      got = await mailboxSenders(admin, userId, mb);
    } catch (e) {
      console.error("mail discovery", mb.provider, (e as Error).message);
      failed.push(mb.label);
      continue;
    }
    if (!got) {
      failed.push(mb.label);
      continue;
    }
    const { data: existing } = await admin.from("accounts").select("id, domain").eq("user_id", userId);
    const known = new Map((existing ?? []).map((a) => [a.domain, a.id as string]));
    const { data: lim } = await admin.rpc("feature_limit", { p_user: userId, p_feature: "inventory_items" });
    let room = lim == null ? Infinity : Number(lim) - (existing?.length ?? 0);
    for (const [domain, info] of got.signups) {
      let id = known.get(domain);
      if (!id) {
        if (room <= 0) break;
        const { data: row } = await admin.from("accounts").insert({
          user_id: userId, site_name: siteNameFor(domain), domain, url: `https://${domain}`, username: mb.email ?? "",
          last_used_at: info.last ? new Date(info.last).toISOString() : null,
          notes: `Found in your email (${mb.label}): "${info.subjects[0] ?? ""}"`,
        }).select("id").single();
        if (!row) continue;
        id = row.id as string;
        known.set(domain, id);
        room--;
        found++;
      }
      await admin.from("account_sources").upsert({ account_id: id, google_account_id: mb.id, user_id: userId, source: "gmail" }, { onConflict: "account_id,google_account_id", ignoreDuplicates: true });
    }
    for (const [domain, info] of got.receipts) {
      const id = known.get(domain);
      if (!id) continue;
      paid++;
      await admin.from("account_events").insert({
        user_id: userId, account_id: id, kind: "payment_seen",
        message: `Receipts or subscription emails found (latest ${new Date(info.last).toDateString()}). Cancel any subscription and remove saved cards before deleting.`,
        data: { subjects: info.subjects },
      });
    }
    await admin.from("google_accounts").update({ gmail_last_scan_at: new Date().toISOString() }).eq("id", mb.id);
  }
  await logEvent(admin, userId, null, "gmail_discovery", `Email scan found ${found} new account(s); ${paid} account(s) show receipts or subscriptions`);
  const note = failed.length ? ` Couldn't read: ${failed.join(", ")} (connect again on Email accounts).` : "";
  return { status: "done", summary: { found, paid, failed: failed.length }, report: `Found ${found} new account(s) in your email; ${paid} with receipts or subscriptions.${note}` };
}
