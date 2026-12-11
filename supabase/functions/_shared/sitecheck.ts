// Does a site still exist? Checked from BEraced's servers (a different network from the robot's
// browser), with DNS over HTTPS and the Internet Archive's last snapshot as extra evidence.
// siteVerdict() is pure (tested); checkSite() does the network calls (functions only).
import { registrableDomain } from "./sites.ts";

export interface WebTry { url: string; ok: boolean; status?: number; error?: string; final_url?: string; parked?: boolean }

export type Verdict = "up" | "down" | "gone" | "abandoned" | "moved" | "insecure";

export interface SiteCheck {
  at: string;                         // ISO time of this check
  dns: "ok" | "none" | "unknown";     // "none" = the name has no address records at all
  web: WebTry[];
  archive_last: string | null;        // last Internet Archive snapshot, YYYY-MM-DD
  verdict: Verdict;
  reason: string;                     // plain sentences for the user: what BEraced found
  moved_to?: string;                  // for "moved": the domain the site now sends visitors to
}

const DAY = 86400000;

/**
 * In order:
 *   gone:      the name no longer exists; it's a parked or for-sale page; or nothing answers, now
 *              and on a check 20+ hours earlier, or now with nothing archived in the last year.
 *   down:      nothing answers, first time (checked again the next day).
 *   moved:     the site sends visitors to a different domain.
 *   abandoned: it answers, but the Internet Archive hasn't seen it for 3 years.
 *   insecure:  it only answers without encryption (http), so a password would travel in the clear.
 *   up:        it answers normally. A 403 or 404 still counts: the server is there, it may block robots.
 */
export function siteVerdict(
  i: { domain?: string; dns: SiteCheck["dns"]; web: WebTry[]; archive_last: string | null; down_since: string | null },
  now = new Date(),
): { verdict: Verdict; reason: string; moved_to?: string } {
  if (i.dns === "none") return { verdict: "gone", reason: "The site's address no longer exists on the internet." };
  const answered = i.web.filter((w) => w.ok || (w.status !== undefined && w.status < 500));
  // no archive date (never archived, or the archive didn't answer) proves nothing either way
  const yearsSince = i.archive_last ? (now.getTime() - new Date(i.archive_last).getTime()) / (365 * DAY) : 0;
  const lastSeen = i.archive_last ? ` It was last seen working in ${monthYear(i.archive_last)}.` : "";
  if (!answered.length) {
    const downDays = i.down_since ? (now.getTime() - new Date(i.down_since).getTime()) / DAY : 0;
    if (downDays >= 20 / 24) return { verdict: "gone", reason: `The site hasn't answered since ${monthDay(i.down_since!)}, and still doesn't.${lastSeen}` };
    if (yearsSince > 1) return { verdict: "gone", reason: `The site doesn't answer, and it hasn't been seen working in over a year.${lastSeen}` };
    return { verdict: "down", reason: "The site isn't answering right now. That can be temporary, so BEraced will check again tomorrow." };
  }
  if (answered.some((w) => w.parked)) return { verdict: "gone", reason: "The address now shows a \"domain for sale\" or parked page. The site your account was on is gone." };
  const home = i.domain ? registrableDomain(i.domain) : null;
  const elsewhere = answered.map((w) => (w.final_url ? hostDomain(w.final_url) : null)).find((d) => d && home && d !== home);
  if (elsewhere && answered.every((w) => !w.final_url || hostDomain(w.final_url) !== home)) {
    return { verdict: "moved", moved_to: elsewhere, reason: `The site now sends visitors to ${elsewhere}. It was probably merged into another site or bought, and your account may have moved with it.` };
  }
  const secure = answered.some((w) => w.url.startsWith("https:"));
  if (yearsSince > 3) {
    return { verdict: "abandoned", reason: `The site still loads, but it looks abandoned.${lastSeen}${secure ? "" : " It also doesn't use encryption, so anything typed there can be read by others."}` };
  }
  if (!secure) return { verdict: "insecure", reason: "The site only works without encryption, so a password typed there can be read by others. Sites like this are usually unmaintained." };
  return { verdict: "up", reason: "The site is working." };
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function monthYear(d: string): string { return `${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`; }
function monthDay(iso: string): string { return `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}`; }
function hostDomain(url: string): string | null {
  try { return registrableDomain(new URL(url).hostname); } catch { return null; }
}

/** Words that mark a parked or for-sale domain page. */
export function looksParked(html: string): boolean {
  return /(this domain|the domain [a-z0-9.-]+) (is|may be) for sale|buy this domain|domain (is )?parked|parkingcrew|sedoparking|dan\.com\/buy|afternic|hugedomains|bodis\.com|godaddy\.com\/domain-?for-?sale|domain has expired|domain name has expired/i.test(html);
}

/** Network errors that mean "nobody home", as opposed to a page that loaded but failed. */
export function isNetworkError(message: string): boolean {
  return /ERR_(CONNECTION_(RESET|CLOSED|REFUSED|TIMED_OUT|FAILED)|NAME_NOT_RESOLVED|ADDRESS_UNREACHABLE|EMPTY_RESPONSE|BLOCKED_BY_CLIENT|TIMED_OUT|SSL_PROTOCOL_ERROR)|didn't answer|took too long to load/.test(message);
}

async function tryGet(url: string): Promise<WebTry> {
  try {
    const res = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(12_000),
      headers: { "User-Agent": "Mozilla/5.0 (compatible; BEraced site check; +https://beraced.com)" },
    });
    // a little of the page, only to spot "domain for sale" pages (nothing is stored)
    let parked = false;
    if (res.ok && (res.headers.get("content-type") ?? "").includes("html")) {
      const reader = res.body?.getReader();
      let text = "";
      while (reader && text.length < 60_000) {
        const { done, value } = await reader.read();
        if (done) break;
        text += new TextDecoder().decode(value);
      }
      await reader?.cancel();
      parked = looksParked(text);
    } else {
      await res.body?.cancel();
    }
    return { url, ok: res.ok, status: res.status, final_url: res.url || url, parked };
  } catch (e) {
    return { url, ok: false, error: (e as Error).message.slice(0, 160) };
  }
}

async function dnsState(host: string): Promise<SiteCheck["dns"]> {
  try {
    const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=A`, {
      headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(8_000),
    });
    const j = await res.json() as { Status: number; Answer?: unknown[] };
    if (j.Status === 3) return "none";                      // NXDOMAIN
    if (j.Status === 0 && !(j.Answer?.length)) {
      const aaaa = await (await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=AAAA`, {
        headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(8_000),
      })).json() as { Answer?: unknown[] };
      return aaaa.Answer?.length ? "ok" : "none";
    }
    return j.Status === 0 ? "ok" : "unknown";
  } catch {
    return "unknown";
  }
}

async function archiveLast(domain: string): Promise<string | null> {
  try {
    const ts = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const res = await fetch(`https://archive.org/wayback/available?url=${encodeURIComponent(domain)}&timestamp=${ts}`, { signal: AbortSignal.timeout(10_000) });
    const j = await res.json() as { archived_snapshots?: { closest?: { timestamp?: string } } };
    const t = j.archived_snapshots?.closest?.timestamp;
    return t ? `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}` : null;
  } catch {
    return null;
  }
}

/** Checks one site. domain = registrable domain; url = the saved sign-in address, if any. */
export async function checkSite(domain: string, url: string | null, downSince: string | null): Promise<SiteCheck> {
  let host = domain;
  try {
    if (url) host = new URL(url).hostname || domain;
  } catch { /* keep the domain */ }
  const hosts = [...new Set([host, domain, `www.${domain}`])];
  const dns = (await Promise.all(hosts.map(dnsState))).reduce<SiteCheck["dns"]>((a, b) => (a === "ok" || b === "ok" ? "ok" : a === "unknown" || b === "unknown" ? "unknown" : "none"), "none");
  const web: WebTry[] = dns === "none" ? [] : await Promise.all(hosts.flatMap((h) => [tryGet(`https://${h}/`), tryGet(`http://${h}/`)]));
  const archive_last = await archiveLast(domain);
  const v = siteVerdict({ domain, dns, web, archive_last, down_since: downSince });
  return { at: new Date().toISOString(), dns, web, archive_last, ...v };
}
