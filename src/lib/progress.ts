/**
 * What BEraced is doing in the background, for the progress view: the round of sign-in checks,
 * site checks and password checks. Pure, so it can be tested.
 */
import type { SignInCheck } from "@/lib/accountFlow";

export interface WorkRow {
  id: string; site_name: string; domain: string; has_password: boolean; password_checked_at: string | null;
  site_check_due: boolean; sign_in_check_due: boolean; sign_in_check: SignInCheck | null; sign_in_checked_at: string | null;
}

export type Outcome = "can_delete" | "signed_in" | "password_refused" | "no_account" | "needs_you" | "failed";

export function outcomeOf(c: SignInCheck): Outcome {
  if (c.failed) return "failed";
  if (c.teach) return "needs_you";
  if (c.signed_in) return c.can_delete === "yes" ? "can_delete" : "signed_in";
  if (c.problem === "password_refused") return "password_refused";
  if (c.problem === "no_account") return "no_account";
  if (c.problem === "needs_code" || c.problem === "captcha") return "needs_you";
  return "failed";
}

export const OUTCOME_WORDS: Record<Outcome, string> = {
  can_delete: "signed in: BEraced can delete it",
  signed_in: "signed in and checked",
  password_refused: "the saved password was refused",
  no_account: "no account found",
  needs_you: "needs you (a code, or show BEraced the way once)",
  failed: "couldn't finish",
};

/** BEraced starts a few checks every five minutes (see jobs/index.ts signInChecks). */
export const CHECKS_PER_TICK = 10;
export const TICK_MINUTES = 5;

export function summarize(rows: WorkRow[], batchAt: string | null, now = Date.now()) {
  const since = batchAt ? new Date(batchAt).getTime() : now - 7 * 86400000;
  const round = rows.filter((r) => r.sign_in_checked_at && new Date(r.sign_in_checked_at).getTime() >= since && r.sign_in_check)
    .sort((a, b) => (b.sign_in_checked_at ?? "").localeCompare(a.sign_in_checked_at ?? ""));
  const queued = rows.filter((r) => r.sign_in_check_due).length;
  const tally: Record<Outcome, number> = { can_delete: 0, signed_in: 0, password_refused: 0, no_account: 0, needs_you: 0, failed: 0 };
  for (const r of round) tally[outcomeOf(r.sign_in_check!)]++;
  const done = round.length;
  // a way to close the account: the settings' delete option, or the site's help page, request form or privacy email
  const closeFound = round.filter((r) => { const c = r.sign_in_check!; return c.can_delete === "yes" || Boolean(c.delete_page || c.close?.help_page || c.close?.privacy_form || c.close?.privacy_email); }).length;
  const total = done + queued;
  const minutesLeft = Math.ceil(queued / CHECKS_PER_TICK) * TICK_MINUTES;
  return {
    queued, done, total, closeFound, pct: total ? Math.round((done / total) * 100) : 0, minutesLeft, tally, recent: round.slice(0, 8),
    sitesQueued: rows.filter((r) => r.site_check_due).length,
    passwordsQueued: rows.filter((r) => r.has_password && !r.password_checked_at).length,
    lastResultAt: round[0]?.sign_in_checked_at ?? null,
  };
}

export function timeLeft(minutes: number): string {
  if (minutes < 60) return `about ${Math.max(5, minutes)} minutes`;
  const h = Math.round(minutes / 60);
  return h === 1 ? "about an hour" : `about ${h} hours`;
}
