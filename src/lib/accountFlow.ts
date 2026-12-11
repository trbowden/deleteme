/**
 * The account page's guided flow: what BEraced found, one recommended next step, and the few
 * other choices that make sense for this account. Pure functions so they can be tested.
 */

export type Verdict = "up" | "down" | "gone" | "abandoned" | "moved" | "insecure";
export type Choice = "delete" | "remove_data" | "keep_secure" | "privacy" | "remove" | "ignore" | "open_moved" | "wait";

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
}

export const CHOICES: Record<Choice, { label: string; help: string }> = {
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

/** The choices that make sense for this account, the recommended one first. */
export function choicesFor(acc: FlowAccount): Choice[] {
  const v = acc.site_check?.verdict;
  switch (v) {
    case "gone": return ["remove", "ignore"];
    case "abandoned": return ["remove", "privacy", "ignore"];
    case "insecure": return ["privacy", "remove", "ignore"];
    case "moved": return ["open_moved", "privacy", "remove", "ignore"];
    case "down": return ["wait", "ignore"];
    default: {
      const rec = recommend(acc).choice;
      const all: Choice[] = ["delete", "remove_data", "keep_secure", "privacy", "ignore"];
      return [rec, ...all.filter((c) => c !== rec)];
    }
  }
}

/** One recommendation, and why, in plain words. */
export function recommend(acc: FlowAccount, now = Date.now()): { choice: Choice; why: string; mine: boolean } {
  switch (acc.site_check?.verdict) {
    case "gone": return { choice: "remove", why: "The site no longer exists, so there's nothing left to sign in to or delete.", mine: false };
    case "abandoned": return { choice: "remove", why: "Nobody seems to look after this site any more. If you're worried about what it still holds, ask the company to delete your data first.", mine: false };
    case "insecure": return { choice: "privacy", why: "The site doesn't protect what you type, so don't sign in there. A privacy request asks the company to delete your data without signing in.", mine: false };
    case "moved": return { choice: "open_moved", why: "Sign in on the new site to see whether your account is still there, then come back here.", mine: false };
    case "down": return { choice: "wait", why: "The site isn't answering right now. BEraced checks again tomorrow and tells you if it's gone.", mine: false };
  }
  if (["delete", "remove_data", "keep_secure"].includes(acc.chosen_action)) {
    return { choice: acc.chosen_action as Choice, why: "You chose this.", mine: true };
  }
  const unused = acc.last_used_at ? now - new Date(acc.last_used_at).getTime() > 2 * YEAR : false;
  if (acc.compromised && unused) return { choice: "delete", why: "Its password has leaked and you haven't used it in over two years. Closing it removes the risk.", mine: false };
  if (unused) return { choice: "delete", why: "You haven't used it in over two years. An account you don't use is only a risk.", mine: false };
  if (acc.compromised) return { choice: "keep_secure", why: "Its password has leaked. If you still use the account, change the password now. If you don't, delete it instead.", mine: false };
  if (acc.reused_count > 0) return { choice: "keep_secure", why: "It shares a password with other accounts, so one leak opens them all. Give it its own password.", mine: false };
  if (acc.breaches?.length) return { choice: "keep_secure", why: "The site had a data breach. Change the password and check what it holds about you.", mine: false };
  if (acc.weak) return { choice: "keep_secure", why: "Its password is easy to guess. Give it a strong one.", mine: false };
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
