// Password vault: envelope encryption with Web Crypto (works in Deno and Workers).
//
//   master key  (function secret VAULT_MASTER_KEY, 32 random bytes: 64 hex characters, or base64)
//     └─ wraps each user's data key (user_secrets.wrapped_data_key)
//          ├─ encrypts that user's passwords (credentials.password_ciphertext)
//          ├─ encrypts their HIBP key and Gmail refresh tokens
//          └─ derives (HKDF) the HMAC key for password fingerprints (reuse detection)
//
// A database leak alone reveals no passwords: the master key never touches the database.
// Every decryption of a password is written to account_events as 'vault_read'.
import { masterKeyBytes } from "./keyformat.ts";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}
export function unb64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

let masterPromise: Promise<CryptoKey> | null = null;
function masterKey(): Promise<CryptoKey> {
  masterPromise ??= (async () => {
    const raw = Deno.env.get("VAULT_MASTER_KEY");
    if (!raw) throw new Error("The vault is not configured (VAULT_MASTER_KEY missing)");
    const bytes = masterKeyBytes(raw);
    if (bytes.length !== 32) throw new Error("VAULT_MASTER_KEY must be 32 bytes: 64 hex characters (openssl rand -hex 32) or base64");
    return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
  })();
  masterPromise.catch(() => { masterPromise = null; }); // a fixed secret works without waiting for a restart
  return masterPromise;
}

async function seal(key: CryptoKey, data: Uint8Array<ArrayBuffer>, aad: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(aad) }, key, data));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return b64(out);
}

async function open(key: CryptoKey, sealed: string, aad: string): Promise<Uint8Array<ArrayBuffer>> {
  const all = unb64(sealed);
  const iv = all.slice(0, 12);
  const ct = all.slice(12);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: enc.encode(aad) }, key, ct));
}

export interface UserKeys {
  userId: string;
  version: number;
  aes: CryptoKey;
  hmac: CryptoKey;
}

async function keysFromRaw(userId: string, raw: Uint8Array<ArrayBuffer>, version: number): Promise<UserKeys> {
  const aes = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  const base = await crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]);
  const hmac = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: enc.encode("deleteme-fingerprint-v1"), info: enc.encode(userId) },
    base,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign"],
  );
  raw.fill(0);
  return { userId, version, aes, hmac };
}

/** The user's keys, creating their data key on first use. Service-role client only. */
export async function userKeys(admin: SupabaseClient, userId: string): Promise<UserKeys> {
  const mk = await masterKey();
  const { data, error } = await admin.from("user_secrets").select("wrapped_data_key, key_version").eq("user_id", userId).maybeSingle();
  if (error) throw error;
  if (data) {
    const raw = await open(mk, data.wrapped_data_key, `dk:${userId}`);
    return keysFromRaw(userId, raw, data.key_version);
  }
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const wrapped = await seal(mk, raw, `dk:${userId}`);
  const { error: insErr } = await admin.from("user_secrets").insert({ user_id: userId, wrapped_data_key: wrapped });
  if (insErr) {
    // another request created it first: use theirs
    if (String(insErr.code) === "23505") return userKeys(admin, userId);
    throw insErr;
  }
  return keysFromRaw(userId, raw, 1);
}

/** Encrypt a string bound to its purpose (e.g. `pw:<account id>`), so ciphertexts can't be swapped. */
export function encryptFor(keys: UserKeys, plaintext: string, purpose: string): Promise<string> {
  return seal(keys.aes, enc.encode(plaintext), `${keys.userId}:${purpose}`);
}

export async function decryptFor(keys: UserKeys, sealed: string, purpose: string): Promise<string> {
  return dec.decode(await open(keys.aes, sealed, `${keys.userId}:${purpose}`));
}

/** HMAC fingerprint of a password, per user: equal passwords give equal fingerprints, nothing else is revealed. */
export async function fingerprint(keys: UserKeys, password: string): Promise<string> {
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", keys.hmac, enc.encode(password)));
  return b64(sig);
}

/** SHA-1 hex (upper case) for the Pwned Passwords range API. */
export async function sha1Hex(s: string): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-1", enc.encode(s)));
  return Array.from(h, (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

export const credentialPurpose = (accountId: string) => `pw:${accountId}`;
