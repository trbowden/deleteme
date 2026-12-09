// Caller checks for DeleteMe edge functions.
//
// The publishable key alone passes the gateway, so every function decides who may call
// it from the signed-in user's token:
//
//   const caller = await requireUser(req);              // signed in, email confirmed
//   const caller = await requireUser(req, { aal2: true }); // also two-step sign-in
//   caller.db    -> client acting as the user (row-level security applies)
//   caller.admin -> service-role client (use only after the check)
//
// Scheduled calls prove themselves with requireCron(req) (x-cron-token, checked in the database).
import { createClient, type SupabaseClient, type User } from "npm:@supabase/supabase-js@2";

const allowedOrigins = () =>
  (Deno.env.get("APP_ORIGIN") ?? "https://deleteme.marketplatformpro.com").split(",").map((s) => s.trim());

export function corsFor(req: Request): Record<string, string> {
  const origin = req.headers.get("Origin") ?? "";
  const list = allowedOrigins();
  return {
    "Access-Control-Allow-Origin": list.includes(origin) ? origin : list[0],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
}

export class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

export type Caller = { user: User; aal: string; isAdmin: boolean; db: SupabaseClient; admin: SupabaseClient };

const url = () => Deno.env.get("SUPABASE_URL") ?? "";
const serviceKey = () => Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const anonKey = () => Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? "";

let _admin: SupabaseClient | null = null;
export function adminClient(): SupabaseClient {
  _admin ??= createClient(url(), serviceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
  return _admin;
}

function bearer(req: Request): string | null {
  const h = req.headers.get("Authorization") ?? "";
  return h.startsWith("Bearer ") ? h.slice(7).trim() : null;
}

function claims(token: string): Record<string, unknown> {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(part.padEnd(part.length + ((4 - (part.length % 4)) % 4), "=")));
  } catch {
    return {};
  }
}

export async function requireUser(req: Request, opts: { aal2?: boolean; admin?: boolean } = {}): Promise<Caller> {
  const token = bearer(req);
  if (!token) throw new HttpError(401, "Sign in first");
  const admin = adminClient();
  // getUser verifies the token with the auth server, so the claims below can be trusted
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user) throw new HttpError(401, "Sign in first");
  if (!data.user.email_confirmed_at) throw new HttpError(403, "Confirm your email address first", "email_unconfirmed");
  const aal = String(claims(token).aal ?? "aal1");
  const { data: profile } = await admin.from("profiles").select("is_admin").eq("id", data.user.id).maybeSingle();
  const isAdmin = Boolean(profile?.is_admin) && aal === "aal2";
  if ((opts.aal2 || opts.admin) && aal !== "aal2") throw new HttpError(403, "Two-step sign-in required", "aal2_required");
  if (opts.admin && !isAdmin) throw new HttpError(403, "Admins only");
  const db = createClient(url(), anonKey(), {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return { user: data.user, aal, isAdmin, db, admin };
}

export async function requireCron(req: Request): Promise<SupabaseClient> {
  const token = req.headers.get("x-cron-token");
  const admin = adminClient();
  const { data, error } = await admin.rpc("jobs_token_ok", { p_token: token });
  if (error || data !== true) throw new HttpError(401, "Not allowed");
  return admin;
}

/** Wraps a handler with CORS, method check and error-to-response mapping. */
export function serve(handler: (req: Request, body: Record<string, unknown>) => Promise<unknown>) {
  Deno.serve(async (req) => {
    const cors = corsFor(req);
    const reply = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
    if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
    if (req.method !== "POST") return reply({ error: "Method not allowed" }, 405);
    try {
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      const out = await handler(req, body);
      if (out instanceof Response) return out;
      return reply(out ?? { ok: true });
    } catch (e) {
      if (e instanceof HttpError) return reply({ error: e.message, code: e.code }, e.status);
      console.error(e);
      return reply({ error: e instanceof Error ? e.message : "Something went wrong" }, 500);
    }
  });
}

export function str(v: unknown, name: string, max = 500): string {
  if (typeof v !== "string" || !v.trim()) throw new HttpError(400, `${name} is required`);
  if (v.length > max) throw new HttpError(400, `${name} is too long`);
  return v.trim();
}

export function uuid(v: unknown, name: string): string {
  if (typeof v !== "string" || !/^[0-9a-f-]{36}$/i.test(v)) throw new HttpError(400, `${name} is not valid`);
  return v;
}
