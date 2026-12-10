import { supabase } from "@/integrations/supabase/client";

const VAPID = import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined;

export const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window && Boolean(VAPID);

function urlB64(b64: string) {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

/** Asks the browser for permission and saves this device's push address. */
export async function enablePush(userId: string): Promise<"on" | "denied" | "unsupported"> {
  if (!pushSupported()) return "unsupported";
  const perm = await Notification.requestPermission();
  if (perm !== "granted") return "denied";
  const reg = await navigator.serviceWorker.register("/sw.js");
  await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64(VAPID!) }));
  const j = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
  const { error } = await supabase.from("push_subscriptions").upsert(
    { user_id: userId, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, user_agent: navigator.userAgent.slice(0, 200) },
    { onConflict: "endpoint" },
  );
  if (error) throw error;
  return "on";
}

export async function thisDevicePushOn(): Promise<boolean> {
  if (!pushSupported()) return false;
  const reg = await navigator.serviceWorker.getRegistration("/sw.js");
  return Boolean(await reg?.pushManager.getSubscription());
}

export async function disablePushHere() {
  const reg = await navigator.serviceWorker.getRegistration("/sw.js");
  const sub = await reg?.pushManager.getSubscription();
  if (sub) {
    await supabase.from("push_subscriptions").delete().eq("endpoint", sub.endpoint);
    await sub.unsubscribe();
  }
}

export type PushTest = { configured: boolean; devices: number; sent: number };

/** Asks the server to send a test notification to each device the user turned on. */
export async function sendTestPush(): Promise<PushTest> {
  const { fn } = await import("@/integrations/supabase/client");
  return fn<PushTest>("vault", { action: "test_push" });
}

/** The browser this is, by its everyday name, so help can name it. */
export function browserName(): string {
  const ua = navigator.userAgent;
  if (/Edg\//.test(ua)) return "Microsoft Edge";
  if (/Firefox\//.test(ua)) return "Firefox";
  if (/Chrome\//.test(ua)) return "Google Chrome";
  if (/Safari\//.test(ua)) return "Safari";
  return "your browser";
}

/** A short, plain message for a test result, for a toast. */
export function testResultMessage(r: PushTest): { ok: boolean; text: string } {
  if (!r.configured) return { ok: false, text: "Desktop notifications aren't set up on the server yet. Please contact support." };
  if (!r.devices) return { ok: false, text: "Desktop notifications aren't on for any computer yet. Turn on the switch first." };
  if (!r.sent) return { ok: false, text: "The test couldn't reach this computer. Turn the switch off, then on again, and send another test." };
  return { ok: true, text: `Test sent. Within a few seconds, a notice titled "Test from DeleteMe" should appear in a corner of your screen (top right on a Mac, bottom right on Windows).` };
}
