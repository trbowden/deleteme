import { describe, expect, it } from "vitest";
import { groupOf, nextSteps, progress, queue, strongPassword, type CleanAccount } from "@shared/cleanup.ts";

const NOW = new Date("2026-12-13T12:00:00Z").getTime();
let n = 0;
const acc = (p: Partial<CleanAccount>): CleanAccount => ({
  id: `a${++n}`, site_name: `Site ${n}`, domain: `site${n}.com`, username: "me@x.com", status: "new", chosen_action: "undecided",
  compromised: false, reused_count: 0, weak: false, breaches: [], last_used_at: null, in_use: null, site_check: null, sign_in_check: null, ...p,
});

describe("clean-up groups", () => {
  it("puts each account in one group, by its worst problem", () => {
    expect(groupOf(acc({ compromised: true, reused_count: 3, weak: true }), NOW)).toBe("fix_now");
    expect(groupOf(acc({ compromised: true, in_use: "no" }), NOW)).toBe("close");
    expect(groupOf(acc({ site_check: { verdict: "gone" }, compromised: true }), NOW)).toBe("gone");
    expect(groupOf(acc({ reused_count: 2 }), NOW)).toBe("tidy");
    expect(groupOf(acc({ last_used_at: "2020-01-01" }), NOW)).toBe("close");
    expect(groupOf(acc({ last_used_at: "2020-01-01", in_use: "yes", weak: true }), NOW)).toBe("tidy");
    expect(groupOf(acc({ status: "done", compromised: true }), NOW)).toBe("done");
    expect(groupOf(acc({}), NOW)).toBe("clean");
  });

  it("counts closed, cleared and problem-free accounts as cleaned up", () => {
    const p = progress([acc({ status: "site_gone" }), acc({}), acc({ compromised: true }), acc({ site_check: { verdict: "gone" } })], NOW);
    expect(p.pct).toBe(50);
    expect(p.counts.gone).toBe(1);
    expect(p.cleared).toBe(1);
  });

  it("asks for leaked important accounts first, then new ones from email, then the rest", () => {
    const list = [
      acc({ site_name: "Old forum", reused_count: 1 }),
      acc({ site_name: "Blog", compromised: true }),
      acc({ site_name: "Gmail", domain: "google.com", compromised: true }),
      acc({ site_name: "New shop", found_in_mail_at: "2026-12-12T00:00:00Z" }),
      acc({ site_name: "Dead", site_check: { verdict: "gone" } }),
    ];
    expect(queue(list, NOW).map((a) => a.site_name)).toEqual(["Gmail", "New shop", "Blog", "Old forum"]);
    const steps = nextSteps(list, 3, NOW);
    expect(steps.map((s) => s.kind)).toEqual(["clear_gone", "fix", "new"]);
    expect(steps[1].title).toBe("Change the password for Gmail");
  });

  it("makes strong passwords", () => {
    const p = strongPassword();
    expect(p).toHaveLength(20);
    expect(p).toMatch(/[a-z]/);
    expect(p).toMatch(/[A-Z]/);
    expect(p).toMatch(/[0-9]/);
    expect(p).toMatch(/[!@#$%*\-_+?]/);
    expect(strongPassword()).not.toBe(p);
  });
});
