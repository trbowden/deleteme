import { describe, expect, it } from "vitest";
import { managerCsv, pendingUpdates } from "@/lib/managerSync";

const acc = (id: string, status: string, done_at: string | null = null, manager_synced_at: string | null = null) =>
  ({ id, site_name: id, domain: `${id}.com`, username: "me@x.com", status, done_at, manager_synced_at });

describe("password manager updates", () => {
  it("lists changed passwords and closed accounts until they're marked done", () => {
    const accounts = [acc("a", "reviewed"), acc("b", "reviewed", null, "2026-12-10T00:00:00Z"), acc("c", "done", "2026-12-11T00:00:00Z"),
      acc("d", "done", "2026-12-09T00:00:00Z", "2026-12-10T00:00:00Z"), acc("e", "site_gone"), acc("f", "reviewed")];
    const changes = [{ account_id: "a", finished_at: "2026-12-11T00:00:00Z" }, { account_id: "b", finished_at: "2026-12-09T00:00:00Z" }, { account_id: "c", finished_at: "2026-12-11T00:00:00Z" }];
    const p = pendingUpdates(accounts, changes);
    expect(p.changed.map((a) => a.id)).toEqual(["a"]);
    expect(p.remove.map((a) => a.id)).toEqual(["c", "e"]);
  });
  it("writes a CSV Google Password Manager can import", () => {
    expect(managerCsv([{ name: "Hulu", url: "https://hulu.com/", username: "me@x.com", password: 'a,b"c' }]))
      .toBe('name,url,username,password,note\nHulu,https://hulu.com/,me@x.com,"a,b""c",Updated by BEraced\n');
  });
});
