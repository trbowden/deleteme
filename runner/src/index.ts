// DeleteMe runner Worker.
//   POST /start  (signed by the Supabase function with RUNNER_SECRET) -> starts a SiteRun workflow
// The workflow asks the automation function for the job (recipe steps and the credential),
// runs the steps in a Browser Run session, reports each step, pauses for the user when needed,
// and reports the outcome. Credentials live only in memory for the run and are never logged.
import puppeteer, { type Browser, type Page } from "@cloudflare/puppeteer";
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { describeStep, fillValue, hostAllowed, usesSecret, type Job, type Step } from "./recipe";

interface Env {
  BROWSER: Fetcher;
  RUN: Workflow;
  RUNNER_SECRET: string;
  SUPABASE_FN_URL: string;
}

type Params = { run_item_id: string; delay_seconds: number; watched: boolean };

const USER_WAIT_MS = 30 * 60 * 1000;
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
  async run(event: WorkflowEvent<Params>, step: WorkflowStep) {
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

    const sessionId = await step.do("open browser", async () => {
      const browser = await puppeteer.launch(env.BROWSER, { keep_alive: KEEP_ALIVE_MS });
      const sid = browser.sessionId();
      // Live View for this session: the user can watch and take over (MFA, CAPTCHA)
      const live = `https://live.browser.run/ui/inspector?session=${encodeURIComponent(sid)}`;
      await call(env, "runner_update", { run_item_id: id, status: "running", browser_session_id: sid, live_view_url: live, current_step: "Opened a private browser" });
      browser.disconnect();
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
        await step.do(`pause ${i} tell user`, () => tell(env, "runner_update", { run_item_id: id, status: "needs_you", needs_you_reason: reason }));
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
      if (status === "final_ok" && !job.unattended_final_ok) {
        await step.do(`final ${i} ask`, () => tell(env, "runner_update", { run_item_id: id, status: "waiting_final_ok", current_step: label }));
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

async function closeSession(env: Env, sessionId: string) {
  try {
    const { browser } = await attach(env, sessionId);
    await browser.close();
  } catch {
    /* already gone */
  }
}

type StepResult = "ok" | "stopped" | "pause" | "final_ok" | "fail" | { outcome: "done" | "deactivated" };

async function runStep(page: Page, s: Step, job: Job): Promise<StepResult> {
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
    return new Response("DeleteMe runner", { status: 200 });
  },
};
