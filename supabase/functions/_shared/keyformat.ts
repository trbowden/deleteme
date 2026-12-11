// Pure: shared by the vault function and the tests.
/** The README says `openssl rand -hex 32` (64 hex characters); base64 of 32 bytes works too. */
export function masterKeyBytes(raw: string): Uint8Array<ArrayBuffer> {
  const t = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(t)) {
    const out = new Uint8Array(32);
    for (let i = 0; i < 32; i++) out[i] = parseInt(t.slice(i * 2, i * 2 + 2), 16);
    return out;
  }
  try {
    const bin = atob(t);
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return new Uint8Array(0);
  }
}
