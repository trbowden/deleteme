// Recipe step format (stored in public.recipes.steps as JSON).
// Values may use {{username}}, {{password}}, {{new_password}}. Passwords are only typed
// into pages on the account's own domain (allowed_domain), never elsewhere.
export type Step =
  | { goto: string; label?: string }
  | { fill: string; value: string; label?: string }
  | { click: string; label?: string; optional?: boolean }
  | { wait_for: string; timeout_ms?: number; label?: string }
  | { expect_url: string; label?: string } // regex the URL must match
  | { pause_if: { mfa?: string[]; captcha?: string[] }; label?: string } // selectors that mean "the user must act"
  | { final_ok: string } // stop and wait for the user's OK before the irreversible click that follows
  | { screenshot: string }
  | { done_if: string; outcome?: "done" | "deactivated"; label?: string }; // selector or text proving success

export interface Job {
  action: string;
  site: { name: string; domain: string; url: string | null };
  allowed_domain: string;
  username: string;
  password: string;
  new_password?: string;
  steps: Step[];
  unattended_final_ok: boolean;
}

export function fillValue(v: string, job: Job): string {
  return v
    .replaceAll("{{username}}", job.username)
    .replaceAll("{{password}}", job.password)
    .replaceAll("{{new_password}}", job.new_password ?? "");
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
  return "Working";
}
