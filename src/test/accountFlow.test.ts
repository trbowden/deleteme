import { describe, expect, it } from "vitest";
import { choicesFor, plainError, recommend, type FlowAccount } from "@/lib/accountFlow";

const base: FlowAccount = { status: "new", chosen_action: "undecided", compromised: false, reused_count: 0, weak: false, breaches: [], has_password: true, last_used_at: null, site_check: { verdict: "up" } };
const now = new Date("2026-12-11").getTime();

describe("account flow", () => {
  it("recommends removing a site that is gone, and offers only what makes sense", () => {
    const a = { ...base, site_check: { verdict: "gone" as const } };
    expect(recommend(a, now).choice).toBe("remove");
    expect(choicesFor(a)).toEqual(["remove", "ignore"]);
  });
  it("sends you to the new site when it moved, and never offers a robot run on the old one", () => {
    const a = { ...base, chosen_action: "delete", site_check: { verdict: "moved" as const, moved_to: "techtarget.com" } };
    expect(recommend(a, now).choice).toBe("open_moved");
    expect(choicesFor(a)).not.toContain("delete");
  });
  it("never suggests signing in to an insecure site", () => {
    const a = { ...base, site_check: { verdict: "insecure" as const } };
    expect(recommend(a, now).choice).toBe("privacy");
    expect(choicesFor(a)).not.toContain("keep_secure");
  });
  it("keeps the user's own choice on a working site", () => {
    const r = recommend({ ...base, chosen_action: "remove_data" }, now);
    expect(r).toMatchObject({ choice: "remove_data", mine: true });
  });
  it("recommends deleting an unused account and securing a leaked one in use", () => {
    expect(recommend({ ...base, last_used_at: "2023-01-01" }, now).choice).toBe("delete");
    expect(recommend({ ...base, compromised: true, last_used_at: "2026-11-01" }, now).choice).toBe("keep_secure");
  });
  it("lists each choice once, the recommendation first, with one privacy option", () => {
    const list = choicesFor({ ...base, last_used_at: "2020-01-01" });
    expect(list[0]).toBe("delete");
    expect(new Set(list).size).toBe(list.length);
    expect(list.filter((c) => c === "privacy")).toHaveLength(1);
  });
  it("turns robot errors into plain words", () => {
    expect(plainError("net::ERR_CONNECTION_RESET at https://x")).toBe("BEraced couldn't reach the site.");
    expect(plainError("Navigation timeout of 30000 ms exceeded")).toBe("The site took too long to answer.");
  });
});

describe("sign-in check", () => {
  const check = (over: Partial<NonNullable<FlowAccount["sign_in_check"]>> = {}) => ({
    at: "2026-12-11", domain: "techtarget.com", signed_in: true, problem: "none" as const, can_delete: "yes" as const, can_remove_data: "yes" as const,
    can_change_password: "yes" as const, can_export: "unknown" as const, two_step: "off" as const, delete_page: "", summary: "", ...over,
  });
  const moved = { ...base, site_check: { verdict: "moved" as const, moved_to: "techtarget.com" } };
  it("recommends signing in to check first, on a working or moved site", () => {
    expect(recommend(base, now, { canCheck: true }).choice).toBe("check");
    expect(recommend(moved, now, { canCheck: true })).toMatchObject({ choice: "check" });
    expect(recommend(moved, now, { canCheck: true }).why).toContain("techtarget.com");
  });
  it("never signs in to a gone or insecure site", () => {
    expect(choicesFor({ ...base, site_check: { verdict: "gone" } }, { canCheck: true })).not.toContain("check");
    expect(choicesFor({ ...base, site_check: { verdict: "insecure" } }, { canCheck: true })).not.toContain("check");
  });
  it("offers the robot on a moved site once it has signed in there", () => {
    const a = { ...moved, sign_in_check: check(), last_used_at: "2020-01-01" };
    expect(recommend(a, now, { canCheck: true }).choice).toBe("delete");
    expect(choicesFor(a, { canCheck: true })).toEqual(expect.arrayContaining(["delete", "remove_data", "keep_secure", "check"]));
  });
  it("uses what the check found", () => {
    expect(recommend({ ...base, sign_in_check: check({ signed_in: false, problem: "no_account" }) }, now, { canCheck: true }).choice).toBe("remove");
    expect(recommend({ ...base, sign_in_check: check({ signed_in: false, problem: "password_refused" }) }, now, { canCheck: true }).choice).toBe("privacy");
    expect(recommend({ ...base, last_used_at: "2020-01-01", sign_in_check: check({ can_delete: "no" }) }, now, { canCheck: true }).choice).toBe("privacy");
    expect(recommend({ ...base, sign_in_check: check() }, now, { canCheck: true }).why).toContain("Two-step");
  });
});
