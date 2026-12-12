// A small read-only IMAP client for finding accounts in Yahoo, AOL, iCloud and other mailboxes.
// It signs in with an app password over TLS (port 993), opens the inbox read-only (EXAMINE), searches
// subjects and reads only the From, Subject and Date headers. It never changes, moves or deletes mail.
// The parsers are pure functions (tested in src/test/imap.test.ts); imapSenders needs Deno.

export interface HeaderMeta { from: string; subject: string; date: number }

export const IMAP_HOSTS: Record<string, string> = {
  yahoo: "imap.mail.yahoo.com",
  aol: "imap.aol.com",
  icloud: "imap.mail.me.com",
};

/** Host names only: no IP addresses or local names (the function must not be pointed at private networks). */
export function imapHostOk(host: string): boolean {
  const h = host.trim().toLowerCase();
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(h)) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) return false;
  return !/(^|\.)(localhost|local|internal|lan|home|corp)$/.test(h);
}

/** IMAP quoted string. */
export function quote(s: string): string {
  if (/[\r\n]/.test(s)) throw new Error("Line breaks aren't allowed here");
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** SEARCH criteria: since a date, any of the subject words (IMAP's OR takes exactly two keys). */
export function searchCommand(since: Date, subjects: string[]): string {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const d = `${since.getUTCDate()}-${months[since.getUTCMonth()]}-${since.getUTCFullYear()}`;
  const keys = subjects.map((s) => `SUBJECT ${quote(s)}`);
  let any = keys[keys.length - 1];
  for (let i = keys.length - 2; i >= 0; i--) any = `OR ${keys[i]} ${any}`;
  return `UID SEARCH SINCE ${d} ${any}`;
}

/** UIDs from "* SEARCH 1 2 3" lines. */
export function parseSearch(text: string): number[] {
  const out: number[] = [];
  for (const line of text.split("\r\n")) {
    const m = /^\* SEARCH ?(.*)$/i.exec(line);
    if (m) for (const n of m[1].trim().split(/\s+/)) if (/^\d+$/.test(n)) out.push(Number(n));
  }
  return out;
}

/** Decodes MIME encoded words (=?UTF-8?B?...?= and =?...?Q?...?=) in a header value. */
export function decodeWords(v: string): string {
  // whitespace between two encoded words isn't part of the text
  return v.replace(/\?=\s+=\?/g, "?==?").replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (_m, cs: string, enc: string, data: string) => {
    try {
      const bytes = enc.toUpperCase() === "B"
        ? Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
        : Uint8Array.from(data.replace(/_/g, " ").replace(/=([0-9a-f]{2})/gi, (_x, h) => String.fromCharCode(parseInt(h, 16))), (c) => c.charCodeAt(0));
      return new TextDecoder(cs.toLowerCase() === "utf8" ? "utf-8" : cs).decode(bytes);
    } catch {
      return data;
    }
  });
}

/** Header fields from one header block (unfolds continuation lines). */
export function parseHeaders(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  const unfolded = block.replace(/\r?\n[ \t]+/g, " ");
  for (const line of unfolded.split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) out[line.slice(0, i).trim().toLowerCase()] = decodeWords(line.slice(i + 1).trim());
  }
  return out;
}

/**
 * The header blocks in a FETCH response. Each block arrives as an IMAP literal "{n}\r\n" followed by
 * n bytes; the text is decoded one byte per character so n can be used as a length.
 */
export function parseFetch(text: string): HeaderMeta[] {
  const out: HeaderMeta[] = [];
  const re = /\{(\d+)\}\r\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const start = m.index + m[0].length;
    const block = text.slice(start, start + Number(m[1]));
    re.lastIndex = start + Number(m[1]);
    const h = parseHeaders(block);
    const t = Date.parse(h.date ?? "");
    out.push({ from: h.from ?? "", subject: h.subject ?? "", date: Number.isFinite(t) ? t : 0 });
  }
  return out;
}

/** The parts of a TLS connection the client uses (a fake one in tests). */
export interface Wire { read(p: Uint8Array): Promise<number | null>; write(p: Uint8Array): Promise<number> }

/** Reads responses from an IMAP connection, one tagged command at a time. */
class Conn {
  private buf = "";
  private dec = new TextDecoder("latin1");
  private enc = new TextEncoder();
  private n = 0;
  constructor(private c: Wire) {}

  private async more(deadline: number) {
    const chunk = new Uint8Array(65536);
    const left = deadline - Date.now();
    if (left <= 0) throw new Error("The mail server took too long to answer");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const got = await Promise.race([
      this.c.read(chunk),
      new Promise<null>((_, rej) => (timer = setTimeout(() => rej(new Error("The mail server took too long to answer")), left))),
    ]).finally(() => clearTimeout(timer));
    if (got === null) throw new Error("The mail server closed the connection");
    this.buf += this.dec.decode(chunk.subarray(0, got));
  }

  /** Waits for the server's greeting line. */
  async greeting(deadline: number) {
    while (!this.buf.includes("\r\n")) await this.more(deadline);
    const line = this.buf.slice(0, this.buf.indexOf("\r\n"));
    this.buf = this.buf.slice(line.length + 2);
    if (!/^\* (OK|PREAUTH)/i.test(line)) throw new Error("The mail server didn't accept the connection");
  }

  /** Sends one command and returns everything up to and including its tagged reply. */
  async cmd(command: string, deadline: number): Promise<{ ok: boolean; text: string; status: string }> {
    const tag = `b${++this.n}`;
    await this.c.write(this.enc.encode(`${tag} ${command}\r\n`));
    for (;;) {
      // a tagged reply starts a line; literals can contain anything, so skip over them
      let pos = 0;
      let found = -1;
      while (pos < this.buf.length) {
        const eol = this.buf.indexOf("\r\n", pos);
        if (eol < 0) break;
        const line = this.buf.slice(pos, eol);
        const lit = /\{(\d+)\}$/.exec(line);
        if (lit) {
          const next = eol + 2 + Number(lit[1]);
          if (next > this.buf.length) break;
          pos = next;
          continue;
        }
        if (line.startsWith(`${tag} `)) {
          found = eol;
          break;
        }
        pos = eol + 2;
      }
      if (found >= 0) {
        const text = this.buf.slice(0, found + 2);
        this.buf = this.buf.slice(found + 2);
        const status = text.slice(text.lastIndexOf(`${tag} `) + tag.length + 1).trim();
        return { ok: /^OK/i.test(status), text, status };
      }
      await this.more(deadline);
    }
  }
}

/**
 * Senders of inbox messages whose subject contains one of the words, since a date.
 * Throws "sign_in_failed" when the address or app password is refused.
 */
export interface SearchOpts { since: Date; subjects: string[]; max: number; timeoutMs: number }

/** The conversation itself, over any connection. */
export async function imapSession(wire: Wire, user: string, pass: string, opts: SearchOpts): Promise<HeaderMeta[]> {
  const deadline = Date.now() + opts.timeoutMs;
  const c = new Conn(wire);
  await c.greeting(deadline);
  const login = await c.cmd(`LOGIN ${quote(user)} ${quote(pass)}`, deadline);
  if (!login.ok) throw new Error("sign_in_failed");
  const box = await c.cmd("EXAMINE INBOX", deadline);
  if (!box.ok) throw new Error("The inbox couldn't be opened");
  const out: HeaderMeta[] = [];
  if (opts.max > 0) {
    const found = await c.cmd(searchCommand(opts.since, opts.subjects), deadline);
    if (!found.ok) throw new Error("The mail server refused the search");
    const uids = parseSearch(found.text).slice(-opts.max);
    for (let i = 0; i < uids.length; i += 200) {
      const r = await c.cmd(`UID FETCH ${uids.slice(i, i + 200).join(",")} (BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE)])`, deadline);
      if (r.ok) out.push(...parseFetch(r.text));
    }
  }
  await c.cmd("LOGOUT", deadline).catch(() => null);
  return out;
}

