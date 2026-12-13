// Mailbox connections (Gmail, Outlook, IMAP) and privacy request letters. ("google" is the function's
// old name; google_accounts rows are the user's email accounts, with a provider.)
//   POST oauth_return   { code, state, error? }        Google's return, passed on by the page /oauth/google -> { result }
//   POST oauth_return_microsoft { code, state, error? } Microsoft's return, from /oauth/microsoft -> { result }
//   POST connect        { google_account_id }          -> { url } to Google's or Microsoft's consent screen
//   POST connect_imap   { google_account_id, app_password }  Yahoo, AOL, iCloud, other: checks and saves the app password (aal2)
//   POST disconnect     { google_account_id }
//   POST discover       {}                             -> find accounts in every connected mailbox now
//   POST letter_preview { account_id, law? }           -> { subject, body, recipient, law }
//   POST letter_create  { account_id, law?, recipient?, subject?, body? }  -> privacy_requests row
//   POST letter_draft   { request_id, google_account_id }  -> Gmail draft (never sent automatically)
//   POST letter_status  { request_id, status: 'sent'|'answered'|'closed' }
//   POST letter_followup{ request_id }                 -> a follow-up letter as a new draft request
import { adminClient, corsFor, HttpError, requireUser, uuid } from "../_shared/auth.ts";
import { accessToken, createDraft, GMAIL_SCOPES, storeRefreshToken } from "../_shared/gmail.ts";
import { disconnectMailbox, imapHostFor, IMAP_PROVIDERS, mailDiscovery, MS_SCOPES, storeSecret, type Provider } from "../_shared/mailbox.ts";
import { imapHostOk } from "../_shared/imap.ts";
import { imapLoginOk } from "../_shared/imap-net.ts";
import { letter, lawFor, type Law } from "../_shared/letters.ts";
import { hmacHex } from "../_shared/automation.ts";
import { logEvent } from "../_shared/events.ts";

const appOrigin = () => (Deno.env.get("APP_ORIGIN") ?? "https://beraced.com").split(",")[0].trim();
// Google sends people back to BEraced's own address (/oauth/google), so its consent screen can show the app's
// name once beraced.com is verified. That page hands code and state to the action oauth_return below.
const redirectUri = () => `${appOrigin()}/oauth/google`;
const msRedirectUri = () => `${appOrigin()}/oauth/microsoft`;
const stateSecret = () => {
  const s = Deno.env.get("OAUTH_STATE_SECRET");
  if (!s) throw new HttpError(500, "Gmail connection isn't set up yet (OAUTH_STATE_SECRET missing)");
  return s;
};

async function signState(payload: Record<string, unknown>): Promise<string> {
  const body = btoa(JSON.stringify(payload)).replace(/=+$/, "");
  return `${body}.${await hmacHex(stateSecret(), body)}`;
}
async function readState(state: string): Promise<{ u: string; g: string; t: number } | null> {
  const [body, sig] = state.split(".");
  if (!body || !sig || (await hmacHex(stateSecret(), body)) !== sig) return null;
  const p = JSON.parse(atob(body));
  return Date.now() - p.t < 15 * 60000 ? p : null;
}

/** Finishes Google's return; the result is the query string for /google-accounts. */
async function finishOAuth(p: URLSearchParams): Promise<string> {
  const back = (q: string) => q;
  const st = await readState(p.get("state") ?? "");
  if (!st) return back("gmail=expired");
  if (p.get("error")) return back("gmail=declined");
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code: p.get("code") ?? "",
      client_id: Deno.env.get("GOOGLE_CLIENT_ID") ?? "",
      client_secret: Deno.env.get("GOOGLE_CLIENT_SECRET") ?? "",
      redirect_uri: redirectUri(),
      grant_type: "authorization_code",
    }),
  });
  const tok = await res.json();
  if (!res.ok || !tok.refresh_token) {
    console.error("gmail token exchange", res.status, tok?.error, tok?.error_description);
    return back("gmail=failed");
  }
  const admin = adminClient();
  // the Gmail signed in must be the Google account the user picked
  const info = await (await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: `Bearer ${tok.access_token}` } })).json();
  const { data: ga } = await admin.from("google_accounts").select("id, email, label").eq("id", st.g).eq("user_id", st.u).maybeSingle();
  if (!ga) return back("gmail=failed");
  if (ga.email && info.email && ga.email.toLowerCase() !== String(info.email).toLowerCase()) return back(`gmail=wrong_account&email=${encodeURIComponent(info.email)}`);
  if (!ga.email && info.email) {
    const addr = String(info.email).toLowerCase();
    // the same Gmail may already be on the list as another account: don't connect it twice
    const { data: other } = await admin.from("google_accounts").select("id").eq("user_id", st.u).eq("email", addr).neq("id", ga.id).maybeSingle();
    if (other) return back(`gmail=duplicate&email=${encodeURIComponent(addr)}`);
    await admin.from("google_accounts").update({ email: addr }).eq("id", ga.id);
  }
  await storeRefreshToken(admin, st.u, ga.id, tok.refresh_token, String(tok.scope ?? ""));
  await logEvent(admin, st.u, null, "gmail_connected", `Connected Gmail for ${ga.label}`);
  return back("gmail=connected");
}

/** Finishes Microsoft's return (Outlook, Hotmail, Live, Microsoft 365). */
async function finishMicrosoft(p: URLSearchParams): Promise<string> {
  const st = await readState(p.get("state") ?? "");
  if (!st) return "gmail=expired";
  if (p.get("error")) return "gmail=declined";
  const res = await fetch("https://login.microsoftonline.com/common/oauth2/v2.0/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code: p.get("code") ?? "", client_id: Deno.env.get("MICROSOFT_CLIENT_ID") ?? "", client_secret: Deno.env.get("MICROSOFT_CLIENT_SECRET") ?? "",
      redirect_uri: msRedirectUri(), grant_type: "authorization_code", scope: MS_SCOPES.join(" "),
    }),
  });
  const tok = await res.json().catch(() => ({}));
  if (!res.ok || !tok.refresh_token) {
    console.error("microsoft token exchange", res.status, tok?.error, tok?.error_description);
    return "gmail=failed";
  }
  const admin = adminClient();
  const me = await (await fetch("https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName", { headers: { Authorization: `Bearer ${tok.access_token}` } })).json().catch(() => ({}));
  const addr = String(me.mail ?? me.userPrincipalName ?? "").toLowerCase();
  const { data: mb } = await admin.from("google_accounts").select("id, email, label").eq("id", st.g).eq("user_id", st.u).maybeSingle();
  if (!mb) return "gmail=failed";
  if (mb.email && addr && mb.email.toLowerCase() !== addr) return `gmail=wrong_account&email=${encodeURIComponent(addr)}`;
  if (!mb.email && addr) {
    const { data: other } = await admin.from("google_accounts").select("id").eq("user_id", st.u).eq("email", addr).neq("id", mb.id).maybeSingle();
    if (other) return `gmail=duplicate&email=${encodeURIComponent(addr)}`;
    await admin.from("google_accounts").update({ email: addr }).eq("id", mb.id);
  }
  await storeSecret(admin, st.u, mb.id, tok.refresh_token, String(tok.scope ?? ""));
  await logEvent(admin, st.u, null, "gmail_connected", `Connected Outlook mail for ${mb.label}`);
  return "gmail=connected";
}

async function handle(req: Request, body: Record<string, unknown>): Promise<unknown> {
  const caller = await requireUser(req);
  const { admin, user } = caller;
  const action = String(body.action ?? "");

  if (action === "connect") {
    const gaId = uuid(body.google_account_id, "email account");
    const { data: ga } = await caller.db.from("google_accounts").select("id, email, provider").eq("id", gaId).maybeSingle();
    if (!ga) throw new HttpError(404, "Email account not found");
    if (!(await admin.rpc("email_account_in_plan", { p_id: gaId })).data) throw new HttpError(402, "This email address is over your plan's limit. Upgrade your plan to use it.");
    if (ga.provider === "microsoft") {
      if (!Deno.env.get("MICROSOFT_CLIENT_ID")) throw new HttpError(500, "Outlook connection isn't set up yet");
      const q = new URLSearchParams({
        client_id: Deno.env.get("MICROSOFT_CLIENT_ID")!, redirect_uri: msRedirectUri(), response_type: "code", response_mode: "query",
        scope: MS_SCOPES.join(" "), prompt: "select_account", state: await signState({ u: user.id, g: gaId, t: Date.now() }),
        ...(ga.email ? { login_hint: ga.email } : {}),
      });
      return { url: `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?${q}` };
    }
    if (ga.provider !== "google") throw new HttpError(400, "This mailbox connects with an app password");
    if (!Deno.env.get("GOOGLE_CLIENT_ID")) throw new HttpError(500, "Gmail connection isn't set up yet");
    const q = new URLSearchParams({
      client_id: Deno.env.get("GOOGLE_CLIENT_ID")!,
      redirect_uri: redirectUri(),
      response_type: "code",
      scope: GMAIL_SCOPES.join(" "),
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
      state: await signState({ u: user.id, g: gaId, t: Date.now() }),
      ...(ga.email ? { login_hint: ga.email } : {}),
    });
    return { url: `https://accounts.google.com/o/oauth2/v2/auth?${q}` };
  }

  if (action === "connect_imap") {
    // an app password is a password: two-step sign-in, checked against the mail server before it's saved
    await requireUser(req, { aal2: true });
    const gaId = uuid(body.google_account_id, "email account");
    const pass = typeof body.app_password === "string" ? body.app_password.replace(/\s+/g, "") : "";
    if (pass.length < 8 || pass.length > 200) throw new HttpError(400, "Paste the app password your email provider created");
    const { data: ga } = await caller.db.from("google_accounts").select("id, email, label, provider, imap_host").eq("id", gaId).maybeSingle();
    if (!(await admin.rpc("email_account_in_plan", { p_id: gaId })).data) throw new HttpError(402, "This email address is over your plan's limit. Upgrade your plan to use it.");
    if (!ga) throw new HttpError(404, "Email account not found");
    if (!IMAP_PROVIDERS.includes(ga.provider as Provider)) throw new HttpError(400, "This mailbox connects by signing in, not with an app password");
    if (!ga.email) throw new HttpError(400, "Add the email address first");
    const host = imapHostFor(ga.provider, ga.imap_host);
    if (!imapHostOk(host)) throw new HttpError(400, "Enter your mail server's address (for example imap.example.com)");
    let ok: boolean;
    try {
      ok = await imapLoginOk(host, ga.email, pass);
    } catch (e) {
      throw new HttpError(502, `Couldn't reach ${host}: ${(e as Error).message}`);
    }
    if (!ok) throw new HttpError(400, "The mail server refused that address and app password. Check both and try again.");
    await storeSecret(admin, user.id, gaId, pass, "imap");
    await logEvent(admin, user.id, null, "gmail_connected", `Connected the mailbox for ${ga.label}`);
    return { ok: true };
  }

  if (action === "disconnect") {
    const gaId = uuid(body.google_account_id, "email account");
    const { data: ga } = await caller.db.from("google_accounts").select("id, provider").eq("id", gaId).maybeSingle();
    if (!ga) throw new HttpError(404, "Email account not found");
    if (ga.provider === "google") {
      const token = await accessToken(admin, user.id, gaId);
      if (token) await fetch(`https://oauth2.googleapis.com/revoke?token=${token}`, { method: "POST" });
    }
    await disconnectMailbox(admin, gaId);
    return { ok: true };
  }

  if (action === "discover") return await mailDiscovery(admin, user.id);

  if (action === "letter_preview" || action === "letter_create") {
    const accountId = uuid(body.account_id, "account");
    const { data: acc } = await caller.db.from("accounts").select("id, site_name, domain, username").eq("id", accountId).maybeSingle();
    if (!acc) throw new HttpError(404, "Account not found");
    const { data: prof } = await admin.from("profiles").select("full_name, email, country, region").eq("id", user.id).maybeSingle();
    const { data: site } = await admin.from("site_directory").select("privacy_email").eq("domain", acc.domain).maybeSingle();
    const law = (["gdpr", "ccpa", "state", "generic"].includes(String(body.law)) ? body.law : lawFor(prof?.country, prof?.region)) as Law;
    const email = acc.username?.includes("@") ? acc.username : prof?.email ?? "";
    const gen = letter({ law, fullName: prof?.full_name ?? "", accountEmail: email, username: acc.username, siteName: acc.site_name, siteDomain: acc.domain, region: prof?.region });
    const recipient = typeof body.recipient === "string" && body.recipient ? body.recipient : site?.privacy_email ?? `privacy@${acc.domain}`;
    if (action === "letter_preview") return { ...gen, recipient, law, recipient_guessed: !site?.privacy_email };
    const { data: row, error } = await admin.from("privacy_requests").insert({
      user_id: user.id, account_id: accountId, law, recipient,
      subject: typeof body.subject === "string" && body.subject ? body.subject.slice(0, 300) : gen.subject,
      body: typeof body.body === "string" && body.body ? body.body.slice(0, 20000) : gen.body,
    }).select("*").single();
    if (error) throw error;
    await logEvent(admin, user.id, accountId, "letter", `Prepared a ${law.toUpperCase()} deletion request to ${recipient}`);
    return row;
  }

  if (action === "letter_draft") {
    const id = uuid(body.request_id, "request");
    const gaId = uuid(body.google_account_id, "Google account");
    const { data: r } = await caller.db.from("privacy_requests").select("*").eq("id", id).maybeSingle();
    if (!r) throw new HttpError(404, "Request not found");
    const { data: own } = await caller.db.from("google_accounts").select("provider").eq("id", gaId).maybeSingle();
    if (own?.provider !== "google") throw new HttpError(400, "Drafts can be saved in Gmail only");
    const token = await accessToken(admin, user.id, gaId);
    if (!token) throw new HttpError(400, "Connect Gmail for that Google account first");
    const { data: ga } = await admin.from("google_accounts").select("email").eq("id", gaId).maybeSingle();
    const draftId = await createDraft(token, ga?.email ?? "", r.recipient, r.subject, r.body);
    await admin.from("privacy_requests").update({ status: "drafted_in_gmail", gmail_draft_id: draftId }).eq("id", id);
    await logEvent(admin, user.id, r.account_id, "letter", `Saved the request to ${r.recipient} as a Gmail draft. Review and send it from Gmail.`);
    return { ok: true, gmail_url: `https://mail.google.com/mail/u/${encodeURIComponent(ga?.email ?? "0")}/#drafts` };
  }

  if (action === "letter_status") {
    const id = uuid(body.request_id, "request");
    const status = String(body.status);
    if (!["sent", "answered", "closed"].includes(status)) throw new HttpError(400, "Unknown status");
    const { data: r } = await caller.db.from("privacy_requests").select("id, account_id, sent_at").eq("id", id).maybeSingle();
    if (!r) throw new HttpError(404, "Request not found");
    const now = new Date().toISOString();
    await admin.from("privacy_requests").update({
      status, ...(status === "sent" && !r.sent_at ? { sent_at: now } : {}), ...(status === "answered" ? { answered_at: now } : {}),
    }).eq("id", id);
    if (status === "sent" && r.account_id) await admin.from("accounts").update({ status: "request_sent" }).eq("id", r.account_id);
    await logEvent(admin, user.id, r.account_id, "letter", `Request marked ${status}`);
    return { ok: true };
  }

  if (action === "letter_followup") {
    const id = uuid(body.request_id, "request");
    const { data: r } = await caller.db.from("privacy_requests").select("*, accounts(site_name, domain, username)").eq("id", id).maybeSingle();
    if (!r) throw new HttpError(404, "Request not found");
    const { data: prof } = await admin.from("profiles").select("full_name, email, region").eq("id", user.id).maybeSingle();
    // deno-lint-ignore no-explicit-any
    const acc = (r as any).accounts ?? { site_name: "", domain: "", username: "" };
    const gen = letter({
      law: r.law, fullName: prof?.full_name ?? "", accountEmail: acc.username?.includes("@") ? acc.username : prof?.email ?? "",
      username: acc.username, siteName: acc.site_name, siteDomain: acc.domain, region: prof?.region,
      followUp: { originalDate: new Date(r.sent_at ?? r.created_at).toDateString() },
    });
    await admin.from("privacy_requests").update({ followup_count: r.followup_count + 1 }).eq("id", id);
    const { data: row } = await admin.from("privacy_requests").insert({
      user_id: user.id, account_id: r.account_id, law: r.law, recipient: r.recipient, subject: gen.subject, body: gen.body,
    }).select("*").single();
    return row;
  }

  throw new HttpError(400, "Unknown action");
}

Deno.serve(async (req) => {
  const cors = corsFor(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  try {
    const body = await req.json().catch(() => ({}));
    if (body.action === "oauth_return" || body.action === "oauth_return_microsoft") {
      // From /oauth/google or /oauth/microsoft. No sign-in needed: the signed state says whose mailbox this is.
      let result: string;
      try {
        const p = new URLSearchParams();
        for (const k of ["code", "state", "error"]) if (typeof body[k] === "string") p.set(k, body[k] as string);
        result = body.action === "oauth_return" ? await finishOAuth(p) : await finishMicrosoft(p);
      } catch (e) {
        console.error("gmail callback", e);
        result = "gmail=failed";
      }
      return new Response(JSON.stringify({ result }), { headers: { ...cors, "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify(await handle(req, body)), { headers: { ...cors, "Content-Type": "application/json" } });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (!(e instanceof HttpError)) console.error(e);
    return new Response(JSON.stringify({ error: e instanceof Error ? e.message : "Something went wrong" }), { status, headers: { ...cors, "Content-Type": "application/json" } });
  }
});
