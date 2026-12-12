// The network side of the IMAP client (Deno only): see imap.ts for the protocol and parsers.
import { imapHostOk, imapSession, type HeaderMeta, type SearchOpts } from "./imap.ts";

/**
 * Senders of inbox messages whose subject contains one of the words, since a date.
 * Throws "sign_in_failed" when the address or app password is refused.
 */
export async function imapSenders(host: string, user: string, pass: string, opts: SearchOpts): Promise<HeaderMeta[]> {
  if (!imapHostOk(host)) throw new Error("That mail server address isn't allowed");
  const tls = await Deno.connectTls({ hostname: host, port: 993 });
  try {
    return await imapSession(tls, user, pass, opts);
  } finally {
    try {
      tls.close();
    } catch {
      /* already closed */
    }
  }
}

/** Only checks that the address and app password are accepted. */
export async function imapLoginOk(host: string, user: string, pass: string): Promise<boolean> {
  try {
    await imapSenders(host, user, pass, { since: new Date(), subjects: ["beraced-connection-test"], max: 0, timeoutMs: 20_000 });
    return true;
  } catch (e) {
    if ((e as Error).message === "sign_in_failed") return false;
    throw e;
  }
}
