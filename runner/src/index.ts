// BEraced runner Worker.
//   POST /start  (signed by the Supabase function with RUNNER_SECRET) -> starts a SiteRun workflow
// The workflow asks the automation function for the job (recipe steps and the credential),
// runs the steps in a Browser Run session, reports each step, pauses for the user when needed,
// and reports the outcome. Credentials live only in memory for the run and are never logged.
import puppeteer, { type Browser, type Page } from "@cloudflare/puppeteer";
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { describeStep, fillValue, hostAllowed, usesSecret, type AgentAction, type Job, type Step } from "./recipe";
import { OBSERVE_JS, type Observation } from "./observe";
import { builtinRun, teachRun } from "./builtin";

interface Env {
  BROWSER: Fetcher;
  RUN: Workflow;
  RUNNER_SECRET: string;
  SUPABASE_FN_URL: string;
}

type Params = { run_item_id: string; delay_seconds: number; watched: boolean };

const USER_WAIT_MS = 30 * 60 * 1000;
const MAX_TURNS = 46; // the automation function stops Claude at 45
const KEEP_ALIVE_MS = 600_000; // Browser Run keeps an idle session this long between reconnects

async function hmacHex(secret: string, body: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(body)));
  return Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function call<T = Record<string, unknown>>(env: Env, action: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${env.SUPABASE_FN_URL}/automation`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-runner-secret": env.RUNNER_SECRET },
    body: JSON.stringify({ action, ...body }),
  });
  const out = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(out.error ?? `automation answered ${res.status}`);
  return out;
}

/** call() for steps: returns a serializable value so the workflow can store the step result. */
async function tell(env: Env, action: string, body: Record<string, unknown>): Promise<boolean> {
  await call(env, action, body);
  return true;
}

async function attach(env: Env, sessionId: string): Promise<{ browser: Browser; page: Page }> {
  const browser = await puppeteer.connect(env.BROWSER, sessionId);
  const pages = await browser.pages();
  const page = pages[0] ?? (await browser.newPage());
  return { browser, page };
}

/**
 * A Live View link for the run's page (Browser Run's Cloudflare.getLiveView over CDP). "tab" mode
 * shows and controls that one page, so the user can type a code or solve a CAPTCHA. The link is a
 * credential and must be opened within an hour, so a fresh one is made at each hand-over.
 */
async function liveView(env: Env, sessionId: string): Promise<string | null> {
  const { browser, page } = await attach(env, sessionId);
  try {
    const cdp = await page.createCDPSession();
    // a Browser Run command, not in puppeteer's CDP types
    const r = (await (cdp as unknown as { send(m: string, p: unknown): Promise<unknown> }).send("Cloudflare.getLiveView", { mode: "tab", expiresInMs: 3_600_000 })) as { devtoolsFrontendUrl?: string };
    return r.devtoolsFrontendUrl ?? null;
  } catch (e) {
    console.error("live view", (e as Error).message);
    return null;
  } finally {
    browser.disconnect();
  }
}

/** runner_update with a fresh Live View link, for the moments the user needs to look. */
async function tellWithView(env: Env, sessionId: string, body: Record<string, unknown>): Promise<boolean> {
  const live = await liveView(env, sessionId);
  await call(env, "runner_update", live ? { ...body, live_view_url: live } : body);
  return true;
}

async function anyVisible(page: Page, selectors: string[] = []): Promise<boolean> {
  for (const s of selectors) {
    try {
      if (await page.$(s)) return true;
    } catch {
      /* invalid selector: ignore */
    }
  }
  return false;
}

export class SiteRun extends WorkflowEntrypoint<Env, Params> {
  /**
   * Claude-guided run: each turn the page is observed (screenshot + numbered elements), the
   * automation function asks Claude for one action, and the runner performs it. Irreversible
   * clicks wait for the user's OK; codes and CAPTCHAs are handed to the user. Passwords are
   * filled in here from the job, only on the account's own domain, and never sent to Claude.
   */
  async claudeRun(
    step: WorkflowStep, id: string, sessionId: string, job: Job, getJob: () => Promise<Job>,
    finish: ClaudeRunHelpers["finish"], waitForUser: ClaudeRunHelpers["waitForUser"],
  ) {
    const env = this.env;
    await step.do("open site", { retries: { limit: 1, delay: "5 seconds" }, timeout: "2 minutes" }, async () => {
      const { browser, page } = await attach(env, sessionId);
      try {
        await page.setViewport({ width: 1280, height: 800 });
        if (!hostAllowed(job.start_url, job.allowed_domain)) throw new Error("Start page is not on the account's domain");
        await page.goto(job.start_url, { waitUntil: "networkidle2", timeout: 60_000 });
        return true;
      } finally {
        browser.disconnect();
      }
    });
    let lastResult = `Opened ${job.start_url}`;
    let approved = false;
    for (let n = 0; n < MAX_TURNS; n++) {
      // no retries: each call adds a step to the run's record
      const decided = await step.do(`assistant ${n}`, { retries: { limit: 0, delay: "1 second" }, timeout: "4 minutes" }, async () => {
        const st = await call<{ status: string }>(env, "runner_poll", { run_item_id: id });
        if (st.status === "stopped") return { stopped: true as const };
        const { browser, page } = await attach(env, sessionId);
        try {
          const observation = (await page.evaluate(OBSERVE_JS)) as Observation;
          const screenshot = (await page.screenshot({ type: "jpeg", quality: 55, encoding: "base64" })) as string;
          const out = await call<{ action: AgentAction }>(env, "runner_ai_next", { run_item_id: id, observation, screenshot, last_result: lastResult, approved });
          return { action: out.action };
        } finally {
          browser.disconnect();
        }
      });
      approved = false;
      if ("stopped" in decided) return;
      const a = decided.action;

      if (a.kind === "give_up") {
        await finish("failed", a.reason || "BEraced's assistant couldn't finish on this site");
        return;
      }
      if (a.kind === "done" && job.action === "sign_in_check") {
        // a look-only check: BEraced already saved the report; there is no page result to confirm
        await finish("done", undefined, { kind: "check_report", at: new Date().toISOString() });
        return;
      }
      if (a.kind === "done") {
        const seen = await step.do(`verify ${n}`, async () => {
          const { browser, page } = await attach(env, sessionId);
          try {
            // visible text only: a phrase sitting in hidden markup or a script doesn't count
            const text = (await page.evaluate("document.body ? document.body.innerText : ''")) as string;
            return a.confirmation_text.trim().length > 0 && text.toLowerCase().includes(a.confirmation_text.trim().toLowerCase());
          } finally {
            browser.disconnect();
          }
        });
        if (seen) {
          await finish(a.outcome, undefined, { kind: "page_check", at: new Date().toISOString(), note: a.confirmation_text });
          return;
        }
        lastResult = `The phrase "${a.confirmation_text}" isn't on the page, so it isn't confirmed yet.`;
        continue;
      }
      if (a.kind === "ask_user") {
        await step.do(`ask ${n}`, () => tellWithView(env, sessionId, { run_item_id: id, status: "needs_you", needs_you_reason: a.reason, current_step: a.message }));
        const r = await waitForUser(`ask ${n}`, async () => (await call<{ status: string }>(env, "runner_poll", { run_item_id: id })).status === "running");
        if (r !== "ok") {
          await finish("failed", r === "stopped" ? "You stopped the run" : "Waited 30 minutes for you");
          return;
        }
        lastResult = "The user says they finished that step.";
        continue;
      }
      if (a.kind === "click" && a.needs_ok) {
        await step.do(`final ${n} ask`, () => tellWithView(env, sessionId, { run_item_id: id, status: "waiting_final_ok", current_step: a.label }));
        const r = await waitForUser(`final ${n}`, async () => (await call<{ status: string }>(env, "runner_poll", { run_item_id: id })).status === "running");
        if (r !== "ok") {
          await finish("failed", r === "stopped" ? "You stopped the run before the final step" : "No OK for the final step within 30 minutes");
          return;
        }
        approved = true;
      }
      lastResult = await step.do(`do ${n}`, { retries: { limit: 0, delay: "1 second" }, timeout: "2 minutes" }, async () => {
        const { browser, page } = await attach(env, sessionId);
        try {
          return await perform(page, a, a.kind === "type" && a.value_ref !== "text" ? await getJob() : job);
        } catch (e) {
          return `Failed: ${(e as Error).message.slice(0, 200)}`;
        } finally {
          browser.disconnect();
        }
      });
    }
    await finish("failed", "BEraced's assistant ran out of steps");
  }

  async run(event: WorkflowEvent<Params>, step: WorkflowStep) {
    try {
      await this.runSteps(event, step);
    } catch (e) {
      // a step that ran out of retries: tell BEraced, or the run would show "Running" forever
      const msg = friendlyError((e as Error).message ?? String(e));
      await step.do("report error", () => tell(this.env, "runner_finish", { run_item_id: event.payload.run_item_id, outcome: "failed", error: msg }));
    }
  }

  async runSteps(event: WorkflowEvent<Params>, step: WorkflowStep) {
    const { run_item_id: id, delay_seconds } = event.payload;
    const env = this.env;
    if (delay_seconds > 0) await step.sleep("pause between sites", `${delay_seconds} seconds`);

    const finish = (outcome: "done" | "deactivated" | "failed", error?: string, evidence?: unknown) =>
      step.do(`finish ${outcome}`, () => tell(env, "runner_finish", { run_item_id: id, outcome, error, evidence }));

    // The job (with the credential) is fetched inside each step that needs it and never
    // returned from a step, so it is never persisted in the workflow's state.
    const getJob = () => call<Job>(env, "runner_job", { run_item_id: id });
    let job: Job;
    try {
      job = await getJob();
    } catch (e) {
      await finish("failed", `Couldn't start: ${(e as Error).message}`);
      return;
    }
    const steps = job.steps;

    // more checks now run side by side: if Cloudflare's browsers are all busy, wait and try again
    const sessionId = await step.do("open browser", { retries: { limit: 8, delay: "30 seconds", backoff: "exponential" }, timeout: "2 minutes" }, async () => {
      const browser = await puppeteer.launch(env.BROWSER, { keep_alive: KEEP_ALIVE_MS });
      const sid = browser.sessionId();
      if ((await browser.pages()).length === 0) await browser.newPage();
      browser.disconnect();
      // Live View for this session: the user can watch and take over (MFA, CAPTCHA)
      await tellWithView(env, sid, { run_item_id: id, status: "running", browser_session_id: sid, current_step: "Opened a private browser" });
      return sid;
    });

    const waitForUser = async (label: string, check: () => Promise<boolean>) => {
      const deadline = Date.now() + USER_WAIT_MS;
      let n = 0;
      while (Date.now() < deadline) {
        const done = await step.do(`${label} check ${n}`, async () => {
          const st = await call<{ status: string }>(env, "runner_poll", { run_item_id: id });
          if (st.status === "stopped") return "stopped";
          return (await check()) ? "ok" : "wait";
        });
        if (done === "stopped") return "stopped";
        if (done === "ok") return "ok";
        await step.sleep(`${label} wait ${n++}`, "20 seconds");
      }
      return "timeout";
    };

    if (job.mode === "builtin" || job.mode === "teach") {
      const helpers = { env, step, id, sessionId, getJob, finish, waitForUser, attach: (sid: string) => attach(env, sid), tellWithView: (b: Record<string, unknown>) => tellWithView(env, sessionId, b), call: <T,>(a: string, b: Record<string, unknown>) => call<T>(env, a, b) };
      if (job.mode === "builtin") await builtinRun(helpers, job);
      else await teachRun(helpers, job);
      await closeSession(env, sessionId);
      return;
    }

    if (job.mode === "claude") {
      await this.claudeRun(step, id, sessionId, job, getJob, finish, waitForUser);
      await closeSession(env, sessionId);
      return;
    }

    for (const [i, s] of steps.entries()) {
      const label = describeStep(s);
      const status = await step.do(`step ${i}`, { retries: { limit: 1, delay: "5 seconds" }, timeout: "2 minutes" }, async () => {
        const st = await call<{ status: string }>(env, "runner_poll", { run_item_id: id });
        if (st.status === "stopped") return "stopped";
        await call(env, "runner_update", { run_item_id: id, current_step: label });
        const { browser, page } = await attach(env, sessionId);
        try {
          return await runStep(page, s as Step, await getJob());
        } finally {
          browser.disconnect();
        }
      });
      if (status === "stopped") {
        await closeSession(env, sessionId);
        return;
      }
      if (status === "pause") {
        const reason = await step.do(`pause ${i} reason`, async () => {
          const { browser, page } = await attach(env, sessionId);
          try {
            const p = (s as Extract<Step, { pause_if: unknown }>).pause_if;
            return (await anyVisible(page, p.mfa)) ? "mfa" : "captcha";
          } finally {
            browser.disconnect();
          }
        });
        await step.do(`pause ${i} tell user`, () => tellWithView(env, sessionId, { run_item_id: id, status: "needs_you", needs_you_reason: reason }));
        const r = await waitForUser(`pause ${i}`, async () => {
          const { browser, page } = await attach(env, sessionId);
          try {
            const p = (s as Extract<Step, { pause_if: unknown }>).pause_if;
            return !(await anyVisible(page, [...(p.mfa ?? []), ...(p.captcha ?? [])]));
          } finally {
            browser.disconnect();
          }
        });
        if (r !== "ok") {
          await finish("failed", r === "stopped" ? "You stopped the run" : "Waited 30 minutes for a sign-in code or CAPTCHA");
          await closeSession(env, sessionId);
          return;
        }
        await step.do(`pause ${i} resume`, () => tell(env, "runner_update", { run_item_id: id, status: "running", current_step: "Continuing" }));
      }
      if (typeof status === "object" && status && "ask_user" in status) {
        await step.do(`ask ${i} tell user`, () => tellWithView(env, sessionId, { run_item_id: id, status: "needs_you", needs_you_reason: status.ask_user, current_step: label }));
        const r = await waitForUser(`ask ${i}`, async () => {
          const st = await call<{ status: string }>(env, "runner_poll", { run_item_id: id });
          return st.status === "running";
        });
        if (r !== "ok") {
          await finish("failed", r === "stopped" ? "You stopped the run" : "Waited 30 minutes for you");
          await closeSession(env, sessionId);
          return;
        }
        continue;
      }
      if (status === "final_ok" && !job.unattended_final_ok) {
        await step.do(`final ${i} ask`, () => tellWithView(env, sessionId, { run_item_id: id, status: "waiting_final_ok", current_step: label }));
        const r = await waitForUser(`final ${i}`, async () => {
          const st = await call<{ status: string }>(env, "runner_poll", { run_item_id: id });
          return st.status === "running";
        });
        if (r !== "ok") {
          await finish("failed", r === "stopped" ? "You stopped the run before the final step" : "No OK for the final step within 30 minutes");
          await closeSession(env, sessionId);
          return;
        }
      }
      if (typeof status === "object" && status && "outcome" in status) {
        await finish(status.outcome as "done" | "deactivated", undefined, { kind: "page_check", at: new Date().toISOString(), note: label });
        await closeSession(env, sessionId);
        return;
      }
      if (status === "fail") {
        await finish("failed", `${label}: the page didn't look as expected (the site may have changed)`);
        await closeSession(env, sessionId);
        return;
      }
    }
    await finish("failed", "The steps ended without confirming success");
    await closeSession(env, sessionId);
  }
}

export interface ClaudeRunHelpers {
  finish: (outcome: "done" | "deactivated" | "failed", error?: string, evidence?: unknown) => Promise<boolean>;
  waitForUser: (label: string, check: () => Promise<boolean>) => Promise<"ok" | "stopped" | "timeout">;
}

/** Browser errors in words a user can act on (never includes a secret: these are page or network errors). */
export function friendlyError(raw: string): string {
  const m = raw.slice(0, 300);
  if (/ERR_BLOCKED_BY_CLIENT/.test(m)) return `The robot's browser isn't allowed to open this site (${m}). Use the guided steps instead.`;
  if (/ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_REFUSED|ERR_CONNECTION_TIMED_OUT|ERR_ADDRESS_UNREACHABLE/.test(m)) return `The site didn't answer; it may no longer exist (${m}).`;
  if (/ERR_CERT|SSL/.test(m)) return `The site's security certificate is broken (${m}).`;
  if (/timeout|Timeout|timed out/.test(m)) return `The site took too long to load (${m}).`;
  return `The robot stopped: ${m}`;
}

async function closeSession(env: Env, sessionId: string) {
  try {
    const { browser } = await attach(env, sessionId);
    await browser.close();
  } catch {
    /* already gone */
  }
}

export type StepResult = "ok" | "stopped" | "pause" | "final_ok" | "fail" | { outcome: "done" | "deactivated" } | { ask_user: string };

export async function runStep(page: Page, s: Step, job: Job): Promise<StepResult> {
  if ("goto" in s) {
    const url = fillValue(s.goto, job);
    if (!hostAllowed(url, job.allowed_domain)) return "fail";
    await page.goto(url, { waitUntil: "networkidle2", timeout: 60_000 });
    return "ok";
  }
  if ("fill" in s) {
    if (usesSecret(s.value) && !hostAllowed(page.url(), job.allowed_domain)) return "fail"; // phishing guard
    await page.waitForSelector(s.fill, { timeout: 30_000 });
    await page.click(s.fill, { clickCount: 3 });
    await page.type(s.fill, fillValue(s.value, job), { delay: 40 + Math.floor(Math.random() * 60) });
    if (s.submit) await Promise.all([page.waitForNetworkIdle({ idleTime: 800, timeout: 30_000 }).catch(() => null), page.keyboard.press("Enter")]);
    return "ok";
  }
  if ("click" in s) {
    const el = await page.waitForSelector(s.click, { timeout: s.optional ? 5000 : 30_000 }).catch(() => null);
    if (!el) return s.optional ? "ok" : "fail";
    await Promise.all([page.waitForNetworkIdle({ idleTime: 800, timeout: 30_000 }).catch(() => null), el.click()]);
    return "ok";
  }
  if ("wait_for" in s) {
    const el = await page.waitForSelector(s.wait_for, { timeout: s.timeout_ms ?? 30_000 }).catch(() => null);
    return el ? "ok" : "fail";
  }
  if ("expect_url" in s) return new RegExp(s.expect_url).test(page.url()) ? "ok" : "fail";
  if ("pause_if" in s) return (await anyVisible(page, [...(s.pause_if.mfa ?? []), ...(s.pause_if.captcha ?? [])])) ? "pause" : "ok";
  if ("final_ok" in s) return "final_ok";
  if ("ask_user" in s) return (await page.content()).toLowerCase().includes(s.if_text.toLowerCase()) ? { ask_user: s.ask_user } : "ok";
  if ("wait_ms" in s) {
    await new Promise((r) => setTimeout(r, Math.min(20_000, s.wait_ms)));
    return "ok";
  }
  if ("screenshot" in s) return "ok"; // session recording keeps the evidence; see README
  if ("done_if" in s) {
    const ok = s.done_if.startsWith("text=")
      ? (await page.content()).toLowerCase().includes(s.done_if.slice(5).toLowerCase())
      : Boolean(await page.$(s.done_if));
    return ok ? { outcome: s.outcome ?? "done" } : "fail";
  }
  return "fail";
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === "POST" && url.pathname === "/start") {
      const body = await req.text();
      if ((req.headers.get("x-signature") ?? "") !== (await hmacHex(env.RUNNER_SECRET, body))) return new Response("Not allowed", { status: 401 });
      const p = JSON.parse(body) as Params & { at: number };
      if (Math.abs(Date.now() - p.at) > 5 * 60_000) return new Response("Expired", { status: 401 });
      await env.RUN.create({ id: p.run_item_id, params: { run_item_id: p.run_item_id, delay_seconds: p.delay_seconds, watched: p.watched } });
      return Response.json({ ok: true });
    }
    return new Response("BEraced runner", { status: 200 });
  },
};

/** Performs one Claude action and describes what happened (never including a secret). */
async function perform(page: Page, a: AgentAction, job: Job): Promise<string> {
  const find = async (i: number, selector: string) =>
    (await page.$(`[data-beraced-idx="${i}"]`)) ?? (await page.waitForSelector(selector, { timeout: 10_000 }).catch(() => null));
  switch (a.kind) {
    case "click": {
      const el = await find(a.i, a.selector);
      if (!el) return "That element is gone from the page.";
      await Promise.all([page.waitForNetworkIdle({ idleTime: 800, timeout: 30_000 }).catch(() => null), el.click()]);
      return `Clicked. Now at ${page.url()}`;
    }
    case "type": {
      const el = await find(a.i, a.selector);
      if (!el) return "That field is gone from the page.";
      const value = a.value_ref === "username" ? job.username : a.value_ref === "password" ? job.password
        : a.value_ref === "new_password" ? (job.new_password ?? "") : (a.text ?? "");
      if (a.value_ref !== "text" && !hostAllowed(page.url(), job.allowed_domain)) return `Refused: this page isn't on ${job.allowed_domain}.`;
      if (!value) return `There is no ${a.value_ref.replace("_", " ")} on file.`;
      await el.click({ clickCount: 3 });
      await el.type(value, { delay: 40 + Math.floor(Math.random() * 60) });
      if (a.submit) await Promise.all([page.waitForNetworkIdle({ idleTime: 800, timeout: 30_000 }).catch(() => null), page.keyboard.press("Enter")]);
      return `Typed the ${a.value_ref === "text" ? "text" : a.value_ref.replace("_", " ")}${a.submit ? " and pressed Enter" : ""}. Now at ${page.url()}`;
    }
    case "goto":
      if (!hostAllowed(a.url, job.allowed_domain)) return `Refused: only pages on ${job.allowed_domain}.`;
      await page.goto(a.url, { waitUntil: "networkidle2", timeout: 60_000 });
      return `Opened ${page.url()}`;
    case "scroll":
      await page.evaluate(a.direction === "down" ? "window.scrollBy(0, window.innerHeight * 0.8)" : "window.scrollBy(0, -window.innerHeight * 0.8)");
      return "Scrolled.";
    case "wait":
      await new Promise((r) => setTimeout(r, a.seconds * 1000));
      return "Waited.";
    default:
      return "Nothing to do.";
  }
}
