// Site helpers shared by the website and the functions (pure TypeScript).

// Common multi-part public suffixes; enough to group logins by site without a full PSL.
const MULTI = new Set([
  "co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk", "ltd.uk", "plc.uk", "com.au", "net.au", "org.au", "edu.au",
  "co.nz", "org.nz", "co.jp", "ne.jp", "or.jp", "com.br", "com.mx", "com.ar", "com.cn", "com.hk", "com.sg",
  "com.tr", "co.in", "co.za", "co.kr", "com.tw", "com.my", "co.id", "com.ph", "com.vn", "co.il", "com.ua",
]);

/** "https://accounts.example.co.uk/login" -> "example.co.uk"; "android://...@com.spotify.music/" -> "android:com.spotify.music". */
export function registrableDomain(input: string): string {
  const s = (input || "").trim();
  const android = /^android:\/\/[^@]*@([a-z0-9_.]+)\/?/i.exec(s);
  if (android) return `android:${android[1].toLowerCase()}`;
  let host = s;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`).hostname;
  } catch {
    host = s.split("/")[0];
  }
  host = host.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || !host.includes(".")) return host;
  const parts = host.split(".");
  const last2 = parts.slice(-2).join(".");
  if (MULTI.has(last2) && parts.length >= 3) return parts.slice(-3).join(".");
  return last2;
}

/** A readable site name from a domain: "dropbox.com" -> "Dropbox". */
export function siteNameFor(domain: string, csvName?: string | null): string {
  const name = (csvName || "").trim();
  if (name && !/^https?:|\//.test(name) && name.toLowerCase() !== domain) return name;
  if (domain.startsWith("android:")) {
    const parts = domain.slice(8).split(".");
    const pick = parts.length > 1 ? parts[parts.length - 1] === "android" ? parts[parts.length - 2] : parts[1] : parts[0];
    return pick.charAt(0).toUpperCase() + pick.slice(1) + " (app)";
  }
  const base = domain.split(".")[0];
  return base.charAt(0).toUpperCase() + base.slice(1);
}

export function maskUsername(u: string): string {
  if (!u) return "";
  const at = u.indexOf("@");
  if (at > 0) {
    const name = u.slice(0, at);
    return `${name.slice(0, 2)}${"•".repeat(Math.max(1, Math.min(5, name.length - 2)))}${u.slice(at)}`;
  }
  return u.length <= 3 ? u : `${u.slice(0, 2)}${"•".repeat(Math.min(5, u.length - 2))}`;
}
