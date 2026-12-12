// Senders of sign-up and receipt emails, grouped by site (pure; used by every mail provider).
import { registrableDomain } from "./sites.ts";

/** Senders by domain: when we last heard from them and a few subjects. */
export type Senders = Map<string, { last: number; subjects: string[] }>;

// Senders that are mail services, not the sites people sign up to.
const SKIP = new Set(["gmail.com", "google.com", "googlemail.com", "yahoo.com", "outlook.com", "hotmail.com", "live.com", "microsoft.com", "icloud.com", "me.com",
  "apple.com", "aol.com", "proton.me", "protonmail.com", "mailchimp.com", "mcsv.net", "sendgrid.net", "amazonses.com", "mailgun.org", "sparkpostmail.com",
  "constantcontact.com", "rsgsv.net", "list-manage.com", "exacttarget.com", "marketo.org", "hubspotemail.net", "zendesk.com", "intercom-mail.com"]);

/** Adds one message's sender to the map (pure; shared by every provider). */
export function addSender(out: Senders, from: string, subject: string, at: number) {
  const addr = /<([^>]+)>/.exec(from)?.[1] ?? from;
  const domain = registrableDomain(addr.split("@")[1]?.trim() ?? "");
  if (!domain || SKIP.has(domain)) return;
  const cur = out.get(domain) ?? { last: 0, subjects: [] };
  cur.last = Math.max(cur.last, at);
  if (cur.subjects.length < 3) cur.subjects.push(subject.slice(0, 120));
  out.set(domain, cur);
}

