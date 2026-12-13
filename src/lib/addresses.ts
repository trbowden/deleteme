/**
 * Other email addresses found in the user's password list (Tim, 2026-12-12): a password export
 * holds every login the browser remembered, with whatever address was typed on each site, so one
 * Google export shows many of the user's addresses. Each one becomes an email account (source
 * 'found') unless the user already has it or removed it, and the mailbox's own password is
 * pointed out when the list has it (the login on the provider's sign-in site with that address).
 */
export interface LoginRow { id: string; site_name: string; domain: string; username: string; has_password: boolean }
export interface FoundAddress { email: string; accounts: number; mailboxLogin: { id: string; site_name: string } | null }

const EMAIL = /^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/;

/** Sites where a mailbox's own password is used, by the address's domain. */
export function mailboxSites(address: string): string[] {
  const d = address.split("@")[1] ?? "";
  if (/^(gmail|googlemail)\.com$/.test(d)) return ["google.com", "accounts.google.com", "gmail.com", "mail.google.com"];
  if (/^(outlook|hotmail|live|msn)\./.test(d)) return ["live.com", "login.live.com", "microsoft.com", "account.microsoft.com", "outlook.com", "outlook.live.com", "hotmail.com", "microsoftonline.com"];
  if (/^(yahoo|ymail|rocketmail)\./.test(d)) return ["yahoo.com", "login.yahoo.com", "mail.yahoo.com"];
  if (/^(aol|aim)\.com$/.test(d)) return ["aol.com", "login.aol.com", "mail.aol.com"];
  if (/^(icloud|me|mac)\.com$/.test(d)) return ["apple.com", "icloud.com", "appleid.apple.com", "account.apple.com"];
  // a custom domain: its webmail is usually on the domain itself
  return [d, `mail.${d}`, `webmail.${d}`];
}

export function otherAddresses(rows: LoginRow[], known: string[], ignored: string[] = []): FoundAddress[] {
  const skip = new Set([...known, ...ignored].map((a) => a.trim().toLowerCase()));
  const by = new Map<string, FoundAddress>();
  for (const r of rows) {
    const u = (r.username ?? "").trim().toLowerCase();
    if (!EMAIL.test(u) || skip.has(u)) continue;
    const f = by.get(u) ?? { email: u, accounts: 0, mailboxLogin: null };
    f.accounts++;
    if (!f.mailboxLogin && r.has_password && mailboxSites(u).includes(r.domain.toLowerCase())) f.mailboxLogin = { id: r.id, site_name: r.site_name };
    by.set(u, f);
  }
  return [...by.values()].sort((a, b) => b.accounts - a.accounts || a.email.localeCompare(b.email));
}

/** The login on the mailbox's own site, for an address already on the Email accounts page. */
export function mailboxLoginFor(rows: LoginRow[], address: string): { id: string; site_name: string } | null {
  const a = address.trim().toLowerCase();
  const sites = mailboxSites(a);
  const r = rows.find((x) => x.has_password && (x.username ?? "").trim().toLowerCase() === a && sites.includes(x.domain.toLowerCase()));
  return r ? { id: r.id, site_name: r.site_name } : null;
}
