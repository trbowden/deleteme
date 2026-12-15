// BEraced's built-in sign-in check (Tim, 2026-12-12): no AI. The runner reads each page with SCAN_JS,
// sorts it with classify(), and works through a toolbox of known moves (MOVES) until it finds the
// sign-in form. The password is submitted at most once; all the trying happens before that.
// When a sign-in works, the moves become a recipe every user of the site gets (learnedSteps()).
// Sites it can't learn are taught by the user once ("Show BEraced once"): RECORD_JS records the
// user's clicks and which kind of field they typed in (never what they typed), and stepsFromRecording()
// turns that into a recipe.
//
// Pure (no browser types), so it can be tested; page code is kept as strings.
import type { Step } from "./recipe";

/** What the runner sees of a page: field selectors and words, never field values. */
export interface PageState {
  url: string;
  user: string | null;       // the email or username box
  pass: string | null;       // the password box
  submit: string | null;     // the button that sends the form
  next: string | null;       // "Next" / "Continue" on an email-first page
  signInLinks: { selector: string; href: string | null; text: string }[];
  cookie: string | null;     // a cookie banner's button (reject or necessary-only first)
  signOut: boolean;          // a visible sign-out link or button
  codeField: boolean;        // a one-time code box
  captcha: boolean;
  errorText: string;         // visible alert and error text, lower case
  bodyText: string;          // the start of the page's visible text, lower case
  links: { href: string; text: string }[];
  frames?: string[];         // addresses of frames on the page
  formText?: string;         // the words around the form's boxes and on its buttons, lower case
  actionText?: string;       // the words on the form's own submit / Next button, lower case
  passCount?: number;        // password boxes in that form (2 or more: sign-up or new password)
  challenge?: boolean;       // a visible puzzle window (shown after sending, even with the form still there)
}

export type PageKind = "captcha" | "needs_code" | "password_refused" | "no_account" | "signed_in" | "password_form" | "email_first" | "other";

const REFUSED = /(incorrect|wrong|invalid|not valid)\b[^.]{0,40}\b(password|credentials|sign.?in|log.?in|details)|password\b[^.]{0,30}\b(incorrect|wrong|invalid|doesn'?t match|did ?n[o']t match|not correct|(isn'?t|is not|was not|wasn'?t) (right|correct|valid))|(email|username) (and|or) password (is|are|was|were) (incorrect|wrong|invalid)|too many (failed )?(attempts|tries)/;
const NO_ACCOUNT = /(no|couldn'?t find (an|your)|can'?t find (an|your)|unable to find (an|your)) account|account (does not|doesn'?t) exist|(isn'?t|is not|not) registered|we don'?t recognize (that|this|your) (email|username)|no user (found|with)|user (does not|doesn'?t) exist|create (an|your) account to continue/;
const CODE = /(verification|security|sign.?in|login|one.?time|6.?digit) code|enter the code|we (sent|texted|emailed) (you )?a code|code (we|was) sent|authenticator app|approve (the|this) sign.?in|check your (phone|email) (to|for)/;
// Looser signs used only after the password was sent (Tim, 2026-12-14: "answer unclear" was 18% of checks).
const REFUSED_MORE = /(doesn'?t|does not|did ?n[o']t) match (our records|any account|an account)|(log ?in|sign ?in|login|authentication) (failed|unsuccessful|error)|unable to (log|sign) ?in|(couldn'?t|could not|can'?t|cannot) (log|sign) you in|didn'?t recognize|invalid (login|credentials|username or password|email or password)|check your (password|credentials|login details|(email|username) and password)|(email|username|password) (you entered|provided) (is|was) (incorrect|wrong|invalid|not)/;
const ACCOUNT_LINK = /^\s*(my account|your account|account settings|account|profile|my profile|settings|dashboard|my orders|your orders|orders|order history|subscriptions|billing|security settings|privacy settings|preferences)\s*$/i;
const ACCOUNT_URL = /\/(account|accounts|my-?account|profile|dashboard|settings|home|feed|member|members|customer|user|me)(\/|$|\?|#)/i;

/** Signs the page belongs to someone signed in: account links or an account-area address. */
export function looksSignedIn(s: PageState): boolean {
  if (s.signOut) return true;
  const accountLinks = s.links.filter((l) => ACCOUNT_LINK.test(l.text)).length;
  return accountLinks >= 2 || (accountLinks >= 1 && ACCOUNT_URL.test(s.url));
}

const SIGNUP = /sign ?up|subscribe|newsletter|\bjoin\b|register|create (an |your |my )?account|get started|start (your )?free|free trial|try (it )?free|\bnews\b|offers|updates|deals|promotions|stay (in touch|informed|connected)|notify me|get (the )?(app|link)/;
const SIGNIN = /\b(sign|log) ?in\b|\blogin\b|\blog on\b|\bsign on\b|\bcontinue\b|\bnext\b|welcome back|\bpassword\b/;
const NEW_PASSWORD = /confirm (your |new )?password|re-?enter (your )?password|repeat (your )?password|create (a |your )?password|choose (a |your )?password|new password|set (a |your )?password/;
const SIGNIN_URL = /log.?in|sign.?in|log.?on|sign.?on|\bauth|\bsso\b|identifier|session|account|member/i;

/**
 * Whether the boxes on the page are a sign-in form, not a newsletter, a sign-up or a new-password form
 * (Tim, 2026-12-14: an email box under "Sign up for news" must never get the user's email).
 */
export function isSignInForm(s: PageState): boolean {
  if (!s.user && !s.pass) return false;
  const form = s.formText ?? "";
  const action = s.actionText ?? "";
  if (SIGNUP.test(action) && !/\b(sign|log) ?in\b|\blogin\b/.test(action)) return false;
  if (s.pass) return (s.passCount ?? 1) < 2 && !NEW_PASSWORD.test(form);
  // an email box with no password box: only when it says sign-in, or sits on a sign-in address
  if (SIGNIN.test(form)) return true;
  if (SIGNUP.test(form)) return false;
  return SIGNIN_URL.test(s.url);
}

/**
 * What the robot last saw, as short tags kept with the check (no words from the page, no ids, no query):
 * which boxes showed, an error, a puzzle, and the address's first folder. Shows why a site came out unclear.
 */
const ROUTE_WORDS = /^(login|log-in|signin|sign-in|sign_in|logon|account|accounts|myaccount|my-account|my|u|auth|authorize|oauth|sso|identity|identifier|session|sessions|dashboard|home|feed|profile|settings|user|users|member|members|customer|customers|portal|app|verify|verification|mfa|2fa|challenge|checkpoint|security|password|reset|error|welcome|en|us|en-us|en_us|ap|s|secure|signup|sign-up|register|index\.html?|default\.aspx)$/;

export function seenTags(s: PageState | null): string[] {
  if (!s) return ["seen:nothing"];
  const t = [s.pass ? "seen:pass" : "", s.user ? "seen:user" : "", s.codeField ? "seen:code" : "", s.errorText.trim() ? "seen:error" : "",
    s.captcha || s.challenge ? "seen:puzzle" : "", s.signOut ? "seen:signout" : "", looksSignedIn(s) ? "seen:account_links" : ""].filter(Boolean);
  let path = "/";
  try {
    const u = new URL(s.url);
    // only common route words: a folder named after the user (github.com/<name>) becomes "other"
    const first = (u.pathname.split("/").filter(Boolean)[0] ?? "").toLowerCase();
    path = !first ? "/" : ROUTE_WORDS.test(first) ? `/${first}` : "/other";
    t.push(`host:${u.hostname.split(".").slice(0, -2).join(".").replace(/[^a-z.-]/gi, "").slice(0, 20) || "-"}`);
  } catch { /* keep "/" */ }
  t.push(`at:${path}`);
  return t.length ? t : ["seen:nothing"];
}

// "Use a password instead" and the like, on email-first pages that offer a code or link first. Opening the
// password box changes nothing on the account.
export const PASSWORD_OPTION_JS = String.raw`(() => {
  const vis = (el) => { const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return r.width > 2 && r.height > 2 && st.visibility !== 'hidden' && st.display !== 'none'; };
  const w = (el) => (el.getAttribute('aria-label') || el.innerText || el.value || '').replace(/\s+/g, ' ').trim();
  const el = Array.from(document.querySelectorAll('button,a,[role=button],[role=link],input[type=button],input[type=submit]')).filter(vis)
    .find((e) => /^(use|enter|sign in with|log in with|login with|continue with|use your|type) (a |your )?password|password instead|^password$/i.test(w(e)));
  if (!el) return null;
  el.setAttribute('data-beraced-pw', '1');
  return '[data-beraced-pw="1"]';
})()`;

/** After the email, the site asks to create a password or account: there is no account for it. */
export function offersSignUp(s: PageState): boolean {
  return !!s.pass && ((s.passCount ?? 1) >= 2 || NEW_PASSWORD.test(s.formText ?? "") || (SIGNUP.test(s.actionText ?? "") && !/\b(sign|log) ?in\b/.test(s.actionText ?? "")));
}

/** Who runs a sign-in page on another company's site, in words a user knows. */
export function signInProvider(url: string): string {
  let host = "";
  try { host = new URL(url).hostname.toLowerCase(); } catch { return "another company"; }
  const known: [RegExp, string][] = [
    [/(^|\.)google\.com$/, "Google"], [/(^|\.)(microsoftonline|live|microsoft)\.com$/, "Microsoft"], [/(^|\.)apple\.com$/, "Apple"],
    [/(^|\.)facebook\.com$/, "Facebook"], [/(^|\.)amazon\.[a-z.]+$/, "Amazon"], [/(^|\.)yahoo\.com$/, "Yahoo"], [/(^|\.)paypal\.com$/, "PayPal"],
    [/(^|\.)(github)\.com$/, "GitHub"], [/(^|\.)(twitter|x)\.com$/, "X (Twitter)"], [/(^|\.)linkedin\.com$/, "LinkedIn"],
  ];
  for (const [re, name] of known) if (re.test(host)) return name;
  return host || "another company";
}

const CAPTCHA = /verify (that )?you('re| are) (a )?human|are you a robot|i'?m not a robot|complete the (security )?(check|challenge)|press (&|and) hold|unusual traffic|checking your browser/;

/** What kind of page this is. `submitted` is true once the password has been sent. */
export function classify(s: PageState, submitted: boolean): PageKind {
  const text = `${s.errorText} ${s.bodyText.slice(0, 3000)}`;
  if (s.captcha || CAPTCHA.test(text)) return "captcha";
  if (submitted) {
    if (s.challenge) return "captcha";
    // the form's own words hold the error on many sites, wherever it sits on the page
    const near = `${s.errorText} ${s.formText ?? ""}`;
    if (REFUSED.test(near) || (s.pass && REFUSED.test(text))) return "password_refused";
    if (NO_ACCOUNT.test(near) || (s.pass && NO_ACCOUNT.test(text))) return "no_account";
    if (s.pass && (REFUSED_MORE.test(near) || REFUSED_MORE.test(s.bodyText.slice(0, 3000)))) return "password_refused";
  } else if (NO_ACCOUNT.test(s.errorText)) return "no_account";
  if (s.codeField || (!s.pass && CODE.test(s.errorText + " " + s.bodyText.slice(0, 1500)))) return "needs_code";
  if (s.signOut && !s.pass) return "signed_in";
  if (submitted && !s.pass && !s.codeField && looksSignedIn(s)) return "signed_in";
  if (s.pass) return "password_form";
  if (s.user) return "email_first";
  // the form went away after the password was sent, with no error and no code: signed in
  if (submitted && !s.user && !/\b(sign|log)[ -]?in\b/.test(s.url.toLowerCase())) return "signed_in";
  return "other";
}

/** The known ways to reach a sign-in form, tried in order until one shows it (after the page's own links). */
export const LOGIN_PATHS = ["/login", "/signin", "/sign-in", "/account/login", "/users/sign_in", "/user/login", "/auth/login", "/account/signin", "/log-in", "/customer/account/login", "/my-account", "/account"];
export const LOGIN_SUBDOMAINS = ["login", "accounts", "account", "signin", "auth", "id", "secure"];

export type Move = { name: string; url: string };

/**
 * The moves to try on this site, best first. `order` is BEraced's experience across all sites
 * (move names, most successful first, from builtin_move_stats); unknown moves keep their place.
 */
export function movesFor(domain: string, order: string[] = []): Move[] {
  const moves: Move[] = [
    ...LOGIN_PATHS.map((p) => ({ name: `path:${p}`, url: `https://${domain}${p}` })),
    ...LOGIN_PATHS.slice(0, 3).map((p) => ({ name: `www:${p}`, url: `https://www.${domain}${p}` })),
    ...LOGIN_SUBDOMAINS.map((s) => ({ name: `sub:${s}`, url: `https://${s}.${domain}/` })),
  ];
  const rank = (m: Move) => {
    const i = order.indexOf(m.name);
    return i === -1 ? order.length + moves.indexOf(m) : i;
  };
  return moves.sort((a, b) => rank(a) - rank(b));
}

const SIGNIN_WORDS = /^\s*(sign ?in|log ?in|login|log on|sign on|my account|account|member login|customer login)\b/i;

/** The page's own sign-in links, most likely first (only on the site's own domain). */
export function signInLinks(s: PageState, allowed: string): { selector: string; href: string | null }[] {
  return s.signInLinks
    .filter((l) => !l.href || sameSite(l.href, allowed))
    .sort((a, b) => score(b.text) - score(a.text))
    .map((l) => ({ selector: l.selector, href: l.href }));
  function score(t: string) {
    return (/^(sign|log) ?in$/i.test(t.trim()) ? 3 : 0) + (SIGNIN_WORDS.test(t) ? 2 : 0) + (/account/i.test(t) ? 0 : 1);
  }
}

export function sameSite(url: string, allowed: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return h === allowed || h.endsWith(`.${allowed}`);
  } catch {
    return false;
  }
}

// Links never opened while looking around: they could sign out, or start a deletion or a change.
const RISKY = /log ?out|sign ?out|signout|logout|delete|close|deactivate|cancel|remove|unsubscribe|confirm|disable|revoke|token=|action=/i;

/**
 * Pages worth reading after signing in: account, settings, privacy, security. Same site only, at most
 * `max`, and never a link that could change something (RISKY): those are only noted, not opened.
 */
export function settingsLinks(s: PageState, allowed: string, max = 4): string[] {
  const W: [RegExp, number][] = [[/privacy/i, 4], [/security/i, 3], [/settings|preferences/i, 3], [/(my |your )?account/i, 2], [/profile/i, 1]];
  const seen = new Set<string>();
  return s.links
    .filter((l) => sameSite(l.href, allowed) && !RISKY.test(l.href + " " + l.text))
    .map((l) => ({ href: l.href.split("#")[0], n: W.reduce((n, [re, w]) => n + (re.test(l.text) || re.test(l.href) ? w : 0), 0) }))
    .filter((l) => l.n > 0 && !seen.has(l.href) && (seen.add(l.href), true))
    .sort((a, b) => b.n - a.n)
    .slice(0, max)
    .map((l) => l.href);
}

export type Ability = "yes" | "no" | "unknown";
export interface Findings { can_delete: Ability; can_remove_data: Ability; can_change_password: Ability; can_export: Ability; two_step: "on" | "off" | "unknown"; delete_page: string }

/** What the account's pages say BEraced can do there, from their words and links. */
export function findAbilities(pages: PageState[], knownDeletePage?: string | null): Findings {
  const text = pages.map((p) => p.bodyText).join(" ");
  const links = pages.flatMap((p) => p.links);
  const has = (re: RegExp) => re.test(text) || links.some((l) => re.test(l.text));
  const del = links.find((l) => /(delete|close|deactivate|cancel) (my |your |this )?account|account (deletion|closure)/i.test(l.text) || /delete.?account|close.?account|account.?deletion/i.test(l.href));
  const twoOn = /(two.?step|2.?step|two.?factor|2fa|multi.?factor|authenticator)[^.]{0,60}\b(on|enabled|active)\b/.test(text);
  const twoOff = /(turn on|set up|enable|add)[^.]{0,30}(two.?step|2.?step|two.?factor|2fa|multi.?factor)|(two.?step|2.?step|two.?factor|2fa)[^.]{0,40}\b(off|disabled|not (set up|enabled))\b/.test(text);
  return {
    can_delete: del || has(/(delete|close|deactivate) (my |your |this )?account/) ? "yes" : knownDeletePage ? "yes" : "unknown",
    can_remove_data: has(/delete (your |my )?(personal )?(data|information)|(do not|don'?t) sell|privacy request|erase (your |my )?data/) ? "yes" : "unknown",
    can_change_password: has(/change (your |my )?password|update (your |my )?password|reset (your |my )?password/) ? "yes" : "unknown",
    can_export: has(/download (your |my |a copy of your )?(data|information)|export (your |my )?data|request (your |my )?data/) ? "yes" : "unknown",
    two_step: twoOn ? "on" : twoOff ? "off" : "unknown",
    delete_page: del?.href ?? knownDeletePage ?? "",
  };
}

/** The steps that got BEraced signed in, as a recipe (selectors only; values are placeholders). */
export function learnedSteps(p: { url: string; cookie?: string | null; user?: string | null; next?: string | null; pass: string; submit?: string | null }): Step[] {
  const steps: Step[] = [{ goto: p.url, label: "Opening the sign-in page" }];
  if (p.cookie) steps.push({ click: p.cookie, optional: true, label: "Closing the cookie notice" });
  if (p.user) steps.push({ fill: p.user, value: "{{username}}", submit: false, label: "Entering your email or username" });
  if (p.next) steps.push({ click: p.next, label: "Continuing to the password" });
  steps.push({ wait_for: p.pass, label: "Waiting for the password box" });
  steps.push(p.submit
    ? { fill: p.pass, value: "{{password}}", submit: false, label: "Entering your password" }
    : { fill: p.pass, value: "{{password}}", submit: true, label: "Entering your password" });
  if (p.submit) steps.push({ click: p.submit, label: "Signing in" });
  return steps;
}

/** One thing the user did while showing BEraced the way in. Field kinds only, never what was typed. */
export type Recorded =
  | { t: "click"; selector: string; text: string; url: string }
  | { t: "fill"; selector: string; kind: "username" | "password" | "code" | "text"; url: string }
  | { t: "enter"; selector: string; url: string }
  | { t: "page"; url: string };

const COOKIE_WORDS = /accept|agree|reject|decline|necessary|cookie|got it|allow/i;

/** Turns what the user did into recipe steps. Codes become a hand-over to the user; other text is left out. */
export function stepsFromRecording(startUrl: string, events: Recorded[], allowed: string): Step[] {
  const steps: Step[] = [{ goto: startUrl, label: "Opening the sign-in page" }];
  let lastUrl = startUrl;
  let lastClickUrl: string | null = null;
  for (const e of events) {
    if (e.t === "page") {
      // the address changed without a click BEraced saw (for example a redirect after typing): go there directly
      if (e.url !== lastUrl && sameSite(e.url, allowed) && lastClickUrl !== lastUrl && steps.length === 1) steps[0] = { goto: e.url, label: "Opening the sign-in page" };
      lastUrl = e.url;
      continue;
    }
    if (!sameSite(e.url, allowed)) continue;
    if (e.t === "click") {
      steps.push(COOKIE_WORDS.test(e.text) ? { click: e.selector, optional: true, label: "Closing the cookie notice" } : { click: e.selector, label: e.text ? `Clicking "${e.text.slice(0, 40)}"` : "Clicking a button" });
      lastClickUrl = e.url;
    } else if (e.t === "fill") {
      if (e.kind === "text") continue;
      if (e.kind === "code") {
        steps.push({ pause_if: { mfa: [e.selector] }, label: "Waiting for you to enter the sign-in code" });
        continue;
      }
      const prev = steps[steps.length - 1];
      if (prev && "fill" in prev && prev.fill === e.selector) continue; // typed in the same box again
      steps.push({ fill: e.selector, value: e.kind === "password" ? "{{password}}" : "{{username}}", submit: false, label: e.kind === "password" ? "Entering your password" : "Entering your email or username" });
    } else if (e.t === "enter") {
      const prev = [...steps].reverse().find((s) => "fill" in s && s.fill === e.selector);
      if (prev && "fill" in prev) prev.submit = true;
    }
  }
  return steps;
}

/** A recording is worth keeping when it typed the password into the site. */
export const recordingUsable = (steps: Step[]) => steps.some((s) => "fill" in s && s.value === "{{password}}");

// ---------------------------------------------------------------------------------------------
// Page code (runs inside the page). Stable selectors use the same rules as observe.ts.

const STABLE = String.raw`
  // every element matching sel, including inside open shadow roots (web components)
  const deepAll = (sel, root = document, out = []) => {
    try { out.push(...root.querySelectorAll(sel)); } catch (e) {}
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) deepAll(sel, el.shadowRoot, out);
    return out;
  };
  const unique = (s, root = document) => { try { return root.querySelectorAll(s).length === 1; } catch (e) { return false; } };
  const q = (v) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  // a selector that finds el again; inside a web component it is "host >>> inner" (Puppeteer's deep combinator)
  const stable = (el) => {
    const root = el.getRootNode ? el.getRootNode() : document;
    const local = stableIn(el, root);
    return root !== document && root.host ? stable(root.host) + ' >>> ' + local : local;
  };
  const stableIn = (el, root) => {
    const tag = el.tagName.toLowerCase();
    if (el.id && !/\d{4,}|:/.test(el.id) && unique('#' + CSS.escape(el.id), root)) return '#' + CSS.escape(el.id);
    for (const a of ['data-testid', 'data-test', 'data-qa', 'data-cy', 'name', 'aria-label', 'autocomplete', 'type', 'href', 'placeholder', 'title']) {
      const v = el.getAttribute(a);
      if (!v || v.length > 150) continue;
      if (a === 'type' && !['email', 'password', 'submit', 'tel'].includes(v)) continue;
      if (a === 'href' && /^javascript:|^#$/.test(v)) continue;
      const s = tag + '[' + a + '="' + q(v) + '"]';
      if (unique(s, root)) return s;
    }
    const parts = [];
    let e = el;
    while (e && e.nodeType === 1 && parts.length < 7) {
      if (e.id && !/\d{4,}|:/.test(e.id)) { parts.unshift('#' + CSS.escape(e.id)); break; }
      let p = e.tagName.toLowerCase();
      const sib = e.parentElement ? Array.from(e.parentElement.children).filter((c) => c.tagName === e.tagName) : [];
      if (sib.length > 1) p += ':nth-of-type(' + (sib.indexOf(e) + 1) + ')';
      parts.unshift(p);
      e = e.parentElement;
    }
    return parts.join(' > ');
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none' && st.opacity !== '0';
  };
  const words = (el) => (el.getAttribute('aria-label') || el.innerText || el.value || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const userLike = (el) => {
    const t = (el.getAttribute('type') || 'text').toLowerCase();
    if (!['text', 'email', 'tel', ''].includes(t)) return false;
    const s = [el.name, el.id, el.getAttribute('autocomplete'), el.getAttribute('placeholder'), el.getAttribute('aria-label'), el.labels && el.labels[0] ? el.labels[0].innerText : ''].join(' ').toLowerCase();
    if (/search|coupon|promo|zip|postal|code|otp/.test(s)) return false;
    return t === 'email' || /user|email|e-mail|login|account|phone|mobile|sign/.test(s);
  };
  const codeLike = (el) => {
    const s = [el.name, el.id, el.getAttribute('autocomplete'), el.getAttribute('placeholder'), el.getAttribute('aria-label')].join(' ').toLowerCase();
    return /one-time-code|otp|verification|security code|passcode|\bcode\b|\bpin\b/.test(s);
  };
`;

/** Reads the page into a PageState. */
export const SCAN_JS = String.raw`(() => {
  ${STABLE}
  const inputs = deepAll('input').filter(visible).filter((e) => !e.disabled);
  const passEl = inputs.find((e) => (e.getAttribute('type') || '').toLowerCase() === 'password');
  const codeEl = inputs.find((e) => codeLike(e) && (e.getAttribute('type') || '').toLowerCase() !== 'password');
  // the username box: one that says so, else the text box just before the password in the same form
  const userEl = inputs.find((e) => userLike(e) && e !== codeEl)
    || (passEl ? inputs.slice(0, inputs.indexOf(passEl)).reverse().find((e) => ['text', 'email', 'tel', ''].includes((e.getAttribute('type') || 'text').toLowerCase()) && e.form === passEl.form && e !== codeEl) : undefined);
  const form = (passEl || userEl) ? (passEl || userEl).form : null;
  const buttons = deepAll('button,input[type=submit],input[type=button],[role=button],a[role=button]').filter(visible);
  const inForm = form ? buttons.filter((b) => form.contains(b)) : [];
  const submitEl = inForm.find((b) => (b.getAttribute('type') || '').toLowerCase() === 'submit' || /sign ?in|log ?in|continue|next|submit/i.test(words(b))) || inForm[0] || null;
  const nextEl = !passEl && userEl ? (inForm.find((b) => /next|continue/i.test(words(b))) || buttons.find((b) => /^(next|continue)$/i.test(words(b))) || submitEl) : null;
  const clickable = deepAll('a[href],button,[role=button],[role=link]').filter(visible);
  const signIn = clickable.filter((e) => /^\s*(sign ?in|log ?in|login|log on|sign on|my account|account|member login|customer login)\b/i.test(words(e))).slice(0, 6)
    .map((e) => ({ selector: stable(e), href: e.tagName === 'A' ? e.href : null, text: words(e) }));
  const cookieBtns = buttons.filter((b) => /cookie|consent|gdpr|privacy/i.test((b.closest('[id],[class]') || b).outerHTML.slice(0, 400)) || /cookie/i.test((b.closest('div,section,aside') || b).innerText || ''));
  const cookieEl = cookieBtns.find((b) => /reject|decline|necessary|essential only|refuse/i.test(words(b))) || cookieBtns.find((b) => /accept|agree|allow|ok|got it/i.test(words(b))) || null;
  const signOut = clickable.some((e) => /^\s*(sign|log) ?out\b/i.test(words(e)) || /logout|signout|sign_out|log_out|sign-out|log-out/i.test(e.getAttribute('href') || ''));
  const challenge = deepAll('iframe').filter(visible).some((f) => /recaptcha\/(api2|enterprise)\/bframe|hcaptcha\.com\/.*(challenge|frame=challenge)|arkoselabs|funcaptcha|challenges\.cloudflare|captcha-delivery|geo\.captcha/i.test(f.src || '') && f.getBoundingClientRect().height > 100);
  const captcha = !!document.querySelector('iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="challenges.cloudflare"],iframe[src*="arkoselabs"],iframe[src*="funcaptcha"],#px-captcha,.g-recaptcha,.h-captcha') && !passEl;
  const errs = Array.from(document.querySelectorAll('[role=alert],[aria-live],.error,.errors,.alert,.alert-danger,.form-error,.error-message,[class*=error],[id*=error]')).filter(visible).map((e) => e.innerText).join(' ');
  const body = (document.body ? document.body.innerText : '').replace(/\s+/g, ' ').toLowerCase().slice(0, 6000);
  const links = Array.from(document.querySelectorAll('a[href]')).filter(visible).slice(0, 300).map((a) => ({ href: a.href, text: words(a) }));
  const frames = Array.from(document.querySelectorAll('iframe[src]')).map((f) => f.src).filter((s) => /^https:/.test(s)).slice(0, 10);
  // the words around the form (its own text, or a few levels up when the boxes have no <form>)
  let box = form;
  if (!box && (passEl || userEl)) { box = (passEl || userEl).parentElement; for (let k = 0; k < 4 && box && box.parentElement && (box.innerText || '').length < 60; k++) box = box.parentElement; }
  const boxText = box ? (box.innerText || '').replace(/\s+/g, ' ').toLowerCase().slice(0, 400) : '';
  const actionEl = passEl ? submitEl : nextEl;
  const passCount = passEl ? inputs.filter((e) => (e.getAttribute('type') || '').toLowerCase() === 'password' && (!form || e.form === form)).length : 0;
  return {
    url: location.href, user: userEl ? stable(userEl) : null, pass: passEl ? stable(passEl) : null,
    submit: submitEl ? stable(submitEl) : null, next: nextEl ? stable(nextEl) : null, signInLinks: signIn,
    cookie: cookieEl ? stable(cookieEl) : null, signOut, codeField: !!codeEl && !passEl, captcha,
    errorText: errs.replace(/\s+/g, ' ').toLowerCase().slice(0, 600), bodyText: body, links, frames,
    formText: boxText, actionText: actionEl ? words(actionEl).toLowerCase() : '', passCount, challenge,
  };
})()`;

/**
 * Records what the user does while showing BEraced the way in: clicks on buttons and links, and
 * which kind of box they typed in. Values are never read. Kept in sessionStorage so a same-site
 * page change doesn't lose it; the runner collects and clears it every couple of seconds.
 */
export const RECORD_JS = String.raw`(() => {
  if (window.__beracedRec) return;
  window.__beracedRec = true;
  ${STABLE}
  const KEY = '__beraced_rec';
  const push = (e) => { try { const a = JSON.parse(sessionStorage.getItem(KEY) || '[]'); a.push(Object.assign({ url: location.href, at: Date.now() }, e)); sessionStorage.setItem(KEY, JSON.stringify(a.slice(-200))); } catch (x) {} };
  const kind = (el) => {
    const t = (el.getAttribute('type') || 'text').toLowerCase();
    if (t === 'password') return 'password';
    if (codeLike(el)) return 'code';
    if (userLike(el)) return 'username';
    return 'text';
  };
  document.addEventListener('click', (ev) => {
    const el = ev.target && ev.target.closest ? ev.target.closest('a[href],button,input[type=submit],input[type=button],[role=button],[role=link]') : null;
    if (el) push({ t: 'click', selector: stable(el), text: words(el) });
  }, true);
  document.addEventListener('change', (ev) => {
    const el = ev.target;
    if (el && el.tagName === 'INPUT') push({ t: 'fill', selector: stable(el), kind: kind(el) });
  }, true);
  document.addEventListener('keydown', (ev) => {
    const el = ev.target;
    if (ev.key === 'Enter' && el && el.tagName === 'INPUT') { push({ t: 'fill', selector: stable(el), kind: kind(el) }); push({ t: 'enter', selector: stable(el) }); }
  }, true);
})()`;

/** Collects and clears the recording on the current page. */
export const COLLECT_JS = `(() => { try { const a = JSON.parse(sessionStorage.getItem('__beraced_rec') || '[]'); sessionStorage.removeItem('__beraced_rec'); return a; } catch (e) { return []; } })()`;

// ---------------------------------------------------------------------------------------------
// A way to close the account without signing in (Tim, 2026-12-13): the site's own public help and
// privacy pages. Read only; links are opened, never buttons. Off-site forms are noted, not opened.

export interface CloseWays {
  help_page: string;     // a help page about deleting or closing the account (same site)
  privacy_form: string;  // a privacy or deletion request form (may be on a privacy platform)
  privacy_email: string; // the privacy contact, for a letter the user sends
  privacy_url: string;   // the privacy policy
  change_password: string; // the page for changing the password, when the site names one
}

const DELETE_HELP = /(delete|close|deactivate|cancel|remove) (my |your |an |the )?account|account (deletion|closure|removal)|delete.?account|close.?account|account.?deletion|deactivate/i;
const PRIVACY_FORM = /(privacy|data|personal information) (request|rights|portal|choices|center|centre)|your privacy choices|do not sell|request (to )?(delete|deletion|access)|data subject|exercise your rights|ccpa|gdpr request|delete (my|your) (data|information)/i;
const PRIVACY_PAGE = /privacy (policy|notice|statement)|^privacy$|\/privacy/i;
// trusted privacy request platforms a site may send its users to (opened by the user, never by BEraced)
const PRIVACY_PLATFORMS = /(^|\.)(onetrust\.com|trustarc\.com|truyo\.com|transcend\.io|ketch\.com|osano\.com|securiti\.ai|privacy\.microsoft\.com|wirewheel\.io|datagrail\.io|mineos\.ai|didomi\.io|termly\.io|iubenda\.com)$/i;
const MAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const PRIVACY_MAILBOX = /^(privacy|dpo|data.?protection|gdpr|ccpa|dataprivacy|privacyrequests?|legal|data|delete|support|help)\b/i;

/** Pages worth opening to find a way to close the account, best first (same site only). */
export function closeLinks(s: PageState, allowed: string, max = 3): string[] {
  const seen = new Set<string>();
  const score = (l: { href: string; text: string }) => (DELETE_HELP.test(l.text) || DELETE_HELP.test(l.href) ? 5 : 0) + (PRIVACY_FORM.test(l.text) ? 4 : 0) + (PRIVACY_PAGE.test(l.text) || PRIVACY_PAGE.test(l.href) ? 3 : 0) + (/help|support|faq/i.test(l.text) ? 1 : 0);
  return s.links
    .filter((l) => /^https:/.test(l.href) && sameSite(l.href, allowed) && !/log ?out|sign ?out|token=|action=/i.test(l.href))
    .map((l) => ({ href: l.href.split("#")[0], n: score(l) }))
    .filter((l) => l.n >= 3 && !seen.has(l.href) && (seen.add(l.href), true))
    .sort((a, b) => b.n - a.n)
    .slice(0, max)
    .map((l) => l.href);
}

/** What the site's public pages offer for closing the account or asking for deletion. */
export function findCloseWays(pages: PageState[], allowed: string): CloseWays {
  const links = pages.flatMap((p) => p.links.map((l) => ({ ...l, page: p.url })));
  const help = links.find((l) => sameSite(l.href, allowed) && DELETE_HELP.test(l.text) && !/log ?out|sign ?out/i.test(l.href))
    ?? links.find((l) => sameSite(l.href, allowed) && DELETE_HELP.test(l.href));
  const helpPage = pages.find((p) => sameSite(p.url, allowed) && /(delete|close|deactivate) (your |my |an )?account/.test(p.bodyText.slice(0, 1500)) && !/sign ?in|log ?in/.test(new URL(p.url).pathname));
  const form = links.find((l) => /^https:/.test(l.href) && PRIVACY_FORM.test(l.text) && (sameSite(l.href, allowed) || PRIVACY_PLATFORMS.test(hostOf(l.href))));
  const policy = links.find((l) => sameSite(l.href, allowed) && PRIVACY_PAGE.test(l.text)) ?? pages.find((p) => sameSite(p.url, allowed) && /privacy (policy|notice)/.test(p.bodyText.slice(0, 400)));
  const mails = new Set<string>();
  for (const l of links) if (/^mailto:/i.test(l.href)) mails.add(decodeURIComponent(l.href.slice(7).split("?")[0]).toLowerCase());
  for (const p of pages) for (const m of p.bodyText.match(MAIL) ?? []) mails.add(m.toLowerCase());
  const email = [...mails].filter((m) => PRIVACY_MAILBOX.test(m) && !/\.(png|jpe?g|gif|svg|webp)$/.test(m)).sort((a, b) => rank(a) - rank(b))[0] ?? "";
  const change = links.find((l) => sameSite(l.href, allowed) && /change (your |my )?password|update (your |my )?password/i.test(l.text));
  return {
    help_page: help?.href.split("#")[0] ?? helpPage?.url ?? "",
    privacy_form: form?.href ?? "",
    privacy_email: email,
    privacy_url: policy ? ("href" in policy ? policy.href : policy.url) : "",
    change_password: change?.href ?? "",
  };
  function rank(m: string) {
    const local = m.split("@")[0];
    return (/privacy|dpo|data.?protection|gdpr|ccpa/.test(local) ? 0 : 2) + (sameSite(`https://${m.split("@")[1]}/`, allowed) ? 0 : 1);
  }
}

function hostOf(url: string) {
  try { return new URL(url).hostname; } catch { return ""; }
}
