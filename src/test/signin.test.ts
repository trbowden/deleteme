import { describe, expect, it } from "vitest";
import { classify, findAbilities, learnedSteps, movesFor, settingsLinks, signInLinks, stepsFromRecording, recordingUsable, type PageState } from "../../runner/src/signin";
import { signInRecipeSteps } from "@shared/signin-recipe.ts";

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
