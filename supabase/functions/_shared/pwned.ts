// Pwned Passwords (k-anonymity): only the first 5 hex characters of the SHA-1 leave the server.
// https://haveibeenpwned.com/API/v3#PwnedPasswords  (free, no key, no rate limit)
import { sha1Hex } from "./vault.ts";

const UA = "DeleteMe-account-security";

const cache = new Map<string, Map<string, number>>();

async function range(prefix: string): Promise<Map<string, number>> {
  const hit = cache.get(prefix);
  if (hit) return hit;
  const res = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
    headers: { "Add-Padding": "true", "User-Agent": UA },
  });
  if (!res.ok) throw new Error(`Pwned Passwords answered ${res.status}`);
  const out = new Map<string, number>();
  for (const line of (await res.text()).split("\n")) {
    const [suffix, count] = line.trim().split(":");
    const n = Number(count);
    if (suffix && n > 0) out.set(suffix.toUpperCase(), n); // padded rows have count 0
  }
  cache.set(prefix, out);
  return out;
}

/** Times this password appears in known breaches (0 = not found). */
export async function pwnedCount(password: string): Promise<number> {
  if (!password) return 0;
  const h = await sha1Hex(password);
  return (await range(h.slice(0, 5))).get(h.slice(5)) ?? 0;
}

/** HIBP breaches for an email address, with the user's own key. 404 = none. */
export async function hibpBreaches(email: string, apiKey: string): Promise<
  { Name: string; Title: string; Domain: string; BreachDate: string; DataClasses: string[] }[]
> {
  const res = await fetch(
    `https://haveibeenpwned.com/api/v3/breachedaccount/${encodeURIComponent(email)}?truncateResponse=false`,
    { headers: { "hibp-api-key": apiKey, "User-Agent": UA } },
  );
  if (res.status === 404) return [];
  if (res.status === 401) throw new Error("Your Have I Been Pwned key was refused. Check it in Settings.");
  if (res.status === 429) {
    const wait = Number(res.headers.get("retry-after") ?? "6");
    await new Promise((r) => setTimeout(r, Math.min(wait, 30) * 1000));
    return hibpBreaches(email, apiKey);
  }
  if (!res.ok) throw new Error(`Have I Been Pwned answered ${res.status}`);
  return await res.json();
}
