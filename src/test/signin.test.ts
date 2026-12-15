import { describe, expect, it } from "vitest";
import { classify, isSignInForm, offersSignUp, looksSignedIn, signInProvider, findAbilities, learnedSteps, movesFor, settingsLinks, signInLinks, stepsFromRecording, recordingUsable, type PageState } from "../../runner/src/signin";
import { signInRecipeSteps, signInStartUrl } from "@shared/signin-recipe.ts";
import { looksTurnedAway } from "../../runner/src/find";

const page = (p: Partial<PageState>): PageState => ({
  url: "https://example.com/", user: null, pass: null, submit: null, next: null, signInLinks: [], cookie: null,
  signOut: false, codeField: false, captcha: false, errorText: "", bodyText: "", links: [], ...p,
});

describe("classify", () => {
  it("finds the forms", () => {
    expect(classify(page({ user: "#email", pass: "#pw" }), false)).toBe("password_form");
    expect(classify(page({ user: "#email" }), false)).toBe("email_first");
    expect(classify(page({}), false)).toBe("other");
  });
  it("reads what the site says after the password", () => {
    expect(classify(page({ pass: "#pw", errorText: "the password you entered is incorrect." }), true)).toBe("password_refused");
    expect(classify(page({ pass: "#pw", errorText: "incorrect email or password" }), true)).toBe("password_refused");
    expect(classify(page({ user: "#e", errorText: "we couldn't find an account with that email" }), true)).toBe("no_account");
    expect(classify(page({ bodyText: "enter the code we sent to your phone" }), true)).toBe("needs_code");
    expect(classify(page({ codeField: true }), true)).toBe("needs_code");
    expect(classify(page({ signOut: true, url: "https://example.com/home" }), true)).toBe("signed_in");
    expect(classify(page({ url: "https://example.com/dashboard" }), true)).toBe("signed_in");
    expect(classify(page({ url: "https://example.com/login" }), true)).toBe("other");
    expect(classify(page({ bodyText: "please verify you are human" }), false)).toBe("captcha");
  });
});

describe("toolbox", () => {
  it("tries the moves that worked most first", () => {
    const m = movesFor("example.com", ["sub:login", "path:/signin"]);
    expect(m[0]).toEqual({ name: "sub:login", url: "https://login.example.com/" });
    expect(m[1].name).toBe("path:/signin");
    expect(m.length).toBeGreaterThan(15);
  });
  it("uses only the site's own sign-in links", () => {
    const s = page({ signInLinks: [{ selector: "a.a", href: "https://evil.com/login", text: "Sign in" }, { selector: "a.b", href: "https://www.example.com/account", text: "My account" }, { selector: "a.c", href: "https://example.com/login", text: "Log in" }] });
    expect(signInLinks(s, "example.com").map((l) => l.selector)).toEqual(["a.c", "a.b"]);
  });
  it("never opens links that could change something while looking around", () => {
    const s = page({ links: [
      { href: "https://example.com/account/settings", text: "Settings" }, { href: "https://example.com/account/delete", text: "Delete account" },
      { href: "https://example.com/logout", text: "Sign out" }, { href: "https://other.com/privacy", text: "Privacy" }, { href: "https://example.com/privacy-center", text: "Privacy" },
    ] });
    expect(settingsLinks(s, "example.com")).toEqual(["https://example.com/account/settings", "https://example.com/privacy-center"]);
  });
  it("reads what the account offers", () => {
    const f = findAbilities([page({ bodyText: "change your password. two-step verification is on. download your data", links: [{ href: "https://example.com/account/close", text: "Close your account" }] })]);
    expect(f).toMatchObject({ can_delete: "yes", can_change_password: "yes", can_export: "yes", two_step: "on", delete_page: "https://example.com/account/close" });
    expect(findAbilities([page({ bodyText: "nothing here" })]).can_delete).toBe("unknown");
  });
});

describe("recipes", () => {
  it("turns a sign-in into steps with placeholders only", () => {
    const s = learnedSteps({ url: "https://example.com/login", user: "#email", next: "#next", pass: "#pw", submit: "#go" });
    expect(s.map((x) => Object.keys(x)[0])).toEqual(["goto", "fill", "click", "wait_for", "fill", "click"]);
    expect(JSON.stringify(s)).not.toMatch(/secret/);
    expect(signInRecipeSteps(s, "example.com")).toHaveLength(6);
  });
  it("turns what the user did into a recipe", () => {
    const steps = stepsFromRecording("https://example.com/", [
      { t: "click", selector: "#cookie-ok", text: "Accept all", url: "https://example.com/" },
      { t: "click", selector: "a.login", text: "Sign in", url: "https://example.com/" },
      { t: "page", url: "https://example.com/login" },
      { t: "fill", selector: "#email", kind: "username", url: "https://example.com/login" },
      { t: "fill", selector: "#email", kind: "username", url: "https://example.com/login" },
      { t: "fill", selector: "#pw", kind: "password", url: "https://example.com/login" },
      { t: "enter", selector: "#pw", url: "https://example.com/login" },
      { t: "fill", selector: "#search", kind: "text", url: "https://example.com/home" },
      { t: "click", selector: "a.x", text: "Elsewhere", url: "https://evil.com/" },
    ], "example.com");
    expect(steps).toEqual([
      { goto: "https://example.com/", label: "Opening the sign-in page" },
      { click: "#cookie-ok", optional: true, label: "Closing the cookie notice" },
      { click: "a.login", label: 'Clicking "Sign in"' },
      { fill: "#email", value: "{{username}}", submit: false, label: "Entering your email or username" },
      { fill: "#pw", value: "{{password}}", submit: true, label: "Entering your password" },
    ]);
    expect(recordingUsable(steps)).toBe(true);
  });
  it("refuses recipes that leave the site, carry text or end in a final click", () => {
    expect(signInRecipeSteps([{ goto: "https://evil.com/" }, { fill: "#pw", value: "{{password}}" }], "example.com")).toEqual([]);
    expect(signInRecipeSteps([{ goto: "https://example.com/" }, { fill: "#pw", value: "hunter2" }], "example.com")).toEqual([]);
    expect(signInRecipeSteps([{ goto: "https://example.com/" }, { fill: "#pw", value: "{{password}}" }, { final_ok: "Delete" }], "example.com")).toEqual([]);
    expect(signInRecipeSteps([{ goto: "https://example.com/" }, { click: "#a" }], "example.com")).toEqual([]);
  });
});

describe("after the password is sent (2026-12-14)", () => {
  const page = (p: Partial<PageState>): PageState => ({ url: "https://x.com/", user: null, pass: null, submit: null, next: null, signInLinks: [], cookie: null, signOut: false, codeField: false, captcha: false, errorText: "", bodyText: "", links: [], ...p });
  it("reads more ways of saying the password was wrong", () => {
    expect(classify(page({ pass: "#pw", errorText: "that email and password combination doesn't match our records" }), true)).toBe("password_refused");
    expect(classify(page({ pass: "#pw", errorText: "login failed. please try again." }), true)).toBe("password_refused");
    expect(classify(page({ pass: "#pw", bodyText: "we couldn't sign you in. check your password and try again." }), true)).toBe("password_refused");
  });
  it("doesn't call a code request a refused password", () => {
    expect(classify(page({ bodyText: "check your email for a code" }), true)).toBe("needs_code");
  });
  it("sees account links as signed in", () => {
    expect(classify(page({ url: "https://x.com/home", user: "#search", links: [{ href: "https://x.com/account", text: "My account" }, { href: "https://x.com/orders", text: "Orders" }] }), true)).toBe("signed_in");
    expect(looksSignedIn(page({ url: "https://x.com/dashboard", links: [{ href: "https://x.com/settings", text: "Settings" }] }))).toBe(true);
    expect(looksSignedIn(page({ links: [{ href: "https://x.com/account", text: "Account" }] }))).toBe(false);
  });
  it("doesn't count account links before the password is sent", () => {
    expect(classify(page({ links: [{ href: "https://x.com/account", text: "My account" }, { href: "https://x.com/orders", text: "Orders" }] }), false)).toBe("other");
  });
  it("names the company that signs you in", () => {
    expect(signInProvider("https://accounts.google.com/o/oauth2")).toBe("Google");
    expect(signInProvider("https://login.microsoftonline.com/x")).toBe("Microsoft");
    expect(signInProvider("https://auth.example-sso.net/")).toBe("auth.example-sso.net");
  });
});

describe("only sign-in forms get the user's details (2026-12-14)", () => {
  it("skips newsletter and sign-up boxes", () => {
    expect(isSignInForm(page({ user: "#e", formText: "sign up for news*", actionText: "" }))).toBe(false);
    expect(isSignInForm(page({ user: "#e", formText: "enter your email sign up for github", actionText: "sign up for github" }))).toBe(false);
    expect(isSignInForm(page({ user: "#e", formText: "get our newsletter", actionText: "subscribe" }))).toBe(false);
    expect(isSignInForm(page({ user: "#e", pass: "#p", passCount: 2, formText: "email password confirm password" }))).toBe(false);
    expect(isSignInForm(page({ user: "#e", pass: "#p", formText: "create a password", actionText: "continue" }))).toBe(false);
    expect(isSignInForm(page({ user: "#e", pass: "#p", formText: "email password", actionText: "create account" }))).toBe(false);
  });
  it("keeps real sign-in forms", () => {
    expect(isSignInForm(page({ user: "#e", pass: "#p", formText: "email password sign in", actionText: "sign in" }))).toBe(true);
    expect(isSignInForm(page({ user: "#e", pass: "#p" }))).toBe(true);
    expect(isSignInForm(page({ user: "#e", formText: "email continue", actionText: "continue" }))).toBe(true);
    expect(isSignInForm(page({ user: "#e", formText: "log in to ibm don't have an account? create an ibmid", actionText: "continue" }))).toBe(true);
    expect(isSignInForm(page({ user: "#e", formText: "welcome back don't have an account? sign up", actionText: "next" }))).toBe(true);
    expect(isSignInForm(page({ user: "#e", url: "https://example.com/login" }))).toBe(true);
    expect(isSignInForm(page({ user: "#e", url: "https://example.com/" }))).toBe(false);
  });
  it("reads a new-password page after the email as no account", () => {
    expect(offersSignUp(page({ pass: "#p", formText: "create a password for your account" }))).toBe(true);
    expect(offersSignUp(page({ pass: "#p", passCount: 2 }))).toBe(true);
    expect(offersSignUp(page({ pass: "#p", formText: "enter your password", actionText: "sign in" }))).toBe(false);
  });
});

describe("bot walls", () => {
  it("counts blank pages and bare error codes as turned away", () => {
    expect(looksTurnedAway(page({ bodyText: "" }))).toBe(true);
    expect(looksTurnedAway(page({ bodyText: '{"error":{"status-code":"427","message":"none"}}' }))).toBe(true);
    expect(looksTurnedAway(page({ bodyText: "access denied" }))).toBe(true);
    expect(looksTurnedAway(page({ bodyText: "welcome to our shop", links: [{ href: "https://example.com/a", text: "a" }] }))).toBe(false);
  });
});

describe("where a sign-in check starts", () => {
  it("never opens sign-up, reset or one-time links from the export", () => {
    expect(signInStartUrl("https://www.peacocktv.com/reset/750b42525202e59f002478b5fac4ea3ab75c0878", "peacocktv.com")).toBe("https://peacocktv.com");
    expect(signInStartUrl("https://www.peacocktv.com/partner/sign-up", "peacocktv.com")).toBe("https://peacocktv.com");
    expect(signInStartUrl("https://i-transact.libertydentalplan.com/iTransact/logon/CreateAccounts.aspx", "libertydentalplan.com")).toBe("https://libertydentalplan.com");
    expect(signInStartUrl("https://alfursan.saudia.com/reset-password", "saudia.com")).toBe("https://saudia.com");
    expect(signInStartUrl("http://opencirrus-07739.hpl.hp.com:9000/", "hp.com")).toBe("https://hp.com");
    expect(signInStartUrl("https://evil.example/login", "hp.com")).toBe("https://hp.com");
    expect(signInStartUrl(null, "hp.com")).toBe("https://hp.com");
  });
  it("keeps ordinary pages, without the query", () => {
    expect(signInStartUrl("https://github.com/login?return_to=%2Fsettings", "github.com")).toBe("https://github.com/login");
    expect(signInStartUrl("http://www.att.com/my/", "att.com")).toBe("https://www.att.com/my/");
  });
});

describe("after the password (2026-12-14)", () => {
  it("reads errors written inside the form and puzzles shown after sending", () => {
    expect(classify(page({ pass: "#p", formText: "email password that password isn't right. try again or reset it. sign in", errorText: "" }), true)).toBe("password_refused");
    expect(classify(page({ pass: "#p", formText: "email password incorrect password. try again sign in" }), true)).toBe("password_refused");
    expect(classify(page({ pass: "#p", formText: "we couldn't find an account with that email" }), true)).toBe("no_account");
    expect(classify(page({ pass: "#p", challenge: true }), true)).toBe("captcha");
    expect(classify(page({ pass: "#p", challenge: true }), false)).toBe("password_form");
  });
});

describe("what the robot saw (2026-12-15)", () => {
  it("keeps short tags, never page words, ids or the query", async () => {
    const { seenTags } = await import("../../runner/src/signin");
    expect(seenTags(page({ url: "https://login.example.com/u/12345/login?email=a@b.c", pass: "#p", errorText: "something" }))).toEqual(["seen:pass", "seen:error", "host:login", "at:/u"]);
    expect(seenTags(page({ url: "https://www.example.com/", codeField: true }))).toEqual(["seen:code", "host:www", "at:/"]);
    expect(seenTags(null)).toEqual(["seen:nothing"]);
    expect(seenTags(page({ url: "https://github.com/timsmith", signOut: true }))).toContain("at:/other");
    for (const t of seenTags(page({ url: "https://a.example.com/Tim%20Smith99/x", user: "#u" }))) expect(t).toMatch(/^[a-z_:/.-]{1,60}$/i);
  });
});
