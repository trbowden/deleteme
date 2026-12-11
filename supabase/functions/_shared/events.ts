import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

export async function logEvent(
  admin: SupabaseClient,
  userId: string,
  accountId: string | null,
  kind: string,
  message: string,
  data: Record<string, unknown> = {},
): Promise<void> {
  const { error } = await admin.from("account_events").insert({ user_id: userId, account_id: accountId, kind, message, data });
  if (error) console.error("logEvent", error);
}
