// Synthetic sites for the sign-in finder: each one is a common way sites show their sign-in form.
// Served from memory by Playwright (no network), so the finder can be measured anywhere.
//   bun runner/probe/fixtures.ts
import { chromium, type Page } from "playwright";
import { findSignIn, type Driver, type FindOutcome } from "../src/find";

type Site = { name: string; domain: string; expect: FindOutcome; pages: Record<string, string | { status: number; body?: string }> };

const form = (extra = "") => `<form action="/session" method="post"><label>Email <input type="email" name="email"></label><label>Password <input type="password" name="password"></label><button type="submit">Sign in</button>${extra}</form>`;
const shell = (body: string, head = "") => `<!doctype html><html><head><title>Site</title>${head}</head><body><header><nav><a href="/shop">Shop</a> <a href="/help">Help</a></nav></header><main>${body}</main><footer><a href="/privacy">Privacy Policy</a></footer></body></html>`;

const SITES: Site[] = [
  { name: "form on home page", domain: "a.test", expect: "form", pages: { "/": shell(form()) } },
  { name: "sign-in link", domain: "b.test", expect: "form", pages: { "/": shell(`<a href="/account/sign-in">Sign in</a>`), "/account/sign-in": shell(form()) } },
  { name: "email first", domain: "c.test", expect: "form", pages: { "/": shell(`<a href="/login">Log in</a>`), "/login": shell(`<form><input type="email" name="identifier" placeholder="Email"><button>Next</button></form>`) } },
  { name: "cookie banner", domain: "d.test", expect: "form", pages: { "/": shell(`<div id="cookie-banner">We use cookies <button>Reject all</button><button>Accept all</button></div><a href="/signin">Sign in</a>`), "/signin": shell(form()) } },
  { name: "sign-in button opens a box", domain: "e.test", expect: "form", pages: { "/": shell(`<button id="open" onclick="document.getElementById('m').innerHTML=document.getElementById('t').innerHTML">Sign in</button><div id="m"></div><template id="t">${form()}</template>`) } },
  { name: "form drawn after loading", domain: "f.test", expect: "form", pages: { "/login": shell(`<div id="app"></div><script>setTimeout(()=>{document.getElementById('app').innerHTML=${JSON.stringify(form())}},1800)</script>`), "/": shell(`<p>Welcome</p>`) } },
  { name: "form in a frame", domain: "g.test", expect: "form", pages: { "/": shell(`<iframe src="https://auth.g.test/login" width="400" height="300"></iframe>`), "auth./login": shell(form()) } },
  { name: "no links, known address", domain: "h.test", expect: "form", pages: { "/": shell(`<p>Nothing here</p>`), "/account/login": shell(form()) } },
  { name: "login subdomain", domain: "i.test", expect: "form", pages: { "/": shell(`<p>Home</p>`), "login./": shell(form()) } },
  { name: "signs in on another company's site", domain: "j.test", expect: "other_domain", pages: { "/": shell(`<a href="https://sso.othercorp.test/login">Sign in</a>`) } },
  { name: "turns robots away", domain: "k.test", expect: "blocked", pages: { "*": { status: 403, body: "Access denied" } } },
  { name: "captcha", domain: "l.test", expect: "captcha", pages: { "/": shell(`<p>Please verify you are human</p><div class="g-recaptcha"></div>`) } },
  { name: "account menu", domain: "m.test", expect: "form", pages: { "/": shell(`<button aria-haspopup="true" aria-label="Account" onclick="document.getElementById('menu').style.display='block'">👤</button><div id="menu" style="display:none"><a href="/identity/login">Sign in</a></div>`), "/identity/login": shell(form()) } },
  { name: "form inside a web component", domain: "n.test", expect: "form", pages: { "/": shell(`<a href="/login">Sign in</a>`), "/login": shell(`<login-box></login-box><script>customElements.define('login-box',class extends HTMLElement{connectedCallback(){const r=this.attachShadow({mode:'open'});r.innerHTML=${JSON.stringify(form())}}})</script>`) } },
  { name: "unlabelled username box", domain: "o.test", expect: "form", pages: { "/": shell(`<a href="/login">Login</a>`), "/login": shell(`<form><input type="text"><input type="password"><button>Go</button></form>`) } },
  { name: "start address gone", domain: "p.test", expect: "form", pages: { "/old/login.php": { status: 404 }, "/": shell(`<a href="/members/signin">Member login</a>`), "/members/signin": shell(form()) } },
  { name: "already signed in", domain: "q.test", expect: "signed_in", pages: { "/": shell(`<a href="/logout">Sign out</a>`) } },
  { name: "newsletter box is not a sign-in", domain: "s.test", expect: "no_form", pages: { "/": shell(`<section><h3>Sign up for news</h3><input type="email" name="email" placeholder="Email address"><button>Subscribe</button></section>`) } },
  { name: "sign-up box, sign-in link", domain: "t.test", expect: "form", pages: { "/": shell(`<a href="/session/new">Sign in</a><form><input type="email" name="email" placeholder="Enter your email"><button>Sign up for T</button></form>`), "/session/new": shell(form()) } },
  { name: "sign-up form is not a sign-in", domain: "u.test", expect: "no_form", pages: { "/": shell(`<form><input type="email" name="email"><input type="password" name="pw"><input type="password" name="pw2" placeholder="Confirm password"><button>Create account</button></form>`) } },
  { name: "bot wall shows a blank page", domain: "v.test", expect: "blocked", pages: { "*": "<html><head></head><body></body></html>" } },
  { name: "header link says Account", domain: "r.test", expect: "form", pages: { "/": shell(`<a href="/myaccount">Account</a>`), "/myaccount": shell(`<h1>Sign in to your account</h1>${form()}`) } },
];

function route(site: Site, url: URL): { status: number; body: string } {
  const sub = url.hostname === site.domain || url.hostname === `www.${site.domain}` ? "" : url.hostname.slice(0, -site.domain.length);
  const key = `${sub}${url.pathname}`;
  const p = site.pages[key] ?? site.pages["*"];
  if (p === undefined) return { status: 404, body: "<h1>Not found</h1>" };
  return typeof p === "string" ? { status: 200, body: p } : { status: p.status, body: p.body ?? "" };
}

function driver(page: Page): Driver {
  return {
    async goto(url) {
      try {
        const r = await page.goto(url, { waitUntil: "load", timeout: 8_000 });
        return r ? r.status() : 0;
      } catch {
        return null;
      }
    },
    evaluate: async <T,>(js: string) => (await page.evaluate(js)) as T,
    async click(sel) {
      const el = await page.$(sel.replace(/ >>> /g, " ")).catch(() => null);
      if (!el) return false;
      await el.click({ timeout: 3_000 }).catch(() => null);
      await page.waitForLoadState("load").catch(() => null);
      return true;
    },
    url: () => page.url(),
  };
}

const browser = await chromium.launch();
let pass = 0;
const fails: string[] = [];
for (const site of SITES) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.route("**/*", (r) => {
    const url = new URL(r.request().url());
    if (!url.hostname.endsWith(site.domain)) return r.fulfill({ status: 404, body: "" });
    const { status, body } = route(site, url);
    return r.fulfill({ status, body, contentType: "text/html" });
  });
  const page = await ctx.newPage();
  const start = site.name === "start address gone" ? `https://${site.domain}/old/login.php` : `https://${site.domain}/`;
  const r = await findSignIn(driver(page), start, site.domain, [], async () => {}, 60_000);
  // a found form must be the sign-in one (fixtures name the password box "password")
  const ok = r.outcome === site.expect && (r.outcome !== "form" || !!r.state?.pass || site.name === "email first");
  if (ok) pass++; else fails.push(`${site.name}: got ${r.outcome} (${r.moves.join(",")})`);
  console.log(`${ok ? "ok  " : "FAIL"} ${site.name.padEnd(36)} ${r.outcome}${r.found_by ? ` via ${r.found_by}` : ""}`);
  await ctx.close();
}
await browser.close();
console.log(`\n${pass}/${SITES.length} patterns handled (${Math.round((100 * pass) / SITES.length)}%)`);
if (fails.length) { console.log(fails.join("\n")); process.exitCode = 1; }
