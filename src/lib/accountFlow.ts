/**
 * The account page's guided flow: what BEraced found, one recommended next step, and the few
 * other choices that make sense for this account. Pure functions so they can be tested.
 */

export type Verdict = "up" | "down" | "gone" | "abandoned" | "moved" | "insecure";
export type Choice = "check" | "delete" | "remove_data" | "keep_secure" | "privacy" | "remove" | "ignore" | "open_moved" | "wait";

export interface FlowAccount {
  status: string;
  chosen_action: string;
  compromised: boolean;
  reused_count: number;
  weak: boolean;
  breaches: string[] | null;
  has_password: boolean;
  last_used_at: string | null;
  site_check: { verdict: Verdict; moved_to?: string } | null;
  sign_in_check?: SignInCheck | null;
}

export type Ability = "yes" | "no" | "unknown";
/** What the robot found when it signed in (accounts.sign_in_check). */
export interface SignInCheck {
  at: string;
  domain: string;
  signed_in: boolean;
  problem: "none" | "password_refused" | "no_account" | "needs_code" | "captcha" | "blocked" | "no_form" | "unclear" | "unreachable" | "other_domain" | "other";
  can_delete: Ability;
  can_remove_data: Ability;
  can_change_password: Ability;
  can_export: Ability;
  two_step: "on" | "off" | "unknown";
  delete_page: string;
  summary: string;
  failed?: boolean;
  teach?: boolean;               // BEraced couldn't find the way in: the user can show it once
  how?: "built-in" | "taught";   // how the check signed in (older checks used Claude)
  close?: CloseWays;             // a way to close found on the site's public pages (2026-12-13)
}

/** What the robot found on the site's public help and privacy pages. */
export interface CloseWays { help_page: string; privacy_form: string; privacy_email: string; privacy_url: string; change_password: string }

/** canCheck: BEraced may sign in by itself here (assistant available and a password saved). */
export interface FlowOpts { canCheck: boolean }

export const CHOICES: Record<Choice, { label: string; help: string }> = {
  check: { label: "Let BEraced sign in and check", help: "The robot signs in by itself and finds out what it can do for you here. It changes nothing." },
  delete: { label: "Delete the account", help: "Close it for good, after saving anything you want to keep." },
  remove_data: { label: "Remove my personal data", help: "Keep the account, but take off your address, phone, cards and birthday." },
  keep_secure: { label: "Keep it and make it safe", help: "Change the password and turn on two-step sign-in." },
  privacy: { label: "Ask the company to delete my data", help: "A privacy law request, for sites with no delete option or that you can't sign in to." },
  remove: { label: "Remove it from my list", help: "BEraced deletes its saved password and stops reminding you about it." },
  ignore: { label: "Leave it as it is", help: "Stop warning me about this account." },
  open_moved: { label: "Check the new site", help: "See whether your account moved with it." },
  wait: { label: "Wait for BEraced to check again", help: "Nothing to do now." },
};

/** Accounts that need nothing more (the page shows the outcome and lets you change your mind). */
export const FINISHED = ["done", "deactivated", "ignored", "site_gone"];

const YEAR = 365 * 86400000;

const ROBOT: Choice[] = ["delete", "remove_data", "keep_secure", "privacy", "ignore"];

/** Whether the robot can work on this site: it answers, or it moved and the robot follows it. */
const reachable = (acc: FlowAccount) => !acc.site_check || ["up", "moved"].includes(acc.site_check.verdict);
const signedIn = (acc: FlowAccount) => Boolean(acc.sign_in_check?.signed_in);

/** The choices that make sense for this account, the recommended one first. */
export function choicesFor(acc: FlowAccount, opts: FlowOpts = { canCheck: false }): Choice[] {
  const v = acc.site_check?.verdict;
  const rec = recommend(acc, Date.now(), opts).choice;
  let list: Choice[];
  switch (v) {
    case "gone": list = ["remove", "ignore"]; break;
    case "abandoned": list = ["remove", "privacy", "ignore"]; break;
    case "insecure": list = ["privacy", "remove", "ignore"]; break;
    case "down": list = ["wait", "ignore"]; break;
    case "moved":
      // once the robot has signed in at the new address, everything it can do there is on offer
      list = signedIn(acc) ? [...ROBOT, "remove"] : ["open_moved", "privacy", "remove", "ignore"];
      break;
    default:
      list = acc.sign_in_check?.problem === "no_account" ? ["remove", ...ROBOT] : [...ROBOT];
  }
  if (opts.canCheck && reachable(acc)) list.push("check");
  return [rec, ...list.filter((c) => c !== rec)];
}

/** One recommendation, and why, in plain words. */
export function recommend(acc: FlowAccount, now = Date.now(), opts: FlowOpts = { canCheck: false }): { choice: Choice; why: string; mine: boolean } {
  const v = acc.site_check?.verdict;
  switch (v) {
    case "gone": return { choice: "remove", why: "The site no longer exists, so there's nothing left to sign in to or delete.", mine: false };
    case "abandoned": return { choice: "remove", why: "Nobody seems to look after this site any more. If you're worried about what it still holds, ask the company to delete your data first.", mine: false };
    case "insecure": return { choice: "privacy", why: "The site doesn't protect what you type, so don't sign in there. A privacy request asks the company to delete your data without signing in.", mine: false };
    case "down": return { choice: "wait", why: "The site isn't answering right now. BEraced checks again tomorrow and tells you if it's gone.", mine: false };
  }
  const c = acc.sign_in_check;
  // first find out what the robot can do here: that decides everything else
  if (!c && opts.canCheck && reachable(acc)) {
    return { choice: "check", why: v === "moved"
      ? `The site now lives at ${acc.site_check?.moved_to}. BEraced signs in there by itself, with your saved password, to see whether your account moved and what it can do. It changes nothing.`
      : "BEraced signs in by itself and finds out what it can do for you here: delete the account, remove your data or change the password. It changes nothing.", mine: false };
  }
  if (c?.problem === "no_account") return { choice: "remove", why: `BEraced found no account with your sign-in on ${c.domain}. Remove it from your list.`, mine: false };
  if (c && !c.signed_in && c.problem === "password_refused") return { choice: "privacy", why: `${c.domain} refused the saved password. If you changed it, import your passwords again. If not, ask the company to delete your data.`, mine: false };
  if (v === "moved" && !signedIn(acc)) return { choice: "open_moved", why: "Sign in on the new site to see whether your account is still there, then come back here.", mine: false };

  if (["delete", "remove_data", "keep_secure"].includes(acc.chosen_action)) {
    return { choice: acc.chosen_action as Choice, why: "You chose this.", mine: true };
  }
  const unused = acc.last_used_at ? now - new Date(acc.last_used_at).getTime() > 2 * YEAR : false;
  const noDelete = c?.can_delete === "no";
  const del = (why: string) => noDelete
    ? { choice: "privacy" as Choice, why: `${why} The site has no delete option, so ask the company to delete it.`, mine: false }
    : { choice: "delete" as Choice, why, mine: false };
  if (acc.compromised && unused) return del("Its password has leaked and you haven't used it in over two years. Closing it removes the risk.");
  if (unused) return del("You haven't used it in over two years. An account you don't use is only a risk.");
  if (acc.compromised) return { choice: "keep_secure", why: "Its password has leaked. If you still use the account, change the password now. If you don't, delete it instead.", mine: false };
  if (acc.reused_count > 0) return { choice: "keep_secure", why: "It shares a password with other accounts, so one leak opens them all. Give it its own password.", mine: false };
  if (acc.breaches?.length) return { choice: "keep_secure", why: "The site had a data breach. Change the password and check what it holds about you.", mine: false };
  if (acc.weak) return { choice: "keep_secure", why: "Its password is easy to guess. Give it a strong one.", mine: false };
  if (c?.signed_in && c.two_step === "off") return { choice: "keep_secure", why: "Two-step sign-in is off. Turning it on stops anyone who gets the password.", mine: false };
  return { choice: "keep_secure", why: "We found no problems. Keep it, or delete it if you no longer need it.", mine: false };
}

/** Plain words for a robot error, including ones saved before the runner wrote friendly messages. */
export function plainError(raw: string | null | undefined): string {
  const e = raw ?? "";
  if (/ERR_NAME_NOT_RESOLVED|ENOTFOUND|ERR_CONNECTION|ERR_ADDRESS|ECONNRE|ERR_BLOCKED|ERR_SSL|ERR_CERT|couldn't reach|could not reach/i.test(e)) return "BEraced couldn't reach the site.";
  if (/timeout|timed out/i.test(e)) return "The site took too long to answer.";
  if (/stopped without finishing/i.test(e)) return "The robot stopped before it finished.";
  if (/stopped by you|you stopped/i.test(e)) return "You stopped the run.";
  return e.replace(/^Error:\s*/, "").replace(/\s+at\s+.*$/s, "").slice(0, 200) || "It didn't finish.";
}
