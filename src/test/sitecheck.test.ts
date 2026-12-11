import { describe, expect, it } from "vitest";
import { isNetworkError, siteVerdict } from "@shared/sitecheck.ts";

const now = new Date("2026-12-11T22:00:00Z");
const dead = [{ url: "https://x.com/", ok: false, error: "connection reset" }, { url: "http://x.com/", ok: false, error: "connection reset" }];

describe("site check verdict", () => {
  it("no DNS records means gone", () => {
    expect(siteVerdict({ dns: "none", web: [], archive_last: "2026-12-01", down_since: null }, now).verdict).toBe("gone");
  });
  it("any answer, even 403, means the site exists", () => {
    expect(siteVerdict({ dns: "ok", web: [...dead, { url: "https://www.x.com/", ok: false, status: 403 }], archive_last: null, down_since: null }, now).verdict).toBe("up");
  });
  it("first failure with a recent archive copy is only down", () => {
    const v = siteVerdict({ dns: "ok", web: dead, archive_last: "2026-11-20", down_since: null }, now);
    expect(v.verdict).toBe("down");
    expect(v.reason).toMatch(/check again tomorrow/);
  });
  it("down again a day later is gone", () => {
    expect(siteVerdict({ dns: "ok", web: dead, archive_last: "2026-11-20", down_since: "2026-12-10T20:00:00Z" }, now).verdict).toBe("gone");
  });
  it("no answer and nothing archived in a year is gone", () => {
    expect(siteVerdict({ dns: "ok", web: dead, archive_last: "2023-04-02", down_since: null }, now)).toMatchObject({ verdict: "gone" });
    expect(siteVerdict({ dns: "ok", web: dead, archive_last: null, down_since: null }, now)).toMatchObject({ verdict: "gone" });
  });
  it("server errors count as no answer", () => {
    expect(siteVerdict({ dns: "ok", web: [{ url: "https://x.com/", ok: false, status: 503 }], archive_last: "2026-12-01", down_since: null }, now).verdict).toBe("down");
  });
  it("recognises the robot's network errors", () => {
    expect(isNetworkError("The robot stopped: net::ERR_CONNECTION_RESET at https://www.analyticbridge.com/")).toBe(true);
    expect(isNetworkError("The page didn't look as expected")).toBe(false);
  });
});
