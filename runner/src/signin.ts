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
}

export type PageKind = "captcha" | "needs_code" | "password_refused" | "no_account" | "signed_in" | "password_form" | "email_first" | "other";

const REFUSED = /(incorrect|wrong|invalid|not valid)\b[^.]{0,40}\b(password|credentials|sign.?in|log.?in|details)|password\b[^.]{0,30}\b(incorrect|wrong|invalid|doesn'?t match|did ?n[o']t match|not correct)|(email|username) (and|or) password (is|are|was|were) (incorrect|wrong|invalid)|too many (failed )?(attempts|tries)/;
const NO_ACCOUNT = /(no|couldn'?t find (an|your)|can'?t find (an|your)|unable to find (an|your)) account|account (does not|doesn'?t) exist|(isn'?t|is not|not) registered|we don'?t recognize (that|this|your) (email|username)|no user (found|with)|user (does not|doesn'?t) exist|create (an|your) account to continue/;
const CODE = /(verification|security|sign.?in|login|one.?time|6.?digit) code|enter the code|we (sent|texted|emailed) (you )?a code|code (we|was) sent|authenticator app|approve (the|this) sign.?in|check your (phone|email) (to|for)/;
const CAPTCHA = /verify (that )?you('re| are) (a )?human|are you a robot|i'?m not a robot|complete the (security )?(check|challenge)|press (&|and) hold|unusual traffic|checking your browser/;

/** What kind of page this is. `submitted` is true once the password has been sent. */
export function classify(s: PageState, submitted: boolean): PageKind {
  const text = `${s.errorText} ${s.bodyText.slice(0, 3000)}`;
  if (s.captcha || CAPTCHA.test(text)) return "captcha";
  if (submitted) {
    if (REFUSED.test(s.errorText) || (s.pass && REFUSED.test(text))) return "password_refused";
    if (NO_ACCOUNT.test(s.errorText) || (s.pass && NO_ACCOUNT.test(text))) return "no_account";
  } else if (NO_ACCOUNT.test(s.errorText)) return "no_account";
  if (s.codeField || (!s.pass && CODE.test(s.errorText + " " + s.bodyText.slice(0, 1500)))) return "needs_code";
  if (s.signOut && !s.pass) return "signed_in";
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
  const unique = (s) => { try { return document.querySelectorAll(s).length === 1; } catch (e) { return false; } };
  const q = (v) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const stable = (el) => {
    const tag = el.tagName.toLowerCase();
    if (el.id && !/\d{4,}|:/.test(el.id) && unique('#' + CSS.escape(el.id))) return '#' + CSS.escape(el.id);
    for (const a of ['data-testid', 'data-test', 'data-qa', 'data-cy', 'name', 'aria-label', 'autocomplete', 'type', 'href', 'placeholder', 'title']) {
      const v = el.getAttribute(a);
      if (!v || v.length > 150) continue;
      if (a === 'type' && !['email', 'password', 'submit', 'tel'].includes(v)) continue;
      if (a === 'href' && /^javascript:|^#$/.test(v)) continue;
      const s = tag + '[' + a + '="' + q(v) + '"]';
      if (unique(s)) return s;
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
  const inputs = Array.from(document.querySelectorAll('input')).filter(visible).filter((e) => !e.disabled);
  const passEl = inputs.find((e) => (e.getAttribute('type') || '').toLowerCase() === 'password');
  const codeEl = inputs.find((e) => codeLike(e) && (e.getAttribute('type') || '').toLowerCase() !== 'password');
  const userEl = inputs.find((e) => userLike(e) && e !== codeEl);
  const form = (passEl || userEl) ? (passEl || userEl).form : null;
  const buttons = Array.from(document.querySelectorAll('button,input[type=submit],input[type=button],[role=button],a[role=button]')).filter(visible);
  const inForm = form ? buttons.filter((b) => form.contains(b)) : [];
  const submitEl = inForm.find((b) => (b.getAttribute('type') || '').toLowerCase() === 'submit' || /sign ?in|log ?in|continue|next|submit/i.test(words(b))) || inForm[0] || null;
  const nextEl = !passEl && userEl ? (inForm.find((b) => /next|continue/i.test(words(b))) || buttons.find((b) => /^(next|continue)$/i.test(words(b))) || submitEl) : null;
  const clickable = Array.from(document.querySelectorAll('a[href],button,[role=button],[role=link]')).filter(visible);
  const signIn = clickable.filter((e) => /^\s*(sign ?in|log ?in|login|log on|sign on|my account|account|member login|customer login)\b/i.test(words(e))).slice(0, 6)
    .map((e) => ({ selector: stable(e), href: e.tagName === 'A' ? e.href : null, text: words(e) }));
  const cookieBtns = buttons.filter((b) => /cookie|consent|gdpr|privacy/i.test((b.closest('[id],[class]') || b).outerHTML.slice(0, 400)) || /cookie/i.test((b.closest('div,section,aside') || b).innerText || ''));
  const cookieEl = cookieBtns.find((b) => /reject|decline|necessary|essential only|refuse/i.test(words(b))) || cookieBtns.find((b) => /accept|agree|allow|ok|got it/i.test(words(b))) || null;
  const signOut = clickable.some((e) => /^\s*(sign|log) ?out\b/i.test(words(e)) || /logout|signout|sign_out|log_out|sign-out|log-out/i.test(e.getAttribute('href') || ''));
  const captcha = !!document.querySelector('iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="challenges.cloudflare"],iframe[src*="arkoselabs"],iframe[src*="funcaptcha"],#px-captcha,.g-recaptcha,.h-captcha') && !passEl;
  const errs = Array.from(document.querySelectorAll('[role=alert],[aria-live],.error,.errors,.alert,.alert-danger,.form-error,.error-message,[class*=error],[id*=error]')).filter(visible).map((e) => e.innerText).join(' ');
  const body = (document.body ? document.body.innerText : '').replace(/\s+/g, ' ').toLowerCase().slice(0, 6000);
  const links = Array.from(document.querySelectorAll('a[href]')).filter(visible).slice(0, 300).map((a) => ({ href: a.href, text: words(a) }));
  const frames = Array.from(document.querySelectorAll('iframe[src]')).map((f) => f.src).filter((s) => /^https:/.test(s)).slice(0, 10);
  return {
    url: location.href, user: userEl ? stable(userEl) : null, pass: passEl ? stable(passEl) : null,
    submit: submitEl ? stable(submitEl) : null, next: nextEl ? stable(nextEl) : null, signInLinks: signIn,
    cookie: cookieEl ? stable(cookieEl) : null, signOut, codeField: !!codeEl && !passEl, captcha,
    errorText: errs.replace(/\s+/g, ' ').toLowerCase().slice(0, 600), bodyText: body, links, frames,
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
