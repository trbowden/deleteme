import { describe, expect, it } from "vitest";
import { mailboxLoginFor, otherAddresses } from "@/lib/addresses";

const row = (id: string, domain: string, username: string, has_password = true) => ({ id, site_name: domain, domain, username, has_password });

describe("other addresses in the password list", () => {
  const rows = [
    row("1", "netflix.com", "Tim@Example.org"), row("2", "amazon.com", "tim@example.org"), row("3", "google.com", "old.tim@gmail.com"),
    row("4", "hulu.com", "old.tim@gmail.com"), row("5", "zoom.us", "me@gmail.com"), row("6", "reddit.com", "timmy"), row("7", "example.org", "tim@example.org"),
    row("8", "yahoo.com", "gone@yahoo.com"),
  ];
  it("lists each new address once, with its count and the mailbox's own login", () => {
    const f = otherAddresses(rows, ["me@gmail.com"], ["gone@yahoo.com"]);
    expect(f).toEqual([
      { email: "tim@example.org", accounts: 3, mailboxLogin: { id: "7", site_name: "example.org" } },
      { email: "old.tim@gmail.com", accounts: 2, mailboxLogin: { id: "3", site_name: "google.com" } },
    ]);
  });
  it("finds the login for an address already added", () => {
    expect(mailboxLoginFor(rows, "OLD.tim@gmail.com")).toEqual({ id: "3", site_name: "google.com" });
    expect(mailboxLoginFor(rows, "me@gmail.com")).toBeNull();
  });
});
