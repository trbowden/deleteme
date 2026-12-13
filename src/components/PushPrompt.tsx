// Dashboard banner: browsers only show notifications after the person clicks Allow on each device,
// so we ask here instead of waiting for them to find the switch in Settings.
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "@/lib/notes";
import { BellRing, X } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { enablePush, pushSupported, sendTestPush, testResultMessage, thisDevicePushOn } from "@/lib/push";
import { supabase } from "@/integrations/supabase/client";

const dismissKey = (userId: string) => `deleteme:push-prompt-dismissed:${userId}`;

export function PushPrompt() {
  const { profile, refresh } = useAuth();
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!profile || !pushSupported()) return;
    if (localStorage.getItem(dismissKey(profile.id))) return;
    if (Notification.permission === "denied") return; // blocked: Settings explains how to unblock
    thisDevicePushOn().then((on) => setShow(!on));
  }, [profile]);

  if (!show || !profile) return null;

  const dismiss = () => {
    localStorage.setItem(dismissKey(profile.id), new Date().toISOString());
    setShow(false);
  };

  const turnOn = async () => {
    setBusy(true);
    try {
      const r = await enablePush(profile.id);
      if (r === "denied") {
        toast.error("Notifications were blocked. To change that later, allow notifications for this site in your browser's settings, then use the switch in Settings > Notifications.");
        dismiss();
        return;
      }
      if (r === "unsupported") { toast.error("This browser can't show desktop notifications."); dismiss(); return; }
      if (!profile.notify_push) await supabase.from("profiles").update({ notify_push: true }).eq("id", profile.id);
      await refresh();
      setShow(false);
      const m = testResultMessage(await sendTestPush());
      if (m.ok) toast.success(`Desktop notifications are on for this computer. ${m.text} Didn't see it? Settings > Notifications has a test button and step-by-step help.`, { duration: 12000 });
      else toast.error(m.text);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mb-4 rounded-lg border border-primary/30 bg-primary/5 p-4">
      <div className="flex items-start gap-3">
        <BellRing className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          <div className="font-medium">Get desktop alerts on this computer</div>
          <p className="mt-1 text-sm text-muted-foreground">
            BEraced can pop up a notice on this computer when one of your passwords shows up in a data leak,
            when a clean-up run needs you to approve something, or when a site misses its deadline to answer a privacy request.
            They appear even when BEraced isn't open. You'll still get the same alerts by email.
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            Click <span className="font-medium">Turn on</span>, then <span className="font-medium">Allow</span> when your browser asks.
            We'll send a test right away so you can see what it looks like. You can turn it off any time in{" "}
            <Link to="/settings" className="underline">Settings</Link>, and you'll need to do this once on each computer or phone you use.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" onClick={turnOn} disabled={busy}>{busy ? "Turning on…" : "Turn on"}</Button>
            <Button size="sm" variant="ghost" onClick={dismiss} disabled={busy}>No thanks</Button>
          </div>
        </div>
        <button onClick={dismiss} aria-label="Close" className="text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
      </div>
    </div>
  );
}
