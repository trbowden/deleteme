// Does a site still exist? Checked from BEraced's servers (a different network from the robot's
// browser), with DNS over HTTPS and the Internet Archive's last snapshot as extra evidence.
// siteVerdict() is pure (tested); checkSite() does the network calls (functions only).

export interface WebTry { url: string; ok: boolean; status?: number; error?: string }

export interface SiteCheck {
  at: string;                         // ISO time of this check
  dns: "ok" | "none" | "unknown";     // "none" = the name has no address records at all
  web: WebTry[];
  archive_last: string | null;        // last Internet Archive snapshot, YYYY-MM-DD
  verdict: "up" | "down" | "gone";
  reason: string;                     // one sentence for the user
}

const DAY = 86400000;

/**
 * up:   any page answered (even 403/404: the server exists, it may just block robots).
 * gone: the name no longer exists; or nothing answered now and it also didn't on a check at
 *       least 20 hours earlier; or nothing answered and the archive has nothing from the last year.
 * down: nothing answered, first time: checked again the next day.
 */
export function siteVerdict(
  i: { dns: SiteCheck["dns"]; web: WebTry[]; archive_last: string | null; down_since: string | null },
  now = new Date(),
): { verdict: SiteCheck["verdict"]; reason: string } {
  if (i.dns === "none") return { verdict: "gone", reason: "The site's address no longer exists on the internet (no DNS records)." };
  if (i.web.some((w) => w.ok || (w.status !== undefined && w.status < 500))) return { verdict: "up", reason: "The site answered, so it still exists." };
  const archived = i.archive_last ? ` The Internet Archive's last copy is from ${i.archive_last}.` : " The Internet Archive has no copy of it.";
  const downDays = i.down_since ? (now.getTime() - new Date(i.down_since).getTime()) / DAY : 0;
  if (downDays >= 20 / 24) {
    return { verdict: "gone", reason: `The site hasn't answered since ${i.down_since!.slice(0, 10)}, checked again today.${archived}` };
  }
  const stale = !i.archive_last || now.getTime() - new Date(i.archive_last).getTime() > 365 * DAY;
  if (stale) return { verdict: "gone", reason: `The site doesn't answer, and nothing of it has been seen in the last year.${archived}` };
  return { verdict: "down", reason: `The site doesn't answer right now.${archived} BEraced will check again tomorrow.` };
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
    await res.body?.cancel();
    return { url, ok: res.ok, status: res.status };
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
  const v = siteVerdict({ dns, web, archive_last, down_since: downSince });
  return { at: new Date().toISOString(), dns, web, archive_last, ...v };
}
