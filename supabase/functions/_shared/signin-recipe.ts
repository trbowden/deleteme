// Checks a sign-in recipe the runner learned or a user taught before it is saved for everyone
// (runner/src/signin.ts). Only sign-in steps, only on the site's own domain, and the only values
// are the {{username}} and {{password}} placeholders. Pure, so the website's tests can run it.

export function sameSite(url: string, allowed: string): boolean {
  try {
    const u = new URL(url);
    const h = u.hostname.toLowerCase();
    return u.protocol === "https:" && (h === allowed || h.endsWith(`.${allowed}`));
  } catch {
    return false;
  }
}

const label = (v: unknown) => (typeof v === "string" ? v.slice(0, 80) : undefined);
const sel = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 300 && !/[<>]/.test(v);

// deno-lint-ignore no-explicit-any
export function signInRecipeSteps(steps: any[], domain: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const s of steps.slice(0, 20)) {
    if (!s || typeof s !== "object") return [];
    if (typeof s.goto === "string") {
      if (!sameSite(s.goto, domain)) return [];
      out.push({ goto: s.goto.slice(0, 500), label: label(s.label) });
    } else if (sel(s.fill)) {
      if (!["{{username}}", "{{password}}"].includes(s.value)) return [];
      out.push({ fill: s.fill, value: s.value, submit: s.submit === true, label: label(s.label) });
    } else if (sel(s.click)) {
      out.push({ click: s.click, optional: s.optional === true, label: label(s.label) });
    } else if (sel(s.wait_for)) {
      out.push({ wait_for: s.wait_for, label: label(s.label) });
    } else if (s.pause_if && Array.isArray(s.pause_if.mfa) && s.pause_if.mfa.every(sel)) {
      out.push({ pause_if: { mfa: s.pause_if.mfa.slice(0, 3) }, label: label(s.label) });
    } else {
      return []; // anything else (a final OK, a done check, other text) doesn't belong in a sign-in recipe
    }
  }
  // useful only if it types the password
  return out.some((s) => s.value === "{{password}}") && "goto" in (out[0] ?? {}) ? out : [];
}

/** Privacy request platforms a site may send its users to (the user opens these, never the robot). */
export const PRIVACY_PLATFORM = /(^|\.)(onetrust\.com|trustarc\.com|truyo\.com|transcend\.io|ketch\.com|osano\.com|securiti\.ai|privacy\.microsoft\.com|wirewheel\.io|datagrail\.io|mineos\.ai|didomi\.io|termly\.io|iubenda\.com)$/i;

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}
