import { describe as group, expect, it } from "vitest";
import { describe, nextRun, nextRuns, validate, type ScheduleTiming } from "@shared/schedule.ts";
import { parsePasswordExport } from "@shared/csv.ts";
import { maskUsername, registrableDomain, siteNameFor } from "@shared/sites.ts";
import { deadlineDays, lawFor, letter } from "@shared/letters.ts";
import { securityScore } from "@shared/score.ts";
import { strength } from "@shared/strength.ts";

const base: ScheduleTiming = {
  frequency: "weekly", interval_n: 2, weekdays: [1], day_of_month: 1, nth: 1, time_of_day: "09:00",
  timezone: "America/New_York", run_once_at: null, cron: null, window_start: null, window_end: null,
};

group("schedule", () => {
  it("weekly on Monday 9am Eastern", () => {
    const t = nextRun(base, new Date("2026-12-08T17:00:00Z"))!; // Tue noon Eastern
    expect(t.toISOString()).toBe("2026-12-14T14:00:00.000Z");
  });
  it("handles the daylight saving change", () => {
    const t = nextRun({ ...base, frequency: "daily" }, new Date("2027-03-14T05:00:00Z"))!; // Mar 14 2027: clocks go forward
    expect(t.toISOString()).toBe("2027-03-14T13:00:00.000Z");
  });
  it("monthly first Monday", () => {
    const runs = nextRuns({ ...base, frequency: "monthly_nth_weekday", nth: 1, weekdays: [1] }, 2, new Date("2026-12-08T00:00:00Z"));
    expect(runs.map((d) => d.toISOString().slice(0, 10))).toEqual(["2027-01-04", "2027-02-01"]);
  });
  it("describes in plain words and validates", () => {
    expect(describe(base)).toMatch(/Monday/);
    expect(validate({ ...base, weekdays: [] }).length).toBeGreaterThan(0);
    expect(validate(base)).toEqual([]);
  });
  it("cron", () => {
    const t = nextRun({ ...base, frequency: "cron", cron: "30 6 * * *" }, new Date("2026-12-08T17:00:00Z"))!;
    expect(t.toISOString()).toBe("2026-12-09T11:30:00.000Z");
  });
});

group("csv", () => {
  it("reads Google's export with quoted commas and blank urls", () => {
    const r = parsePasswordExport('name,url,username,password,note\n"Acme, Inc",https://acme.com/login,me@x.com,"p,w""1",\n,,,x,\n');
    expect(r.error).toBeUndefined();
    expect(r.logins).toHaveLength(1);
    expect(r.logins[0]).toMatchObject({ name: "Acme, Inc", username: "me@x.com", password: 'p,w"1' });
    expect(r.skipped).toBe(1);
  });
  it("rejects files without the right columns", () => {
    expect(parsePasswordExport("a,b\n1,2").error).toBeTruthy();
  });
});

group("sites", () => {
  it("groups by registrable domain", () => {
    expect(registrableDomain("https://accounts.example.co.uk/login")).toBe("example.co.uk");
    expect(registrableDomain("www.dropbox.com")).toBe("dropbox.com");
    expect(registrableDomain("android://abc@com.spotify.music/")).toBe("android:com.spotify.music");
  });
  it("names and masks", () => {
    expect(siteNameFor("dropbox.com")).toBe("Dropbox");
    expect(maskUsername("timothy@example.com")).toBe("ti•••••@example.com");
  });
});

group("letters", () => {
  it("picks the law by location", () => {
    expect(lawFor("DE")).toBe("gdpr");
    expect(lawFor("US", "CA")).toBe("ccpa");
    expect(lawFor("US", "MD")).toBe("state");
    expect(lawFor("US", "AL")).toBe("generic");
    expect(deadlineDays("gdpr")).toBe(30);
  });
  it("writes a letter naming the account", () => {
    const l = letter({ law: "ccpa", fullName: "A Person", accountEmail: "a@x.com", siteName: "Acme", siteDomain: "acme.com" });
    expect(l.subject).toContain("Acme");
    expect(l.body).toContain("a@x.com");
  });
});

group("score and strength", () => {
  it("a clean, recent account scores A", () => {
    const r = securityScore({ items: [{ compromised: false, reused_count: 0, weak: false, breaches: [], status: "new" }],
      checklist: { two_step: true, recovery_phone: true, recovery_email: true }, lastImportAt: new Date().toISOString(), openBreaches: 0 });
    expect(r.grade).toBe("A");
  });
  it("leaks lower the score", () => {
    const r = securityScore({ items: [{ compromised: true, reused_count: 2, weak: true, breaches: [], status: "new" }], checklist: {}, lastImportAt: null, openBreaches: 1 });
    expect(r.score).toBeLessThan(40);
    expect(r.penalties[0].points).toBeGreaterThan(0);
  });
  it("rates passwords", () => {
    expect(strength("password").score).toBeLessThanOrEqual(1);
    expect(strength("k9#Vt!r2Lq8$wZ4p").score).toBeGreaterThanOrEqual(3);
  });
});

import { masterKeyBytes } from "@shared/keyformat.ts";
group("vault master key", () => {
  it("reads 64 hex characters (openssl rand -hex 32)", () => {
    const k = masterKeyBytes("00ff".repeat(16) + "\n");
    expect(k.length).toBe(32);
    expect(k[0]).toBe(0);
    expect(k[1]).toBe(255);
  });
  it("reads base64 of 32 bytes", () => {
    expect(masterKeyBytes(btoa("a".repeat(32))).length).toBe(32);
  });
  it("rejects anything else", () => {
    expect(masterKeyBytes("not a key!").length).not.toBe(32);
    expect(masterKeyBytes("").length).toBe(0);
  });
});
