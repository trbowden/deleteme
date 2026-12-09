// Password leak checks, shared by the vault (right after an import) and the jobs tick.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { credentialPurpose, decryptFor, userKeys } from "./vault.ts";
import { pwnedCount } from "./pwned.ts";

/** Leak-checks up to `budgetMs` worth of this user's unchecked passwords. */
export async function checkPasswords(admin: SupabaseClient, userId: string, budgetMs: number, ids?: string[]) {
  const t0 = Date.now();
  const keys = await userKeys(admin, userId);
  let q = admin.from("accounts").select("id").eq("user_id", userId).eq("has_password", true).is("password_checked_at", null).limit(400);
  if (ids?.length) q = admin.from("accounts").select("id").eq("user_id", userId).eq("has_password", true).in("id", ids);
  const { data: todo } = await q;
  let checked = 0;
  let found = 0;
  const newlyCompromised: string[] = [];
  for (const chunk of chunks(todo ?? [], 20)) {
    if (Date.now() - t0 > budgetMs) break;
    const { data: creds } = await admin.from("credentials").select("account_id, password_ciphertext").in("account_id", chunk.map((r) => r.id));
    const { data: before } = await admin.from("accounts").select("id, compromised").in("id", chunk.map((r) => r.id));
    const was = new Map((before ?? []).map((b) => [b.id as string, Boolean(b.compromised)]));
    await Promise.all((creds ?? []).map(async (c) => {
      const pw = await decryptFor(keys, c.password_ciphertext, credentialPurpose(c.account_id));
      const n = await pwnedCount(pw);
      if (n > 0) found++;
      if (n > 0 && !was.get(c.account_id)) newlyCompromised.push(c.account_id);
      await admin.from("accounts").update({ compromised: n > 0, compromised_count: n, password_checked_at: new Date().toISOString() }).eq("id", c.account_id);
      checked++;
    }));
  }
  const { count: remaining } = await admin.from("accounts").select("id", { count: "exact", head: true })
    .eq("user_id", userId).eq("has_password", true).is("password_checked_at", null);
  return { checked, found, remaining: remaining ?? 0, newly_compromised: newlyCompromised };
}

function chunks<T>(a: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n));
  return out;
}

