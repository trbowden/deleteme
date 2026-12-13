// Recipe step format (stored in public.recipes.steps as JSON).
// Values may use {{username}}, {{password}}, {{new_password}}. Passwords are only typed
// into pages on the account's own domain (allowed_domain), never elsewhere.
export type Step =
  | { goto: string; label?: string }
  | { fill: string; value: string; submit?: boolean; label?: string }
  | { click: string; label?: string; optional?: boolean }
  | { wait_for: string; timeout_ms?: number; label?: string }
  | { expect_url: string; label?: string } // regex the URL must match
  | { pause_if: { mfa?: string[]; captcha?: string[] }; label?: string } // selectors that mean "the user must act"
  | { final_ok: string } // stop and wait for the user's OK before the irreversible click that follows
  | { screenshot: string }
  | { done_if: string; outcome?: "done" | "deactivated"; label?: string } // selector or text proving success
  | { ask_user: "mfa" | "captcha" | "email_link" | "other"; if_text: string; label?: string } // hand over when the page shows if_text
  | { wait_ms: number; label?: string };

/** One action picked by Claude in a Claude-guided run (see supabase/functions/_shared/browser-agent.ts). */
export type AgentAction =
  | { kind: "click"; i: number; selector: string; label: string; needs_ok: boolean }
  | { kind: "type"; i: number; selector: string; value_ref: "username" | "password" | "new_password" | "text"; text?: string; submit: boolean; label: string }
  | { kind: "goto"; url: string; label: string }
  | { kind: "scroll"; direction: "up" | "down"; label: string }
  | { kind: "wait"; seconds: number; label: string }
  | { kind: "ask_user"; reason: "mfa" | "captcha" | "email_link" | "other"; message: string; page_hint: string; label: string }
  | { kind: "done"; outcome: "done" | "deactivated"; confirmation_text: string; label: string }
  | { kind: "give_up"; reason: string; label: string };

export interface Job {
  action: string;
  site: { name: string; domain: string; url: string | null };
  allowed_domain: string;
  username: string;
  password: string;
  new_password?: string;
  steps: Step[];
  mode: "recipe" | "claude" | "builtin" | "teach";
  move_order?: string[];        // built-in check: the toolbox's moves, most successful first
  delete_url?: string | null;   // built-in check: the site's known delete page, if any
  start_url: string;
  unattended_final_ok: boolean;
}

export function fillValue(v: string, job: Job): string {
  return v
    .split("{{username}}").join(job.username)
    .split("{{password}}").join(job.password)
    .split("{{new_password}}").join(job.new_password ?? "");
}

export const usesSecret = (v: string) => v.includes("{{password}}") || v.includes("{{new_password}}");

export function hostAllowed(url: string, allowed: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return h === allowed || h.endsWith(`.${allowed}`);
  } catch {
    return false;
  }
}

export function describeStep(s: Step): string {
  if ("label" in s && s.label) return s.label;
  if ("goto" in s) return `Opening ${s.goto}`;
  if ("fill" in s) return usesSecret(s.value) ? "Entering your password" : "Filling in a field";
  if ("click" in s) return "Clicking a button";
  if ("wait_for" in s) return "Waiting for the page";
  if ("expect_url" in s) return "Checking the page";
  if ("pause_if" in s) return "Checking for a sign-in code or CAPTCHA";
  if ("final_ok" in s) return s.final_ok;
  if ("screenshot" in s) return `Saving evidence: ${s.screenshot}`;
  if ("done_if" in s) return "Checking that it worked";
  if ("ask_user" in s) return "Checking whether the site needs you";
  if ("wait_ms" in s) return "Waiting for the page";
  return "Working";
}
