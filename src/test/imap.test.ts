import { describe, expect, it } from "vitest";
import { decodeWords, imapHostOk, imapSession, parseFetch, parseSearch, quote, searchCommand, type Wire } from "@shared/imap.ts";

/** A scripted IMAP server: answers each command the client sends. */
function fakeServer(answer: (cmd: string, tag: string) => string, log: string[]): Wire {
  const enc = new TextEncoder();
  let out = enc.encode("* OK IMAP ready\r\n");
  return {
    async read(p) {
      if (!out.length) await new Promise((r) => setTimeout(r, 1));
      if (!out.length) return null;
      const n = Math.min(p.length, out.length, 50); // small pieces, to test reassembly
      p.set(out.subarray(0, n));
      out = out.subarray(n);
      return n;
    },
    async write(p) {
      const line = new TextDecoder().decode(p).trim();
      log.push(line);
      const [tag, ...rest] = line.split(" ");
      out = enc.encode(answer(rest.join(" "), tag));
      return p.length;
    },
  };
}

const hdr = "From: =?UTF-8?B?U2hvcA==?= <hello@shop.example>\r\nSubject: Welcome to Shop\r\nDate: Tue, 1 Mar 2022 10:00:00 +0000\r\n\r\n";

describe("IMAP", () => {
  it("builds a search with nested ORs and quoted words", () => {
    expect(searchCommand(new Date(Date.UTC(2016, 0, 5)), ["welcome", 'say "hi"', "receipt"]))
      .toBe('UID SEARCH SINCE 5-Jan-2016 OR SUBJECT "welcome" OR SUBJECT "say \\"hi\\"" SUBJECT "receipt"');
    expect(() => quote("a\r\nb")).toThrow();
  });
  it("parses search results, header literals and encoded words", () => {
    expect(parseSearch("* SEARCH 4 9 12\r\nb3 OK done\r\n")).toEqual([4, 9, 12]);
    const f = parseFetch(`* 1 FETCH (UID 4 BODY[HEADER.FIELDS (FROM SUBJECT DATE)] {${hdr.length}}\r\n${hdr})\r\nb4 OK\r\n`);
    expect(f[0]).toMatchObject({ from: "Shop <hello@shop.example>", subject: "Welcome to Shop" });
    expect(f[0].date).toBe(Date.UTC(2022, 2, 1, 10));
    expect(decodeWords("=?utf-8?Q?Caf=C3=A9_ok?= =?UTF-8?B?IQ==?=")).toBe("Café ok!");
  });
  it("refuses private or odd mail server names", () => {
    expect(imapHostOk("imap.mail.yahoo.com")).toBe(true);
    expect(imapHostOk("127.0.0.1")).toBe(false);
    expect(imapHostOk("mail.corp")).toBe(false);
    expect(imapHostOk("imap.example.com:25")).toBe(false);
  });
  it("signs in read-only, searches and reads headers only", async () => {
    const log: string[] = [];
    const wire = fakeServer((cmd, tag) => {
      if (cmd.startsWith("LOGIN")) return `${tag} OK signed in\r\n`;
      if (cmd.startsWith("EXAMINE")) return `* 3 EXISTS\r\n${tag} OK [READ-ONLY] done\r\n`;
      if (cmd.startsWith("UID SEARCH")) return `* SEARCH 7\r\n${tag} OK\r\n`;
      if (cmd.startsWith("UID FETCH")) return `* 1 FETCH (UID 7 BODY[HEADER.FIELDS (FROM SUBJECT DATE)] {${hdr.length}}\r\n${hdr})\r\n${tag} OK\r\n`;
      return `${tag} OK bye\r\n`;
    }, log);
    const got = await imapSession(wire, "me@yahoo.com", 'p"w', { since: new Date(0), subjects: ["welcome"], max: 100, timeoutMs: 5000 });
    expect(got).toHaveLength(1);
    expect(log[0]).toBe('b1 LOGIN "me@yahoo.com" "p\\"w"');
    expect(log[1]).toBe("b2 EXAMINE INBOX");
    expect(log.some((l) => /STORE|EXPUNGE|COPY|MOVE|DELETE/.test(l))).toBe(false);
  });
  it("reports a refused password", async () => {
    const wire = fakeServer((cmd, tag) => `${tag} NO [AUTHENTICATIONFAILED] bad\r\n`, []);
    await expect(imapSession(wire, "me@yahoo.com", "x", { since: new Date(0), subjects: ["a"], max: 1, timeoutMs: 5000 })).rejects.toThrow("sign_in_failed");
  });
});
