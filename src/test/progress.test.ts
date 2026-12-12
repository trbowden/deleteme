import { describe, expect, it } from "vitest";
import { summarize, timeLeft, type WorkRow } from "@/lib/progress";

const row = (over: Partial<WorkRow>): WorkRow => ({ id: Math.random().toString(), site_name: "S", domain: "s.com", has_password: true, password_checked_at: "2026-12-01",
  site_check_due: false, sign_in_check_due: false, sign_in_check: null, sign_in_checked_at: null, ...over });
const check = (over: object) => ({ at: "", domain: "s.com", signed_in: true, problem: "none", can_delete: "yes", can_remove_data: "yes", can_change_password: "yes", can_export: "no", two_step: "off", delete_page: "", summary: "", ...over });

describe("progress", () => {
  it("counts this round's results and what's left", () => {
    const s = summarize([
      row({ sign_in_check_due: true }), row({ sign_in_check_due: true }), row({ sign_in_check_due: true }), row({ sign_in_check_due: true }),
      row({ sign_in_checked_at: "2026-12-12T20:00:00Z", sign_in_check: check({}) as never }),
      row({ sign_in_checked_at: "2026-12-12T21:00:00Z", sign_in_check: check({ signed_in: false, problem: "password_refused" }) as never }),
      row({ sign_in_checked_at: "2026-12-01T21:00:00Z", sign_in_check: check({}) as never }), // an earlier round
      row({ site_check_due: true, password_checked_at: null }),
    ], "2026-12-12T19:00:00Z");
    expect(s).toMatchObject({ queued: 4, done: 2, total: 6, pct: 33, minutesLeft: 10, sitesQueued: 1, passwordsQueued: 1 });
    expect(s.tally).toMatchObject({ can_delete: 1, password_refused: 1 });
    expect(s.recent[0].sign_in_checked_at).toBe("2026-12-12T21:00:00Z");
  });
  it("says how long in plain words", () => {
    expect(timeLeft(10)).toBe("about 10 minutes");
    expect(timeLeft(1075)).toBe("about 18 hours");
  });
});
