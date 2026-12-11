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
