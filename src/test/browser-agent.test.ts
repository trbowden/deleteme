import { describe, expect, it } from "vitest";
import {
  AGENT_TOOLS, AgentError, hostAllowed, isRiskyText, looksPersonal, recipeFromTrace, toAction, workDomain,
  type Observation, type TraceEntry,
} from "@shared/browser-agent.ts";

const page: Observation = {
  url: "https://www.example.com/settings",
  title: "Settings",
  elements: [
    { i: 0, tag: "a", text: "Account settings", selector: "#account" },
    { i: 1, tag: "button", text: "Delete my account", selector: "[data-testid=\"delete\"]" },
    { i: 2, tag: "input", type: "password", text: "Password", selector: "input[name=\"password\"]" },
  ],
};

describe("browser agent checks", () => {
  it("spots irreversible buttons", () => {
    expect(isRiskyText("Delete my account")).toBe(true);
    expect(isRiskyText("Yes, I'm sure")).toBe(true);
    expect(isRiskyText("Cancel subscription")).toBe(true);
    expect(isRiskyText("Account settings")).toBe(false);
    expect(isRiskyText("Cancel")).toBe(false);
  });

  it("keeps pages on the account's own domain", () => {
    expect(hostAllowed("https://example.com/a", "example.com")).toBe(true);
    expect(hostAllowed("https://help.example.com/a", "example.com")).toBe(true);
    expect(hostAllowed("https://example.com.evil.io/a", "example.com")).toBe(false);
    expect(hostAllowed("https://notexample.com/", "example.com")).toBe(false);
    expect(hostAllowed("javascript:alert(1)", "example.com")).toBe(false);
  });

  it("flags personal text", () => {
    expect(looksPersonal("me@mail.com")).toBe(true);
    expect(looksPersonal("410 555 1234")).toBe(true);
    expect(looksPersonal("12 Main Street")).toBe(true);
    expect(looksPersonal("DELETE")).toBe(false);
  });

  it("marks a risky click for the user's OK", () => {
    const a = toAction("click", { element: 1, why: "Deleting" }, page, "example.com");
    expect(a).toMatchObject({ kind: "click", needs_ok: true, selector: "[data-testid=\"delete\"]" });
    expect(toAction("click", { element: 0 }, page, "example.com")).toMatchObject({ needs_ok: false });
  });

  it("refuses unknown elements, other sites and personal text", () => {
    expect(() => toAction("click", { element: 9 }, page, "example.com")).toThrow(AgentError);
    expect(() => toAction("open_page", { url: "https://evil.io/x" }, page, "example.com")).toThrow(AgentError);
    expect(() => toAction("type_text", { element: 2, value: "text", text: "me@mail.com" }, page, "example.com")).toThrow(AgentError);
    expect(() => toAction("nope", {}, page, "example.com")).toThrow(AgentError);
  });

  it("fills passwords only on the site's own pages", () => {
    expect(toAction("type_text", { element: 2, value: "password", press_enter: true }, page, "example.com"))
      .toMatchObject({ kind: "type", value_ref: "password", submit: true });
    const other = { ...page, url: "https://login.other.com/" };
    expect(() => toAction("type_text", { element: 2, value: "password" }, other, "example.com")).toThrow(AgentError);
  });

  it("resolves relative addresses", () => {
    expect(toAction("open_page", { url: "/delete" }, page, "example.com")).toMatchObject({ url: "https://www.example.com/delete" });
  });
});

describe("learning a recipe", () => {
  const trace: TraceEntry[] = [
    { turn: 1, url: page.url, action: { kind: "type", i: 2, selector: "input[name=\"password\"]", value_ref: "password", submit: true, label: "Signing in" } },
    { turn: 2, url: page.url, action: { kind: "click", i: 1, selector: "[data-testid=\"delete\"]", label: "Deleting", needs_ok: true }, approved: true },
    { turn: 3, url: page.url, action: { kind: "done", outcome: "done", confirmation_text: "Your account has been deleted", label: "Done" } },
  ];

  it("turns a watched run into steps with placeholders and a final OK", () => {
    const r = recipeFromTrace("https://www.example.com/", trace, "delete_account");
    expect(r.review_reasons).toEqual([]);
    expect(r.steps[0]).toEqual({ goto: "https://www.example.com/", label: "Opening the site" });
    expect(r.steps).toContainEqual({ fill: "input[name=\"password\"]", value: "{{password}}", submit: true, label: "Signing in" });
    const ok = r.steps.findIndex((s) => "final_ok" in s);
    expect(ok).toBeGreaterThan(0);
    expect(r.steps[ok + 1]).toMatchObject({ click: "[data-testid=\"delete\"]" });
    expect(r.steps.at(-1)).toMatchObject({ done_if: "text=Your account has been deleted" });
    expect(JSON.stringify(r.steps)).not.toMatch(/hunter2/);
  });

  it("sends doubtful runs to review", () => {
    const shaky: TraceEntry[] = [
      { turn: 1, url: page.url, action: { kind: "goto", url: "https://example.com/users/1234567/settings", label: "Open" } },
      { turn: 2, url: page.url, action: { kind: "click", i: 0, selector: "div > button:nth-of-type(3)", label: "Next", needs_ok: false } },
      { turn: 3, url: page.url, action: { kind: "done", outcome: "done", confirmation_text: "ok", label: "Done" } },
    ];
    const r = recipeFromTrace("https://example.com/", shaky, "delete_account");
    expect(r.review_reasons.join(" | ")).toMatch(/specific to one account/);
    expect(r.review_reasons.join(" | ")).toMatch(/position-based/);
    expect(r.review_reasons.join(" | ")).toMatch(/final OK/);
    expect(r.review_reasons.join(" | ")).toMatch(/too short/);
  });

  it("needs a confirmation at the end", () => {
    const r = recipeFromTrace("https://example.com/", trace.slice(0, 2), "delete_account");
    expect(r.review_reasons).toContain("The run didn't end with a confirmation");
  });
});

describe("sign-in check runs", () => {
  const page = { url: "https://www.example.com/settings", title: "Settings", elements: [
    { i: 0, tag: "a", text: "Privacy", selector: "#p" },
    { i: 1, tag: "button", text: "Delete account", selector: "#d" },
    { i: 2, tag: "button", text: "Save changes", selector: "#s" },
    { i: 3, tag: "button", text: "Sign in", selector: "#in" },
    { i: 4, tag: "input", type: "text", text: "Search", selector: "#q" },
    { i: 5, tag: "button", text: "Continue to delete account", selector: "#c" },
  ] };
  it("only looks: refuses clicks that delete or save, and free text", () => {
    expect(toAction("click", { element: 0, why: "x" }, page, "example.com", "sign_in_check")).toMatchObject({ needs_ok: false });
    expect(toAction("click", { element: 3, why: "x" }, page, "example.com", "sign_in_check")).toMatchObject({ kind: "click" });
    expect(() => toAction("click", { element: 1 }, page, "example.com", "sign_in_check")).toThrow(AgentError);
    expect(() => toAction("click", { element: 2 }, page, "example.com", "sign_in_check")).toThrow(AgentError);
    expect(() => toAction("click", { element: 5 }, page, "example.com", "sign_in_check")).toThrow(AgentError);
    expect(() => toAction("type_text", { element: 4, value: "text", text: "hello" }, page, "example.com", "sign_in_check")).toThrow(AgentError);
    expect(() => toAction("type_text", { element: 4, value: "new_password" }, page, "example.com", "sign_in_check")).toThrow(AgentError);
  });
  it("reports only in a check, and keeps a delete page on the site", () => {
    const input = { signed_in: true, problem: "none", can_delete: "yes", can_remove_data: "maybe", can_change_password: "yes", can_export: "no", two_step: "off", delete_page: "https://evil.io/x", summary: "ok" };
    expect(() => toAction("report", input, page, "example.com")).toThrow(AgentError);
    const r = toAction("report", input, page, "example.com", "sign_in_check");
    expect(r).toMatchObject({ kind: "report", report: { can_remove_data: "unknown", delete_page: "" } });
  });
  it("follows a moved site to its new address", () => {
    expect(workDomain("analyticbridge.com", { verdict: "moved", moved_to: "www.techtarget.com" })).toBe("techtarget.com");
    expect(workDomain("analyticbridge.com", { verdict: "moved", moved_to: "techtarget.com" }, false)).toBe("analyticbridge.com");
    expect(workDomain("analyticbridge.com", { verdict: "up" })).toBe("analyticbridge.com");
  });
});

describe("tool schemas", () => {
  it("use only what strict tool schemas accept (no minimum or maximum on numbers)", () => {
    const bad: string[] = [];
    const walk = (o: unknown, path: string) => {
      if (!o || typeof o !== "object") return;
      const r = o as Record<string, unknown>;
      if ((r.type === "integer" || r.type === "number") && ("minimum" in r || "maximum" in r)) bad.push(path);
      for (const [k, v] of Object.entries(r)) walk(v, `${path}.${k}`);
    };
    AGENT_TOOLS.forEach((t) => walk(t.input_schema, t.name));
    expect(bad).toEqual([]);
  });
});
