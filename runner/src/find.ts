// Finding a site's sign-in form, shared by the runner (Puppeteer on Browser Run) and the local probe
// (Playwright, runner/probe/). Nothing here types anything: it only opens pages on the account's own
// domain, closes cookie notices and follows the site's own sign-in links until the form shows.
import { hostAllowed } from "./recipe";
import { classify, isSignInForm, movesFor, sameSite, SCAN_JS, signInLinks, type PageState } from "./signin";

/** The few browser actions finding needs. Both Puppeteer and Playwright pages fit behind it. */
export interface Driver {
  /** Opens the address; returns the HTTP status (0 when unknown) or null when it failed to load. */
  goto(url: string): Promise<number | null>;
  /** Runs page code (a string expression) and returns its value. */
  evaluate<T>(js: string): Promise<T>;
  /** Clicks the element; false when it isn't there. */
  click(selector: string): Promise<boolean>;
  url(): string;
}

export type FindOutcome = "form" | "signed_in" | "captcha" | "no_form" | "blocked" | "unreachable" | "other_domain";

export interface FindResult {
  outcome: FindOutcome;
  state: PageState | null;  // the page with the form, when found
  moves: string[];          // the moves tried, in order
  found_by: string | null;
  cookie: string | null;    // the cookie button clicked, if any
  entry: string;            // the address the form was found at
  other_domain: string | null; // a sign-in link that leaves the account's domain (not followed)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Words that say the site refused the browser rather than showing a page (bot walls, geo blocks). */
const BLOCKED = /access denied|request (was )?blocked|you have been blocked|forbidden|not available in your (country|region)|pardon our interruption|unusual activity|automated (access|requests)|enable javascript and cookies to continue|bot detection/;

/**
 * A page that stays empty after loading (no words, links or frames), or answers with a bare error
 * code: what bot walls show a robot instead of the site. Counted like a refusal, never worked around.
 */
export function looksTurnedAway(s: PageState): boolean {
  const text = s.bodyText.trim();
  if (BLOCKED.test(text.slice(0, 600)) && !s.links.length) return true;
  if (/^\{\s*"(error|status|message|code)/.test(text) && text.length < 400) return true;
  // bot walls often load their check in a frame (Incapsula, DataDome...): only a sign-in frame keeps the page
  const signInFrame = (s.frames ?? []).some((f) => /log.?in|sign.?in|auth|sso|identity|oauth/i.test(f) && !/incapsula|captcha|challenge|perimeterx|px-cdn/i.test(f));
  return text.length < 3 && !s.links.length && !signInFrame && !s.user && !s.pass;
}

// Words for buttons that open a sign-in box on the same page (no link to follow).
const OPENER_JS = String.raw`(() => {
  const vis = (el) => { const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return r.width > 2 && r.height > 2 && st.visibility !== 'hidden' && st.display !== 'none'; };
  const w = (el) => (el.getAttribute('aria-label') || el.innerText || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
  const els = Array.from(document.querySelectorAll('button,[role=button],summary,[aria-haspopup],a[href="#"],a[href^="javascript"]')).filter(vis);
  const el = els.find((e) => /^(sign ?in|log ?in|login|account|my account|sign in or create|hello, sign in)\b/i.test(w(e)) || /^(account|profile|user|sign.?in|log.?in)$/i.test(e.getAttribute('aria-label') || ''));
  if (!el) return null;
  el.setAttribute('data-beraced-open', '1');
  return '[data-beraced-open="1"]';
})()`;

/**
 * Finds the sign-in form, trying the start page, its own sign-in links and buttons, frames, then the
 * known sign-in addresses (best first, from BEraced's experience across all sites).
 */
export async function findSignIn(d: Driver, startUrl: string, allowed: string, moveOrder: string[] = [], say: (t: string) => Promise<void> = async () => {}, budgetMs = 200_000): Promise<FindResult> {
  const deadline = Date.now() + budgetMs;
  const moves: string[] = [];
  const order = movesFor(allowed.replace(/^www\./, ""), moveOrder);
  let mi = 0;
  let cookie: string | null = null;
  let foundBy: string | null = null;
  let entry = startUrl;
  let otherDomain: string | null = null;
  let blockedSeen = 0;
  let loadedAny = false;
  let opener = false;
  let fresh = false;  // the page just changed: give it a moment before moving on
  const linksTried = new Set<string>();
  const framesTried = new Set<string>();
  const scan = () => d.evaluate<PageState>(SCAN_JS).catch(() => null);
  const open = async (url: string) => {
    if (!hostAllowed(url, allowed)) return false;
    const status = await d.goto(url);
    if (status === null) return false;
    if (status >= 400 && status !== 401) { if (status === 403 || status === 429) blockedSeen++; return false; }
    loadedAny = true;
    return true;
  };

  await say(`Opening ${new URL(startUrl).hostname}`);
  if (!(await open(startUrl))) {
    moves.push("start_failed");
    // the export's address may be stale: start again from the site's home page
    const home = `https://${allowed}/`;
    if (home !== startUrl && (await open(home))) { moves.push("home"); entry = home; }
  }
  let state = await scan();
  for (let n = 0; n < 30 && Date.now() < deadline; n++) {
    if (!state) state = await scan();
    if (!state) { await sleep(1500); state = await scan(); if (!state) break; }
    if (state.captcha || classify(state, false) === "captcha") return done("captcha");
    if (state.cookie && !cookie) {
      cookie = state.cookie;
      moves.push("cookies");
      await say("Closing the cookie notice");
      await d.click(state.cookie);
      await sleep(800);
      state = null;
      continue;
    }
    if (isSignInForm(state)) return done("form");
    if (fresh) {
      // a page just opened may still be drawing its form
      fresh = false;
      await sleep(2200);
      state = null;
      continue;
    }
    if (looksTurnedAway(state)) blockedSeen++;
    if (n === 0 || (n === 1 && moves.includes("start_failed"))) {
      moves.push("wait"); // pages that draw their form after loading
      await sleep(3000);
      state = null;
      continue;
    }
    const frame = state.frames?.find((f) => sameSite(f, allowed) && /log.?in|sign.?in|auth|account|sso|identity|oauth/i.test(f) && !framesTried.has(f));
    if (frame) {
      framesTried.add(frame);
      moves.push("frame");
      await say("Opening the sign-in box inside the page");
      foundBy = "frame";
      entry = frame;
      await open(frame);
      fresh = true;
      state = null;
      continue;
    }
    const links = signInLinks(state, allowed);
    if (!otherDomain) otherDomain = state.signInLinks.find((l) => l.href && !sameSite(l.href, allowed) && /^https:/.test(l.href))?.href ?? null;
    const link = linksTried.size < 4 ? links.find((l) => !linksTried.has(l.selector) && !(l.href && linksTried.has(l.href))) : undefined;
    if (link) {
      linksTried.add(link.selector);
      if (link.href) linksTried.add(link.href);
      moves.push("signin_link");
      await say("Following the site's own sign-in link");
      foundBy = "signin_link";
      if (link.href && /^https?:/.test(link.href)) await open(link.href);
      else await d.click(link.selector);
      await sleep(1500);
      entry = d.url();
      fresh = true;
      state = null;
      continue;
    }
    if (!opener) {
      opener = true;
      const sel = await d.evaluate<string | null>(OPENER_JS).catch(() => null);
      if (sel) {
        moves.push("opener");
        await say("Opening the site's sign-in menu");
        foundBy = "opener";
        await d.click(sel);
        await sleep(1500);
        state = null;
        continue;
      }
    }
    const m = order[mi++];
    if (!m) break;
    moves.push(m.name);
    await say(`Looking for the sign-in page at ${new URL(m.url).hostname}${new URL(m.url).pathname === "/" ? "" : new URL(m.url).pathname}`);
    foundBy = m.name;
    entry = m.url;
    if (!(await open(m.url))) { state = { ...state, user: null, pass: null, frames: [], signInLinks: [], cookie: null }; continue; }
    await sleep(800);
    opener = false; // a new page may have its own menu
    fresh = true;
    state = null;
  }
  // the last move's page was opened but not read yet
  if (!state && fresh) { await sleep(2200); state = await scan(); }
  if (state && isSignInForm(state)) return done("form");
  if (state?.signOut) return done("signed_in");
  if (!loadedAny) return done(blockedSeen ? "blocked" : "unreachable");
  if (otherDomain) return done("other_domain");
  if (blockedSeen >= 2) return done("blocked");
  return done("no_form");

  function done(outcome: FindOutcome): FindResult {
    if (outcome === "form" && !hostAllowed(d.url(), allowed)) outcome = "other_domain";
    if (outcome === "form") entry = d.url();
    return { outcome, state: outcome === "form" ? state : null, moves, found_by: outcome === "form" ? (foundBy ?? "start") : null, cookie, entry, other_domain: otherDomain };
  }
}
