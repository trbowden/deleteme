import { describe, expect, it } from "vitest";
import { isSensitiveSite } from "@shared/sensitive.ts";

describe("sites the robot leaves alone unless asked", () => {
  it("knows banks, brokers, card, loan and government sites", () => {
    for (const d of ["wellsfargo.com", "sws-gateway.schwab.com", "global.americanexpress.com", "discover.com", "mva.maryland.gov", "login.salliemae.com", "irs.gov", "mysecu-bank.com", "statefcu.org"]) {
      expect(isSensitiveSite(d), d).toBe(true);
    }
  });
  it("leaves ordinary sites alone", () => {
    for (const d of ["hulu.com", "linkedin.com", "zoom.us", "weebly.com", "nytimes.com", "groupon.com", "golfchannel.com", "discord.com", "banksy.co.uk"]) {
      expect(isSensitiveSite(d), d).toBe(false);
    }
  });
});
