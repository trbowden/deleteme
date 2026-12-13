// The clean-up plan (Tim, 2026-12-13): every account goes in one group by its worst problem, the
// "% cleaned up" measure, and the few next steps BEraced asks of the user. Used by the Today screen,
// the "Fix 5 today" walk-through and the weekly email. Pure TypeScript, shared by the website and functions.
import { isSensitiveSite } from "./sensitive.ts";

export type Group = "done" | "gone" | "fix_now" | "close" | "tidy" | "clean";

export interface CleanAccount {
  id: string;
  site_name: string;
  domain: string;
  username: string;
  status: string;
  chosen_action: string;
  compromised: boolean;
  reused_count: number;
  weak: boolean;
  breaches: string[] | null;
  last_used_at: string | null;
  in_use: "yes" | "no" | "unsure" | null;
  site_check: { verdict: string; moved_to?: string } | null;
  sign_in_check: { signed_in: boolean; problem: string } | null;
  found_in_mail_at?: string | null;
  created_at?: string;
}

export const GROUPS: Record<Exclude<Group, "done" | "clean">, { title: string; help: string }> = {
  fix_now: { title: "Fix now", help: "Leaked passwords on accounts you still use. Change these first." },
  close: { title: "Close if you don't need it", help: "Accounts you don't use any more. Closing them removes the risk for good." },
  tidy: { title: "Tidy up over time", help: "Reused or easy-to-guess passwords. Give each its own strong password when you can." },
  gone: { title: "Nothing to do", help: "These sites no longer exist. Clear them from your list in one click." },
};

const FINISHED = ["done", "deactivated", "ignored", "site_gone", "request_sent"];
const YEAR = 365 * 86400000;

/** Accounts that matter most when they leak: email, money, shopping with saved cards, phone and cloud. */
const IMPORTANT = /(^|\.)(google|gmail|apple|icloud|microsoft|live|outlook|hotmail|yahoo|aol|proton|amazon|ebay|walmart|target|costco|bestbuy|paypal|venmo|facebook|instagram|whatsapp|x|twitter|linkedin|dropbox|att|verizon|t-mobile|tmobile|comcast|xfinity|spectrum|netflix|uber|lyft|airbnb|booking|expedia)\.[a-z.]+$/i;
export const important = (a: { domain: string; site_name: string }) => isSensitiveSite(a.domain, a.site_name) || IMPORTANT.test(a.domain);

const unused = (a: CleanAccount, now: number) => a.in_use === "no" || (a.in_use !== "yes" && a.last_used_at != null && now - new Date(a.last_used_at).getTime() > 2 * YEAR);

/** The one group an account belongs to, by its worst problem. */
export function groupOf(a: CleanAccount, now = Date.now()): Group {
  if (FINISHED.includes(a.status)) return "done";
  const v = a.site_check?.verdict;
  if (v === "gone") return "gone";
  if (a.sign_in_check?.problem === "no_account") return "close"; // nothing there: remove it from the list
  if (v === "abandoned" || v === "insecure") return "close";
  if (unused(a, now)) return "close";
  if (a.chosen_action === "ignore") return "done";
  if (a.compromised || (a.breaches?.length ?? 0) > 0) return "fix_now";
  if (a.reused_count > 0 || a.weak) return "tidy";
  return "clean";
}

export interface Progress {
  total: number;
  pct: number;          // % cleaned up
  counts: Record<Group, number>;
  closed: number;       // closed or deleted by BEraced or the user
  cleared: number;      // dead sites taken off the list
}

/** "% cleaned up": accounts that are closed, cleared or have nothing wrong, out of all of them. */
export function progress(list: CleanAccount[], now = Date.now()): Progress {
  const counts: Record<Group, number> = { done: 0, gone: 0, fix_now: 0, close: 0, tidy: 0, clean: 0 };
  for (const a of list) counts[groupOf(a, now)]++;
  const good = counts.done + counts.clean;
  return {
    total: list.length,
    pct: list.length ? Math.floor((100 * good) / list.length) : 0,
    counts,
    closed: list.filter((a) => ["done", "deactivated", "request_sent"].includes(a.status)).length,
    cleared: list.filter((a) => a.status === "site_gone").length,
  };
}

export type StepKind = "clear_gone" | "fix" | "new" | "close" | "tidy" | "ask";
export interface NextStep { kind: StepKind; id?: string; title: string; why: string; count?: number }

const WEEK = 7 * 86400000;

/**
 * The accounts to work through, most urgent first: leaked passwords on important accounts, accounts
 * found in email this week, then other leaks, accounts to close, and reused or weak passwords.
 */
export function queue(list: CleanAccount[], now = Date.now()): CleanAccount[] {
  const score = (a: CleanAccount) => {
    const g = groupOf(a, now);
    const fresh = a.found_in_mail_at && now - new Date(a.found_in_mail_at).getTime() < WEEK && a.in_use == null;
    if (g === "fix_now") return (important(a) ? 0 : 20) + (a.compromised ? 0 : 5);
    if (fresh) return 10;
    if (g === "close") return 30 + (a.sign_in_check?.problem === "no_account" ? 0 : 1);
    if (g === "tidy") return (important(a) ? 40 : 50) + (a.reused_count > 0 ? 0 : 1);
    return 99;
  };
  return list.filter((a) => score(a) < 99).sort((a, b) => score(a) - score(b) || a.site_name.localeCompare(b.site_name));
}

/** What one account needs, in a sentence. */
export function why(a: CleanAccount, now = Date.now()): string {
  const g = groupOf(a, now);
  const v = a.site_check?.verdict;
  if (a.found_in_mail_at && now - new Date(a.found_in_mail_at).getTime() < WEEK && a.in_use == null) return "BEraced found this new account in your email this week. Keep it or close it?";
  if (a.sign_in_check?.problem === "no_account") return "The site says there's no account with your sign-in. Remove it from your list.";
  if (v === "abandoned") return "Nobody seems to look after this site any more. Close the account or remove it from your list.";
  if (v === "insecure") return "The site doesn't protect what you type. Don't sign in; ask the company to delete your data or remove it from your list.";
  if (g === "close") return a.in_use === "no" ? "You don't use it any more. Close it so it can't leak." : "You haven't used it in over two years. An account you don't use is only a risk.";
  if (a.compromised) return "Its password has leaked online. Anyone could sign in with it. Change it now.";
  if (g === "fix_now") return "The site had a data breach. Change the password to be safe.";
  if (a.reused_count > 0) return `It shares its password with ${a.reused_count} other account${a.reused_count === 1 ? "" : "s"}, so one leak opens them all.`;
  if (a.weak) return "Its password is easy to guess.";
  return "Nothing to do.";
}

/** At most `max` next steps for the Today screen and the weekly email. */
export function nextSteps(list: CleanAccount[], max = 3, now = Date.now()): NextStep[] {
  const out: NextStep[] = [];
  const gone = list.filter((a) => groupOf(a, now) === "gone").length;
  if (gone) out.push({ kind: "clear_gone", title: `Clear ${gone} dead site${gone === 1 ? "" : "s"}`, why: "They no longer exist. One click takes them off your list and deletes their saved passwords.", count: gone });
  for (const a of queue(list, now)) {
    if (out.length >= max) break;
    const g = groupOf(a, now);
    const fresh = a.found_in_mail_at && now - new Date(a.found_in_mail_at).getTime() < WEEK && a.in_use == null;
    const kind: StepKind = fresh ? "new" : g === "fix_now" ? "fix" : g === "close" ? "close" : "tidy";
    const verb = kind === "fix" ? "Change the password for" : kind === "close" ? "Close" : kind === "new" ? "Keep or close" : "Give a new password to";
    out.push({ kind, id: a.id, title: `${verb} ${a.site_name}`, why: why(a, now) });
  }
  return out.slice(0, max);
}

/** A strong password to paste into the site: 20 characters from an unambiguous set. */
export function strongPassword(rand: (n: number) => Uint32Array = (n) => crypto.getRandomValues(new Uint32Array(n))): string {
  const sets = ["abcdefghijkmnpqrstuvwxyz", "ABCDEFGHJKLMNPQRSTUVWXYZ", "23456789", "!@#$%*-_+?"];
  const all = sets.join("");
  const r = rand(40);
  const chars = sets.map((s, i) => s[r[i] % s.length]);
  for (let i = 4; i < 20; i++) chars.push(all[r[i] % all.length]);
  // shuffle so the forced characters aren't always first
  for (let i = chars.length - 1; i > 0; i--) {
    const j = r[20 + i] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

/** The site's change-password page: the one BEraced found, else the standard address every browser knows. */
export const changePasswordUrl = (domain: string, known?: string | null) => known || `https://${domain}/.well-known/change-password`;
