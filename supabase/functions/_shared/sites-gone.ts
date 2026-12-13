// Saving site checks on accounts, and removing an account whose site is gone (functions only).
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { checkSite, type SiteCheck } from "./sitecheck.ts";
import { logEvent } from "./events.ts";
import { notify } from "./notify.ts";

interface Acc { id: string; user_id: string; site_name: string; domain: string; url: string | null; status: string; site_down_since: string | null }

const CLOSED = ["done", "deactivated", "ignored", "site_gone"];

/** Checks the account's site, saves the result, and tells the user when it turns out to be gone. */
export async function checkAccountSite(admin: SupabaseClient, acc: Acc): Promise<SiteCheck> {
  const c = await checkSite(acc.domain, acc.url, acc.site_down_since);
  const patch: Record<string, unknown> = {
    site_check: c, site_checked_at: c.at, site_check_due: false,
    site_down_since: c.verdict === "up" ? null : (acc.site_down_since ?? c.at),
  };
  // "gone" is reported, not acted on: removing the account and its password is the user's click
  const newlyGone = c.verdict === "gone" && !CLOSED.includes(acc.status) && acc.status !== "not_possible";
  if (newlyGone) {
    patch.status = "not_possible";
    patch.status_reason = `Site gone: ${c.reason}`;
  }
  await admin.from("accounts").update(patch).eq("id", acc.id);
  if (newlyGone) {
    await logEvent(admin, acc.user_id, acc.id, "site_gone", `${acc.site_name} looks gone: ${c.reason}`);
    await notify(admin, acc.user_id, {
      kind: "site_gone",
      title: `${acc.site_name} no longer exists`,
      body: `${c.reason} Open it in BEraced to remove it from your list.`,
      link: `/accounts/${acc.id}`,
    });
  } else if (c.verdict !== "up") {
    await logEvent(admin, acc.user_id, acc.id, "site_check", `Site check: ${c.reason}`);
  }
  return c;
}

/**
 * The user confirmed the site is gone: BEraced forgets the saved password and closes the account.
 * The row stays (status site_gone) so a later import doesn't bring it back as new.
 */
export async function forgetGoneSite(admin: SupabaseClient, userId: string, accountId: string): Promise<void> {
  const { data: acc } = await admin.from("accounts").select("id, site_name").eq("id", accountId).eq("user_id", userId).maybeSingle();
  if (!acc) throw new Error("Account not found");
  await admin.from("credentials").delete().eq("account_id", accountId).eq("user_id", userId);
  await admin.from("accounts").update({
    status: "site_gone", has_password: false, compromised: false, compromised_count: 0, weak: false, strength: null,
    done_at: new Date().toISOString(), status_reason: "Removed from your list. BEraced deleted its saved password.",
  }).eq("id", accountId);
  await admin.rpc("refresh_reuse", { p_user: userId });
  await logEvent(admin, userId, accountId, "site_forgotten", `Removed ${acc.site_name} from your list, and deleted its saved password from BEraced`);
}

/** Clears every account on the user's list whose site is gone (the Today screen's one click). */
export async function forgetAllGoneSites(admin: SupabaseClient, userId: string): Promise<number> {
  const { data: rows, error } = await admin.from("accounts").select("id, site_name").eq("user_id", userId)
    .not("status", "in", `(${CLOSED.join(",")})`).eq("site_check->>verdict", "gone").limit(5000);
  if (error) throw error;
  const ids = (rows ?? []).map((r) => r.id);
  if (!ids.length) return 0;
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    await admin.from("credentials").delete().eq("user_id", userId).in("account_id", part);
    await admin.from("accounts").update({
      status: "site_gone", has_password: false, compromised: false, compromised_count: 0, weak: false, strength: null,
      done_at: new Date().toISOString(), status_reason: "Removed from your list. BEraced deleted its saved password.",
    }).eq("user_id", userId).in("id", part);
  }
  await admin.rpc("refresh_reuse", { p_user: userId });
  await logEvent(admin, userId, null, "site_forgotten", `Cleared ${ids.length} dead site${ids.length === 1 ? "" : "s"} from your list, and deleted their saved passwords from BEraced`);
  return ids.length;
}
