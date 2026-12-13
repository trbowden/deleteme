// The built-in sign-in check and "Show BEraced once" (teach) runs. No AI: see signin.ts.
// Each workflow step attaches to the run's browser session, works, and returns only plain results:
// never the password, which is fetched inside the step that types it (getJob) and never stored.
import type { Browser, Page } from "@cloudflare/puppeteer";
import type { WorkflowStep } from "cloudflare:workers";
import { hostAllowed, usesSecret, type Job, type Step } from "./recipe";
import {
  classify, COLLECT_JS, findAbilities, learnedSteps, movesFor, RECORD_JS, recordingUsable, sameSite, SCAN_JS, settingsLinks,
  signInLinks, stepsFromRecording, type Findings, type PageKind, type PageState, type Recorded,
} from "./signin";
import { runStep } from "./index";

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

type Outcome = PageKind | "no_form" | "unclear" | "unreachable";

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
  return (await page.evaluate(SCAN_JS)) as PageState;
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
async function signIn(page: Page, job: Job, say: (t: string) => Promise<void>): Promise<SignInResult> {
  const site = job.site.name;
  const allowed = job.allowed_domain;
  const moves: string[] = [];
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
      await sleep(2500);
      let kind: Outcome = classify(await scan(page), true);
      if (kind === "password_form") { await sleep(3000); kind = classify(await scan(page), true); }
      return { kind: kind === "password_form" ? "unclear" : kind, moves, found_by: "recipe", learned: [], recipe_failed: !ok, url: page.url() };
    }
    recipeFailed = true; // the page changed before the password: find the way again
  }

  // 2. find the sign-in form
  const order = movesFor(allowed.replace(/^www\./, ""), job.move_order ?? []);
  let mi = 0;
  let cookie: string | null = null;
  let foundBy: string | null = null;
  let entry = job.start_url;
  const linksTried = new Set<string>();
  const framesTried = new Set<string>();
  await say(`Opening ${new URL(job.start_url).hostname}`);
  if (!(await go(page, job.start_url, allowed))) moves.push("start_failed");
  let state = await scan(page).catch(() => null);
  for (let n = 0; n < 16 && Date.now() < deadline; n++) {
    if (!state) state = await scan(page).catch(() => null);
    if (!state) { await sleep(1500); continue; }
    if (state.captcha || classify(state, false) === "captcha") return { kind: "captcha", moves, found_by: foundBy, learned: [], recipe_failed: recipeFailed, url: page.url() };
    if (state.cookie && !cookie) {
      cookie = state.cookie;
      moves.push("cookies");
      await say(`Closing ${site}'s cookie notice`);
      await click(page, state.cookie);
      await sleep(800);
      state = null;
      continue;
    }
    if (state.user || state.pass) break;
    if (n === 0) {
      moves.push("wait"); // pages that draw their form after loading
      await sleep(3000);
      state = null;
      continue;
    }
    const frame = state.frames?.find((f) => sameSite(f, allowed) && /log.?in|sign.?in|auth|account|sso/i.test(f) && !framesTried.has(f));
    if (frame) {
      framesTried.add(frame);
      moves.push("frame");
      await say("Opening the sign-in box inside the page");
      foundBy = "frame";
      entry = frame;
      await go(page, frame, allowed);
      state = null;
      continue;
    }
    const link = linksTried.size < 3 ? signInLinks(state, allowed).find((l) => !linksTried.has(l.selector)) : undefined;
    if (link) {
      linksTried.add(link.selector);
      moves.push("signin_link");
      await say(`Following ${site}'s own sign-in link`);
      foundBy = "signin_link";
      if (link.href) await go(page, link.href, allowed);
      else await click(page, link.selector);
      await sleep(1500);
      entry = page.url();
      state = null;
      continue;
    }
    const m = order[mi++];
    if (!m) break;
    moves.push(m.name);
    await say(`Looking for the sign-in page at ${new URL(m.url).hostname}${new URL(m.url).pathname === "/" ? "" : new URL(m.url).pathname}`);
    foundBy = m.name;
    entry = m.url;
    if (!(await go(page, m.url, allowed))) { state = { ...state, user: null, pass: null, frames: [], signInLinks: [] }; continue; }
    await sleep(1000);
    state = null;
  }
  if (!state || !(state.user || state.pass)) {
    const kind: Outcome = state && state.signOut ? "signed_in" : "no_form";
    return { kind, moves, found_by: null, learned: [], recipe_failed: recipeFailed, url: page.url() };
  }
  if (!hostAllowed(page.url(), allowed)) return { kind: "no_form", moves, found_by: foundBy, learned: [], recipe_failed: recipeFailed, url: page.url() };
  if (page.url() !== entry) entry = page.url();
  if (foundBy === null) foundBy = "start";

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
    for (let k = 0; k < 6; k++) {
      await sleep(1500);
      state = await scan(page);
      if (state.pass) break;
      const kind = classify(state, false);
      if (kind === "needs_code" || kind === "no_account" || kind === "captcha") return { kind, moves, found_by: foundBy, learned: [], recipe_failed: recipeFailed, url: page.url() };
    }
    if (!state.pass) return { kind: "no_form", moves, found_by: foundBy, learned: [], recipe_failed: recipeFailed, url: page.url() };
    if (!nextSel) nextSel = null;
  }

  // 4. the password, sent once
  const passSel = state.pass;
  const submitSel = state.submit;
  await say("Entering your saved password (sent once)");
  await typeInto(page, passSel, job2.password, allowed);
  if (submitSel) await click(page, submitSel);
  else await Promise.all([page.waitForNetworkIdle({ idleTime: 800, timeout: 20_000 }).catch(() => null), page.keyboard.press("Enter")]);
  await sleep(2500);
  let after = await scan(page).catch(() => null);
  let kind: Outcome = after ? classify(after, true) : "unclear";
  if (kind === "password_form" || kind === "other") {
    await sleep(3500);
    after = await scan(page).catch(() => null);
    kind = after ? classify(after, true) : "unclear";
  }
  if (kind === "password_form" || kind === "other") kind = "unclear";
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

function summary(kind: Outcome, f: Findings | null, site: string): string {
  if (kind === "signed_in" && f) {
    const can = [f.can_delete === "yes" && "delete the account", f.can_remove_data === "yes" && "remove your personal details", f.can_change_password === "yes" && "change the password", f.can_export === "yes" && "download your data"].filter(Boolean);
    return can.length ? `${site}'s settings offer to ${can.join(", ")}.` : `BEraced didn't find a delete or privacy option in ${site}'s settings.`;
  }
  if (kind === "no_form") return `BEraced couldn't find ${site}'s sign-in page by itself. Show it the way once and it will remember it for everyone.`;
  if (kind === "unclear") return `${site} didn't say whether the sign-in worked. Show BEraced the way once so it learns what success looks like.`;
  if (kind === "unreachable") return `BEraced couldn't open ${site}.`;
  return "";
}

const PROBLEM: Record<Outcome, string> = {
  signed_in: "none", password_refused: "password_refused", no_account: "no_account", needs_code: "needs_code", captcha: "captcha",
  password_form: "other", email_first: "other", other: "other", no_form: "other", unclear: "other", unreachable: "blocked",
};

async function report(h: Helpers, job: Job, r: SignInResult, f: Findings | null, taught: boolean) {
  await h.step.do("report", () => h.call("runner_builtin_report", {
    run_item_id: h.id,
    report: {
      signed_in: r.kind === "signed_in", problem: PROBLEM[r.kind],
      can_delete: f?.can_delete ?? "unknown", can_remove_data: f?.can_remove_data ?? "unknown", can_change_password: f?.can_change_password ?? "unknown",
      can_export: f?.can_export ?? "unknown", two_step: f?.two_step ?? "unknown", delete_page: f?.delete_page ?? "",
      summary: summary(r.kind, f, job.site.name), teach: r.kind === "no_form" || r.kind === "unclear",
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
    const { browser, page } = await h.attach(h.sessionId);
    try {
      await page.setViewport({ width: 1280, height: 800 });
      return await signIn(page, await h.getJob(), say(h));
    } catch (e) {
      return { kind: "unreachable" as Outcome, moves: [], found_by: null, learned: [], recipe_failed: false, url: (e as Error).message.slice(0, 200) };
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
  await report(h, job, r, f, false);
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
