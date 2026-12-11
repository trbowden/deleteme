import { describe, expect, it } from "vitest";
import { isNetworkError, looksParked, siteVerdict } from "@shared/sitecheck.ts";

const now = new Date("2026-12-11T22:00:00Z");
const dead = [{ url: "https://x.com/", ok: false, error: "connection reset" }, { url: "http://x.com/", ok: false, error: "connection reset" }];

describe("site check verdict", () => {
  it("no DNS records means gone", () => {
    expect(siteVerdict({ dns: "none", web: [], archive_last: "2026-12-01", down_since: null }, now).verdict).toBe("gone");
  });
  it("any answer, even 403, means the site exists", () => {
    expect(siteVerdict({ domain: "x.com", dns: "ok", web: [...dead, { url: "https://www.x.com/", ok: false, status: 403 }], archive_last: null, down_since: null }, now).verdict).toBe("up");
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
    expect(siteVerdict({ dns: "ok", web: dead, archive_last: null, down_since: null }, now)).toMatchObject({ verdict: "down" });
  });
  it("only http and not archived since 2017 is abandoned (Analyticbridge)", () => {
    const web = [
      { url: "https://www.analyticbridge.com/", ok: false, error: "tls handshake eof" },
      { url: "http://www.analyticbridge.com/", ok: true, status: 200, final_url: "http://www.analyticbridge.com/" },
    ];
    const v = siteVerdict({ domain: "analyticbridge.com", dns: "ok", web, archive_last: "2017-04-12", down_since: null }, now);
    expect(v.verdict).toBe("abandoned");
    expect(v.reason).toMatch(/April 2017/);
    expect(v.reason).toMatch(/encryption/);
  });
  it("only http but recently seen is insecure", () => {
    const web = [{ url: "http://x.com/", ok: true, status: 200, final_url: "http://x.com/" }];
    expect(siteVerdict({ domain: "x.com", dns: "ok", web, archive_last: "2026-10-01", down_since: null }, now).verdict).toBe("insecure");
  });
  it("a redirect to another domain is moved", () => {
    const web = [{ url: "https://old.com/", ok: true, status: 200, final_url: "https://www.newco.com/welcome" }];
    expect(siteVerdict({ domain: "old.com", dns: "ok", web, archive_last: "2026-10-01", down_since: null }, now)).toMatchObject({ verdict: "moved", moved_to: "newco.com" });
  });
  it("a parked page is gone", () => {
    const web = [{ url: "https://x.com/", ok: true, status: 200, final_url: "https://x.com/", parked: true }];
    expect(siteVerdict({ domain: "x.com", dns: "ok", web, archive_last: "2026-10-01", down_since: null }, now).verdict).toBe("gone");
    expect(looksParked("<h1>This domain is for sale!</h1>")).toBe(true);
    expect(looksParked("<h1>Welcome back</h1>")).toBe(false);
  });
  it("server errors count as no answer", () => {
    expect(siteVerdict({ dns: "ok", web: [{ url: "https://x.com/", ok: false, status: 503 }], archive_last: "2026-12-01", down_since: null }, now).verdict).toBe("down");
  });
  it("recognises the robot's network errors", () => {
    expect(isNetworkError("The robot stopped: net::ERR_CONNECTION_RESET at https://www.analyticbridge.com/")).toBe(true);
    expect(isNetworkError("The page didn't look as expected")).toBe(false);
  });
});
