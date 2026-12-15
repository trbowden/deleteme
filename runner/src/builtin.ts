// The built-in sign-in check and "Show BEraced once" (teach) runs. No AI: see signin.ts.
// Each workflow step attaches to the run's browser session, works, and returns only plain results:
// never the password, which is fetched inside the step that types it (getJob) and never stored.
import type { Browser, Page } from "@cloudflare/puppeteer";
import type { WorkflowStep } from "cloudflare:workers";
import { hostAllowed, usesSecret, type Job, type Step } from "./recipe";
import {
  classify, closeLinks, COLLECT_JS, findCloseWays, type CloseWays, findAbilities, learnedSteps, RECORD_JS, recordingUsable, SCAN_JS, settingsLinks,
  stepsFromRecording, type Findings, type PageKind, type PageState, type Recorded,
  signInProvider, offersSignUp, PASSWORD_OPTION_JS, seenTags,
} from "./signin";
import { runStep } from "./index";
import { findSignIn, type Driver } from "./find";

export interface Helpers {
  step: WorkflowStep;
  id: string;
  sessionId: string;
  getJob: () => Promise<Job>;
  finish: (outcome: "done" | "deactivated" | "failed", error?: string, evidence?: unknown) => Promise<boolean>;
  waitForUser: (label: string, check: () => Promise<boolean>) => Promise<"ok" | "stopped" | "timeout">;
  attach: (sid: string) => Promise<{ browser: Browser; page: Page }>;
  tellWithView: (body: Record<string, unknown>) => Promise<boolean>;
  call: <T = Record<string, unknown>>(action: string, body: Record<string, unknown>) => Promise<T>;
}

type Outcome = PageKind | "no_form" | "unclear" | "unreachable" | "blocked" | "other_domain";

interface SignInResult {
  kind: Outcome;
  moves: string[];          // the toolbox moves tried, in order
  found_by: string | null;  // the move that showed the sign-in form
  learned: Step[];          // the recipe, when the sign-in worked
  recipe_failed: boolean;   // the site's saved recipe no longer matched
  url: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function scan(page: Page): Promise<PageState> {
  // a page that is moving on (after a click or a submit) can't be read for a moment: try again
  for (let k = 0; ; k++) {
    try {
      return (await page.evaluate(SCAN_JS)) as PageState;
    } catch (e) {
      if (k >= 3) throw e;
      await sleep(1500);
    }
  }
}

/** Reads what the site answered after the password: slow sites get about 15 seconds before it's unclear. */
async function readAnswer(page: Page): Promise<{ kind: Outcome; after: PageState | null }> {
  await sleep(2500);
  let after = await scan(page).catch(() => null);
  let kind: Outcome = after ? classify(after, true) : "unclear";
  for (const wait of [3500, 4000, 5000]) {
    if (kind !== "password_form" && kind !== "other") break;
    await sleep(wait);
    after = await scan(page).catch(() => null);
    kind = after ? classify(after, true) : "unclear";
  }
  if (kind === "password_form" || kind === "other") kind = "unclear";
  return { kind, after };
}

/** Short tag for what went wrong, kept with the check's moves. */
function errorTag(e: unknown): string {
  const m = String((e as Error)?.message ?? e).toLowerCase();
  if (/refused: this page isn'?t on/.test(m)) return "error:left_site";
  if (/execution context|detached|navigat/.test(m)) return "error:page_changed";
  if (/net::|err_|dns|connection|timeout|timed out/.test(m)) return "error:network";
  if (/session|browser|target closed|protocol/.test(m)) return "error:browser";
  return "error:other";
}

async function go(page: Page, url: string, allowed: string): Promise<boolean> {
  if (!hostAllowed(url, allowed)) return false;
  try {
    const res = await page.goto(url, { waitUntil: "networkidle2", timeout: 30_000 });
    return !res || res.status() < 400;
  } catch {
    try {
      const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20_000 });
      await sleep(2500);
      return !res || res.status() < 400;
    } catch {
      return false;
    }
  }
}

/** find.ts's browser actions on a Browser Run page. Never leaves the account's own domain. */
function puppeteerDriver(page: Page, allowed: string): Driver {
  return {
    async goto(url) {
      if (!hostAllowed(url, allowed)) return null;
      try {
        const res = await page.goto(url, { waitUntil: "networkidle2", timeout: 30_000 });
        return res ? res.status() : 0;
      } catch {
        try {
          const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20_000 });
          await sleep(2500);
          return res ? res.status() : 0;
        } catch {
          return null;
        }
      }
    },
    evaluate: async <T,>(js: string) => (await page.evaluate(js)) as T,
    click: (selector) => click(page, selector),
    url: () => page.url(),
  };
}

async function click(page: Page, selector: string) {
  const el = await page.$(selector).catch(() => null);
  if (!el) return false;
  await Promise.all([page.waitForNetworkIdle({ idleTime: 800, timeout: 20_000 }).catch(() => null), el.click().catch(() => null)]);
  return true;
}

async function typeInto(page: Page, selector: string, value: string, allowed: string) {
  if (!hostAllowed(page.url(), allowed)) throw new Error(`Refused: this page isn't on ${allowed}`);
  await page.click(selector, { clickCount: 3 });
  await page.type(selector, value, { delay: 40 + Math.floor(Math.random() * 60) });
}

/** Signs in once: the saved recipe first, then the toolbox. The password is sent at most once. */
async function signIn(page: Page, job: Job, say: (t: string) => Promise<void>, moves: string[] = []): Promise<SignInResult> {
  const site = job.site.name;
  const allowed = job.allowed_domain;
  let recipeFailed = false;
  const deadline = Date.now() + 210_000;

  // 1. the recipe BEraced already learned for this site
  if (job.steps.length) {
    moves.push("recipe");
    await say(`Using the sign-in steps BEraced already knows for ${site}`);
    let typedPassword = false;
    let ok = true;
    for (const s of job.steps) {
      if ("final_ok" in s || "done_if" in s) continue; // a sign-in recipe has neither; skip if one slipped in
      const r = await runStep(page, s, job).catch(() => "fail" as const);
      if ("fill" in s && usesSecret(s.value)) typedPassword = true;
      if (r === "fail") { ok = false; break; }
      if (r === "pause") return { kind: "needs_code", moves, found_by: "recipe", learned: [], recipe_failed: false, url: page.url() };
    }
    if (ok || typedPassword) {
      const { kind, after } = await readAnswer(page);
      if (kind === "unclear") moves.push(...seenTags(after));
      return { kind, moves, found_by: "recipe", learned: [], recipe_failed: !ok, url: page.url() };
    }
    recipeFailed = true; // the page changed before the password: find the way again
  }

  // 2. find the sign-in form (find.ts: the same code the local probe tests)
  const found = await findSignIn(puppeteerDriver(page, allowed), job.start_url, allowed, job.move_order ?? [], say, Math.max(30_000, deadline - Date.now()));
  moves.push(...found.moves);
  const cookie = found.cookie;
  const foundBy = found.found_by;
  const entry = found.entry;
  if (found.outcome !== "form" || !found.state) {
    const kind: Outcome = found.outcome === "signed_in" ? "signed_in" : found.outcome === "captcha" ? "captcha"
      : found.outcome === "blocked" ? "blocked" : found.outcome === "unreachable" ? "unreachable" : found.outcome === "other_domain" ? "other_domain" : "no_form";
    return { kind, moves, found_by: null, learned: [], recipe_failed: recipeFailed, url: found.other_domain ?? page.url() };
  }
  let state: PageState = found.state;

  // 3. the email or username, then (on two-page forms) Next
  const job2 = job;
  const userSel = state.user;
  let nextSel: string | null = null;
  await say(`Found ${site}'s sign-in form`);
  if (userSel) { await say("Entering your email or username"); await typeInto(page, userSel, job2.username, allowed); }
  if (!state.pass) {
    nextSel = state.next;
    moves.push(nextSel ? "next" : "enter");
    await say("Going on to the password page");
    if (nextSel) await click(page, nextSel);
    else await Promise.all([page.waitForNetworkIdle({ idleTime: 800, timeout: 20_000 }).catch(() => null), page.keyboard.press("Enter")]);
    let pwOption = false;
    for (let k = 0; k < 8; k++) {
      await sleep(1500);
      state = await scan(page);
      // sites that offer a code or a link first: open their password box instead (changes nothing)
      if (!state.pass && !pwOption && k >= 2) {
        const sel = await page.evaluate(PASSWORD_OPTION_JS).catch(() => null) as string | null;
        if (sel) { pwOption = true; moves.push("password_option"); await click(page, sel); continue; }
      }
      // the site wants a new password or account for this email: it has no account for it (never typed)
      if (offersSignUp(state)) return { kind: "no_account", moves, found_by: foundBy, learned: [], recipe_failed: recipeFailed, url: page.url() };
      if (state.pass) break;
      const kind = classify(state, false);
      if (kind === "needs_code" || kind === "no_account" || kind === "captcha") return { kind, moves, found_by: foundBy, learned: [], recipe_failed: recipeFailed, url: page.url() };
    }
    if (!state.pass) { moves.push(...seenTags(state)); return { kind: "no_form", moves, found_by: foundBy, learned: [], recipe_failed: recipeFailed, url: page.url() }; }
    if (!nextSel) nextSel = null;
  }

  // 4. the password, sent once
  const passSel = state.pass;
  const submitSel = state.submit;
  await say("Entering your saved password (sent once)");
  await typeInto(page, passSel, job2.password, allowed);
  if (submitSel) await click(page, submitSel);
  else await Promise.all([page.waitForNetworkIdle({ idleTime: 800, timeout: 20_000 }).catch(() => null), page.keyboard.press("Enter")]);
  const { kind, after } = await readAnswer(page);
  if (kind === "unclear") moves.push(...seenTags(after));
  await say(kind === "signed_in" ? `Signed in to ${site}` : kind === "password_refused" ? `${site} refused the saved password` : kind === "needs_code" ? `${site} asked for a sign-in code` : `Checking what ${site} answered`);
  const learned = kind === "signed_in" || kind === "needs_code"
    ? learnedSteps({ url: entry, cookie, user: userSel, next: userSel && nextSel ? nextSel : null, pass: passSel, submit: submitSel })
    : [];
  return { kind, moves, found_by: foundBy, learned, recipe_failed: recipeFailed, url: page.url() };
}

/** Reads a few account pages after signing in. Opens links only; never clicks anything. */
async function lookAround(page: Page, job: Job, say: (t: string) => Promise<void> = async () => {}): Promise<Findings> {
  const allowed = job.allowed_domain;
  const pages: PageState[] = [];
  const first = await scan(page).catch(() => null);
  if (first) pages.push(first);
  const deadline = Date.now() + 100_000;
  const queue = first ? settingsLinks(first, allowed) : [];
  const seen = new Set<string>(queue);
  for (let i = 0; i < queue.length && i < 6 && Date.now() < deadline; i++) {
    await say(`Reading ${new URL(queue[i]).pathname.replace(/\/$/, "") || "the account page"}`);
    if (!(await go(page, queue[i], allowed))) continue;
    const st = await scan(page).catch(() => null);
    if (!st) continue;
    pages.push(st);
    for (const more of settingsLinks(st, allowed, 2)) if (!seen.has(more) && queue.length < 6) { seen.add(more); queue.push(more); }
  }
  return findAbilities(pages, job.delete_url);
}

/**
 * A way to close the account from the site's public pages: a help page about deleting it, a privacy
 * request form or the privacy contact, and the site's change-password page (/.well-known/change-password).
 * Opens links only, on the account's own domain; never clicks a button.
 */
/** Where sites usually keep their privacy and help pages, tried when the home page links none. */
const CLOSE_PATHS = ["/privacy", "/privacy-policy", "/legal/privacy", "/privacy-notice", "/help", "/support", "/faq", "sub:help", "sub:support"];

async function findClose(page: Page, job: Job, say: (t: string) => Promise<void>): Promise<CloseWays> {
  const allowed = job.allowed_domain;
  const pages: PageState[] = [];
  const deadline = Date.now() + 90_000;
  await say(`Looking for ${job.site.name}'s help and privacy pages`);
  if (await go(page, `https://${allowed}/`, allowed)) {
    const home = await scan(page).catch(() => null);
    if (home) {
      pages.push(home);
      const queue = closeLinks(home, allowed);
      for (let i = 0; i < queue.length && Date.now() < deadline; i++) {
        if (!(await go(page, queue[i], allowed))) continue;
        const st = await scan(page).catch(() => null);
        if (!st) continue;
        pages.push(st);
        // a privacy policy often links the request form or the "delete your account" help page
        for (const more of closeLinks(st, allowed, 2)) if (!queue.includes(more) && queue.length < 5) queue.push(more);
      }
    }
  }
  let ways = findCloseWays(pages, allowed);
  // nothing linked from the home page: try the usual addresses of privacy and help pages
  if (!ways.help_page && !ways.privacy_form && !ways.privacy_email) {
    const tried = new Set(pages.map((p) => p.url.split("#")[0]));
    for (const url of CLOSE_PATHS.map((p) => p.startsWith("sub:") ? `https://${p.slice(4)}.${allowed}/` : `https://${allowed}${p}`)) {
      if (Date.now() > deadline || pages.length >= 8) break;
      if (tried.has(url) || !(await go(page, url, allowed))) continue;
      const st = await scan(page).catch(() => null);
      if (!st || /not found|404|page (doesn'?t|does not) exist/.test(st.bodyText.slice(0, 400))) continue;
      tried.add(st.url.split("#")[0]);
      pages.push(st);
      for (const more of closeLinks(st, allowed, 2)) {
        if (tried.has(more) || Date.now() > deadline || pages.length >= 8) continue;
        tried.add(more);
        if (!(await go(page, more, allowed))) continue;
        const st2 = await scan(page).catch(() => null);
        if (st2) pages.push(st2);
      }
      ways = findCloseWays(pages, allowed);
      if (ways.help_page || ways.privacy_form || ways.privacy_email) break;
    }
  }
  if (!ways.change_password && Date.now() < deadline) {
    // the standard address that sends you to a site's change-password page (W3C well-known URL)
    if (await go(page, `https://${allowed}/.well-known/change-password`, allowed)) {
      const url = page.url();
      if (hostAllowed(url, allowed) && !/\.well-known/.test(url)) {
        const st = await scan(page).catch(() => null);
        if (st && !/not found|404|page (doesn'?t|does not) exist/.test(st.bodyText.slice(0, 400))) ways.change_password = url.split("#")[0];
      }
    }
  }
  return ways;
}

function summary(kind: Outcome, f: Findings | null, site: string, url = ""): string {
  if (kind === "no_account") return `${site} says there's no account with your sign-in.`;
  if (kind === "password_refused") return `${site} refused the saved password.`;
  if (kind === "signed_in" && f) {
    const can = [f.can_delete === "yes" && "delete the account", f.can_remove_data === "yes" && "remove your personal details", f.can_change_password === "yes" && "change the password", f.can_export === "yes" && "download your data"].filter(Boolean);
    return can.length ? `${site}'s settings offer to ${can.join(", ")}.` : `BEraced didn't find a delete or privacy option in ${site}'s settings.`;
  }
  if (kind === "no_form") return `BEraced couldn't find ${site}'s sign-in page by itself. Show it the way once and it will remember it for everyone.`;
  if (kind === "unclear") return `${site} didn't say whether the sign-in worked. Show BEraced the way once so it learns what success looks like.`;
  if (kind === "unreachable") return `BEraced couldn't open ${site}.`;
  if (kind === "blocked") return `${site} turned BEraced's browser away. Show BEraced the way once, or check this one yourself.`;
  if (kind === "other_domain") {
    const who = signInProvider(url);
    return `${site} signs you in through ${who}, so BEraced doesn't send your password there. Sign in to ${site} with ${who} to close it or check its settings.`;
  }
  return "";
}

const PROBLEM: Record<Outcome, string> = {
  signed_in: "none", password_refused: "password_refused", no_account: "no_account", needs_code: "needs_code", captcha: "captcha",
  password_form: "other", email_first: "other", other: "other", no_form: "no_form", unclear: "unclear", unreachable: "unreachable",
  blocked: "blocked", other_domain: "other_domain",
};

async function report(h: Helpers, job: Job, r: SignInResult, f: Findings | null, taught: boolean, close: CloseWays | null = null) {
  await h.step.do("report", () => h.call("runner_builtin_report", {
    run_item_id: h.id,
    report: {
      signed_in: r.kind === "signed_in", problem: PROBLEM[r.kind],
      can_delete: f?.can_delete ?? "unknown", can_remove_data: f?.can_remove_data ?? "unknown", can_change_password: f?.can_change_password ?? "unknown",
      can_export: f?.can_export ?? "unknown", two_step: f?.two_step ?? "unknown", delete_page: f?.delete_page ?? "",
      summary: summary(r.kind, f, job.site.name, r.url), teach: r.kind === "no_form" || r.kind === "unclear" || r.kind === "blocked",
      close: close ?? undefined,
    },
    learned: r.learned, moves: r.moves, found_by: r.found_by, recipe_failed: r.recipe_failed, taught,
  }).then(() => true));
  await h.finish("done", undefined, { kind: "check_report", at: new Date().toISOString(), note: taught ? "taught by you" : "built-in" });
}

/** Tells the user what the robot is doing right now (shown live on the Dashboard). Never holds a secret. */
function say(h: Helpers) {
  let last = 0;
  return async (text: string) => {
    if (Date.now() - last < 1500) await sleep(1500 - (Date.now() - last)); // readable, not a blur
    last = Date.now();
    await h.call("runner_update", { run_item_id: h.id, current_step: text.slice(0, 200) }).catch(() => null);
  };
}

export async function builtinRun(h: Helpers, job: Job) {
  await h.step.do("tell", () => h.call("runner_update", { run_item_id: h.id, current_step: `Finding ${job.site.name}'s sign-in page` }).then(() => true));
  const r = await h.step.do("sign in", { retries: { limit: 0, delay: "1 second" }, timeout: "5 minutes" }, async () => {
    const moves: string[] = [];
    const { browser, page } = await h.attach(h.sessionId);
    try {
      await page.setViewport({ width: 1280, height: 800 });
      return await signIn(page, await h.getJob(), say(h), moves);
    } catch (e) {
      // keep the moves made so far and what went wrong; only a page that wouldn't load is "couldn't open"
      const tag = errorTag(e);
      return { kind: (tag === "error:network" && !moves.length ? "unreachable" : "other") as Outcome, moves: [...moves, tag], found_by: null, learned: [], recipe_failed: false, url: (e as Error).message.slice(0, 200) };
    } finally {
      browser.disconnect();
    }
  });
  let f: Findings | null = null;
  if (r.kind === "signed_in") {
    await h.step.do("tell 2", () => h.call("runner_update", { run_item_id: h.id, current_step: `Signed in. Reading ${job.site.name}'s account settings` }).then(() => true));
    f = await h.step.do("look around", { retries: { limit: 0, delay: "1 second" }, timeout: "3 minutes" }, async () => {
      const { browser, page } = await h.attach(h.sessionId);
      try {
        return await lookAround(page, job, say(h));
      } finally {
        browser.disconnect();
      }
    });
  }
  let close: CloseWays | null = null;
  if (r.kind !== "unreachable" && r.kind !== "no_account") {
    close = await h.step.do("find a way to close", { retries: { limit: 0, delay: "1 second" }, timeout: "3 minutes" }, async () => {
      const { browser, page } = await h.attach(h.sessionId);
      try {
        return await findClose(page, job, say(h));
      } catch {
        return null;
      } finally {
        browser.disconnect();
      }
    });
  }
  await report(h, job, r, f, false, close);
}

/**
 * "Show BEraced once": the user signs in in the live view while BEraced records the buttons they
 * press and which kind of box they type in (never what they type). The recording becomes the
 * site's sign-in recipe for everyone.
 */
export async function teachRun(h: Helpers, job: Job) {
  const allowed = job.allowed_domain;
  await h.step.do("open site", { retries: { limit: 1, delay: "5 seconds" }, timeout: "2 minutes" }, async () => {
    const { browser, page } = await h.attach(h.sessionId);
    try {
      await page.setViewport({ width: 1280, height: 800 });
      await go(page, job.start_url, allowed);
      await page.evaluate(RECORD_JS).catch(() => null);
      return true;
    } finally {
      browser.disconnect();
    }
  });
  await h.step.do("ask", () => h.tellWithView({ run_item_id: h.id, status: "needs_you", needs_you_reason: "teach",
    current_step: `Open the live view and sign in to ${job.site.name} yourself, the way you normally do. BEraced watches which buttons you press (not what you type). Then press Continue.` }));
  const events: Recorded[] = [];
  let ended: "ok" | "stopped" | "timeout" = "timeout";
  for (let k = 0; k < 8 && ended === "timeout"; k++) {
    const out = await h.step.do(`watch ${k}`, { retries: { limit: 0, delay: "1 second" }, timeout: "5 minutes" }, async () => {
      const got: Recorded[] = [];
      const { browser, page } = await h.attach(h.sessionId);
      try {
        let lastUrl = page.url();
        const until = Date.now() + 210_000;
        let n = 0;
        while (Date.now() < until) {
          await page.evaluate(RECORD_JS).catch(() => null);
          const recs = (await page.evaluate(COLLECT_JS).catch(() => [])) as Recorded[];
          got.push(...recs.map((e) => ({ ...e })));
          if (page.url() !== lastUrl) { lastUrl = page.url(); got.push({ t: "page", url: lastUrl }); }
          if (n++ % 5 === 0) {
            const st = await h.call<{ status: string }>("runner_poll", { run_item_id: h.id });
            if (st.status === "stopped") return { end: "stopped" as const, got };
            if (st.status === "running") return { end: "ok" as const, got };
          }
          await sleep(2000);
        }
        return { end: "timeout" as const, got };
      } finally {
        browser.disconnect();
      }
    });
    events.push(...out.got);
    ended = out.end;
  }
  if (ended !== "ok") {
    await h.finish("failed", ended === "stopped" ? "You stopped it" : "Waited 30 minutes for you to sign in");
    return;
  }
  const after = await h.step.do("after", async () => {
    const { browser, page } = await h.attach(h.sessionId);
    try {
      const st = await scan(page).catch(() => null);
      return { kind: st ? classify(st, true) : ("other" as PageKind), url: page.url() };
    } finally {
      browser.disconnect();
    }
  });
  const steps = stepsFromRecording(job.start_url, events, allowed);
  const signedIn = after.kind === "signed_in" || (after.kind === "other" && recordingUsable(steps));
  let f: Findings | null = null;
  if (signedIn) {
    f = await h.step.do("look around", { retries: { limit: 0, delay: "1 second" }, timeout: "3 minutes" }, async () => {
      const { browser, page } = await h.attach(h.sessionId);
      try {
        return await lookAround(page, job, say(h));
      } finally {
        browser.disconnect();
      }
    });
  }
  await report(h, job, {
    kind: signedIn ? "signed_in" : after.kind === "password_form" ? "unclear" : after.kind,
    moves: ["taught"], found_by: "taught", learned: signedIn && recordingUsable(steps) ? steps : [], recipe_failed: false, url: after.url,
  }, f, true);
}
