import { createClient } from "@supabase/supabase-js";

// Project `deleteme`. The publishable key is public by design; all access is enforced by
// row-level security and the functions' own caller checks. Set VITE_SUPABASE_URL and
// VITE_SUPABASE_PUBLISHABLE_KEY at build time (GitHub repository variables).
const url = import.meta.env.VITE_SUPABASE_URL || "";
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || "";

export const supabaseConfigured = Boolean(url && key);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const supabase = createClient<any>(url || "https://example.supabase.co", key || "missing", {
  auth: { persistSession: true, autoRefreshToken: true, storage: localStorage, detectSessionInUrl: true, flowType: "pkce" },
});

/** Calls an edge function and throws its error message. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function fn<T = any>(name: string, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    let msg = error.message;
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const j = await (error as any).context?.json?.();
      if (j?.error) msg = j.error;
    } catch {
      /* keep message */
    }
    throw new Error(msg);
  }
  return data as T;
}
