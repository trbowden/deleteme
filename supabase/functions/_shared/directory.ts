// Deletion directory from JustDeleteMe (MIT licence, https://github.com/jdm-contrib/jdm).
// One row per domain. Rows DeleteMe edited itself (source 'deleteme') are never overwritten.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

const SOURCE = "https://raw.githubusercontent.com/jdm-contrib/jdm/master/_data/sites.json";

interface JdmSite {
  name: string;
  url?: string;
  difficulty?: string;
  notes?: string;
  email?: string;
  email_subject?: string;
  email_body?: string;
  domains?: string[];
}

export async function refreshDirectory(admin: SupabaseClient) {
  const res = await fetch(SOURCE, { headers: { "User-Agent": "DeleteMe-directory" } });
  if (!res.ok) throw new Error(`Directory download failed: ${res.status}`);
  const sites = (await res.json()) as JdmSite[];
  const { data: own } = await admin.from("site_directory").select("domain").eq("source", "deleteme");
  const keep = new Set((own ?? []).map((r) => r.domain));
  const rows = new Map<string, Record<string, unknown>>();
  for (const s of sites) {
    for (const d of s.domains ?? []) {
      const domain = d.toLowerCase().replace(/^www\./, "");
      if (!domain || keep.has(domain)) continue;
      rows.set(domain, {
        domain,
        name: s.name,
        delete_url: s.url ?? null,
        privacy_email: s.email ?? null,
        difficulty: ["easy", "medium", "hard", "limited", "impossible"].includes(s.difficulty ?? "") ? s.difficulty : null,
        notes: s.notes ?? null,
        request_email_subject: s.email_subject ?? null,
        request_email_body: s.email_body ?? null,
        source: "justdeleteme",
        updated_at: new Date().toISOString(),
      });
    }
  }
  const all = [...rows.values()];
  for (let i = 0; i < all.length; i += 500) {
    const { error } = await admin.from("site_directory").upsert(all.slice(i, i + 500), { onConflict: "domain" });
    if (error) throw error;
  }
  return { sites: sites.length, domains: all.length };
}
