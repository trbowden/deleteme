// Local probe of the built-in sign-in finder: runs runner/src/find.ts (the same code the runner uses)
// in local Chromium against a list of public sites and counts how often it reaches the sign-in form.
// It never types anything and never submits a form. Usage (from the repo root):
//   bun runner/probe/probe.ts [runner/probe/sites.txt] [concurrency]
// Writes runner/probe/results.json (not committed).
import { chromium, type Page } from "playwright";
import { readFileSync, writeFileSync } from "node:fs";
import { findSignIn, type Driver, type FindOutcome } from "../src/find";
import { classify } from "../src/signin";

const file = process.argv[2] ?? new URL("./sites.txt", import.meta.url).pathname;
const conc = Number(process.argv[3] ?? 8);
const only = process.env.ONLY?.split(",");
const sites = readFileSync(file, "utf8").split("\n").map((s) => s.trim()).filter((s) => s && !s.startsWith("#")).filter((s) => !only || only.includes(s));

// The account's own domain, as the runner gets it (accounts.domain): the site's name without www or
// other subdomains, so links to login.<domain> or <domain> itself count as the same site.
const SECOND = /^(co|com|org|net|gov|ac|edu)\.[a-z]{2}$/;
function baseDomain(host: string): string {
  const p = host.toLowerCase().split(".");
  return p.slice(SECOND.test(p.slice(-2).join(".")) ? -3 : -2).join(".");
}

function driver(page: Page): Driver {
  return {
    async goto(url) {
      try {
        const r = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25_000 });
        await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => null);
        return r ? r.status() : 0;
      } catch {
        return null;
      }
    },
    async evaluate<T>(js: string) {
      return (await page.evaluate(js)) as T;
    },
    async click(sel) {
      const el = await page.$(sel.replace(/ >>> /g, " ")).catch(() => null);
      if (!el) return false;
      await el.click({ timeout: 5_000 }).catch(() => null);
      await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => null);
      return true;
    },
    url: () => page.url(),
  };
}

const browser = await chromium.launch();
const results: { site: string; outcome: FindOutcome; moves: string[]; found_by: string | null; url: string; kind?: string; ms: number; other?: string | null }[] = [];
let next = 0;
async function worker() {
  while (next < sites.length) {
    const site = sites[next++];
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US" });
    const page = await ctx.newPage();
    const t = Date.now();
    try {
      const r = await Promise.race([
        findSignIn(driver(page), `https://${site}/`, baseDomain(site), [], async () => {}, 150_000),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), 180_000)),
      ]);
      results.push({ site, outcome: r.outcome, moves: r.moves, found_by: r.found_by, url: page.url(), kind: r.state ? classify(r.state, false) : undefined, ms: Date.now() - t, other: r.other_domain });
    } catch (e) {
      results.push({ site, outcome: "unreachable", moves: [(e as Error).message], found_by: null, url: page.url(), ms: Date.now() - t });
    }
    const last = results[results.length - 1];
    console.log(`${last.outcome.padEnd(12)} ${site.padEnd(22)} ${last.found_by ?? ""} ${last.moves.join(",")}`);
    await ctx.close();
  }
}
await Promise.all(Array.from({ length: conc }, worker));
await browser.close();
const counts: Record<string, number> = {};
for (const r of results) counts[r.outcome] = (counts[r.outcome] ?? 0) + 1;
const reachable = results.filter((r) => r.outcome !== "unreachable").length;
console.log("\n", counts, `\nform found: ${counts.form ?? 0}/${results.length} (${Math.round((100 * (counts.form ?? 0)) / results.length)}%), of reachable ${Math.round((100 * (counts.form ?? 0)) / Math.max(1, reachable))}%`);
writeFileSync(new URL("./results.json", import.meta.url).pathname, JSON.stringify(results, null, 1));
