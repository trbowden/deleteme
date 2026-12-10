import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { ExternalLink } from "lucide-react";
import { PageHeader } from "@/components/AppLayout";
import { Confirm } from "@/components/Confirm";
import { RequireTwoStep } from "@/components/RequireTwoStep";
import { PushTestHelp } from "@/components/PushTestHelp";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase } from "@/hooks/useDb";
import { fn } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { COUNTRIES, US_STATES } from "@/lib/geo";
import { disablePushHere, enablePush, pushSupported, sendTestPush, testResultMessage, thisDevicePushOn } from "@/lib/push";

const zones = (): string[] => {
  try { return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf("timeZone"); }
  catch { return ["America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "Europe/London", "UTC"]; }
};

function Section({ title, help, children }: { title: string; help?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border p-4">
      <h2 className="font-semibold">{title}</h2>
      {help && <p className="mb-3 text-sm text-muted-foreground">{help}</p>}
      <div className="space-y-3">{children}</div>
    </section>
  );
}

export default function Settings() {
  const { profile, refresh, mfa, signOut } = useAuth();
  const nav = useNavigate();
  const [f, setF] = useState({ full_name: "", country: "", region: "", timezone: "" });
  const [phone, setPhone] = useState("");
  const [smsConsent, setSmsConsent] = useState(false);
  const [pushHere, setPushHere] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testSent, setTestSent] = useState(false);
  const [hibpKey, setHibpKey] = useState("");
  const [deleteText, setDeleteText] = useState("");

  useEffect(() => {
    if (!profile) return;
    setF({ full_name: profile.full_name ?? "", country: profile.country ?? "", region: profile.region ?? "", timezone: profile.timezone });
    setPhone(profile.phone ?? "");
    setSmsConsent(Boolean(profile.sms_opt_in_at));
  }, [profile]);
  useEffect(() => { thisDevicePushOn().then(setPushHere); }, []);
  if (!profile) return null;

  async function update(patch: Record<string, unknown>, msg = "Saved") {
    const { error } = await supabase.from("profiles").update(patch).eq("id", profile!.id);
    if (error) return toast.error(error.message);
    await refresh();
    toast.success(msg);
  }

  async function testPush() {
    setTesting(true);
    try {
      const m = testResultMessage(await sendTestPush());
      if (m.ok) { toast.success(m.text, { duration: 8000 }); setTestSent(true); }
      else toast.error(m.text);
    } catch (e) { toast.error((e as Error).message); }
    setTesting(false);
  }

  async function togglePush(on: boolean) {
    try {
      if (on) {
        const r = await enablePush(profile!.id);
        if (r === "denied") return toast.error("Your browser blocked notifications. Allow them for this site in the browser's settings, then try again.");
        if (r === "unsupported") return toast.error("This browser can't show DeleteMe notifications.");
        setPushHere(true);
        if (!profile!.notify_push) await update({ notify_push: true }, "Desktop notifications on for this device");
        else toast.success("Desktop notifications on for this device");
      } else {
        await disablePushHere();
        setPushHere(false);
        toast.success("Desktop notifications off for this device");
      }
    } catch (e) { toast.error((e as Error).message); }
  }

  async function saveSms() {
    const p = phone.replace(/[^\d+]/g, "");
    if (!/^\+?\d{10,15}$/.test(p)) return toast.error("Enter a mobile number with area code, e.g. +1 410 555 0123");
    if (!smsConsent) return toast.error("Tick the box to agree to texts first");
    const e164 = p.startsWith("+") ? p : p.length === 10 ? `+1${p}` : `+${p}`;
    await update({ phone: e164, sms_opt_in_at: profile!.sms_opt_in_at ?? new Date().toISOString(), notify_sms: true }, "Texts on for urgent alerts");
  }

  async function saveHibp(key: string | null) {
    try {
      await fn("vault", { action: "save_hibp_key", key });
      setHibpKey("");
      await refresh();
      toast.success(key ? "Key saved. Breach checks by email start with the next scan." : "Key removed and breach checks by email turned off.");
    } catch (e) { toast.error((e as Error).message); }
  }

  async function deleteAll() {
    try {
      await fn("vault", { action: "delete_my_data", confirm: deleteText });
      await signOut();
      toast.success("Your DeleteMe account and everything in it has been deleted.");
      nav("/");
    } catch (e) { toast.error((e as Error).message); }
  }

  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader title="Settings" />

      <Section title="You">
        <div className="grid gap-3 sm:grid-cols-2">
          <div><Label>Your name (used in deletion letters)</Label><Input value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} /></div>
          <div><Label>Email</Label><Input value={profile.email} disabled /></div>
          <div>
            <Label>Country</Label>
            <Select value={f.country} onValueChange={(v) => setF({ ...f, country: v, region: "" })}>
              <SelectTrigger><SelectValue placeholder="Choose" /></SelectTrigger>
              <SelectContent>{COUNTRIES.map(([c, n]) => <SelectItem key={c} value={c}>{n}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          {f.country === "US" && (
            <div>
              <Label>State</Label>
              <Select value={f.region} onValueChange={(v) => setF({ ...f, region: v })}>
                <SelectTrigger><SelectValue placeholder="Choose" /></SelectTrigger>
                <SelectContent>{US_STATES.map(([c, n]) => <SelectItem key={c} value={c}>{n}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          )}
          <div>
            <Label>Time zone (for schedules)</Label>
            <Select value={f.timezone} onValueChange={(v) => setF({ ...f, timezone: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent className="max-h-72">{zones().map((z) => <SelectItem key={z} value={z}>{z.replace(/_/g, " ")}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        </div>
        <Button onClick={() => {
          const moved = f.country !== profile.country || f.region !== (profile.region ?? "");
          update({ full_name: f.full_name.trim() || null, country: f.country || null, region: f.country === "US" ? f.region || null : null, timezone: f.timezone,
            ...(moved ? { location_notices_seen_at: null } : {}) }, moved ? "Saved. Read the notes for your new location." : "Saved");
        }}>Save</Button>
        <p className="text-xs text-muted-foreground">Your location decides which privacy law DeleteMe quotes in deletion letters and how long companies have to answer.</p>
      </Section>

      <Section title="Notifications" help="DeleteMe tells you when a password leaks, a run needs you, or a request deadline passes.">
        <Row label="Desktop notifications" help={pushSupported() ? "Pop-ups from this browser, even when DeleteMe isn't open. Turn on for each computer or phone you use." : "This browser or site isn't set up for desktop notifications."}>
          <Switch checked={pushHere && profile.notify_push} disabled={!pushSupported()} onCheckedChange={togglePush} aria-label="Desktop notifications" />
        </Row>
        {pushHere && profile.notify_push && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Button size="sm" variant="outline" disabled={testing} onClick={testPush}>{testing ? "Sending…" : "Send a test notification"}</Button>
            <span>Sends a sample alert, so you can see what one looks like and check it gets through.</span>
          </div>
        )}
        {testSent && <PushTestHelp onClose={() => setTestSent(false)} />}
        {pushSupported() && typeof Notification !== "undefined" && Notification.permission === "denied" && (
          <p className="text-xs text-amber-700">Your browser is blocking notifications from DeleteMe. To allow them, click the lock or settings icon next to the web address, set Notifications to Allow, reload the page, then turn the switch on.</p>
        )}
        <Row label="Email" help={`To ${profile.email}.`}>
          <Switch checked={profile.notify_email} onCheckedChange={(v) => update({ notify_email: v })} aria-label="Email notifications" />
        </Row>
        <Row label="Text messages (optional)" help="Only for urgent alerts: a newly leaked password, or a deletion that's waiting for you. Message and data rates may apply. Reply STOP to stop.">
          <Switch checked={profile.notify_sms} disabled={!profile.sms_opt_in_at} onCheckedChange={(v) => update(v ? { notify_sms: true } : { notify_sms: false })} aria-label="Text notifications" />
        </Row>
        {!profile.sms_opt_in_at || !profile.notify_sms ? (
          <div className="space-y-2 rounded border p-3">
            <div className="flex flex-wrap items-end gap-2">
              <div><Label>Mobile number</Label><Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+1 410 555 0123" className="w-56" /></div>
              <Button variant="outline" onClick={saveSms}>Turn on texts</Button>
            </div>
            <label className="flex items-start gap-2 text-xs text-muted-foreground">
              <Checkbox checked={smsConsent} onCheckedChange={(v) => setSmsConsent(v === true)} className="mt-0.5" />
              <span>I agree to receive urgent security text messages from DeleteMe at this number. Up to a few messages a month. Reply STOP to opt out, HELP for help. Consent isn't required to use DeleteMe.</span>
            </label>
          </div>
        ) : (
          <div className="text-xs text-muted-foreground">Texts go to {profile.phone}. <button className="underline" onClick={() => update({ notify_sms: false, sms_opt_in_at: null, phone: null }, "Number removed")}>Remove my number</button></div>
        )}
      </Section>

      <Section title="Breach checks by email (Have I Been Pwned)" help="Optional. Checks each of your email addresses against known data breaches. HIBP charges for this, so you use your own key, paid on your own card (from $4.39 a month). Leaked-password checks are free and don't need a key.">
        <Row label={profile.hibp_enabled ? "On, using your key" : "Off"} help={profile.hibp_enabled ? "Your key is stored encrypted and is only used for your checks." : undefined}>
          {profile.hibp_enabled && (
            <Confirm trigger={<Button size="sm" variant="outline">Turn off and remove key</Button>} title="Remove your HIBP key?" body="Breach checks by email stop. Breaches already found stay on your accounts." confirm="Remove" onConfirm={() => saveHibp(null)} />
          )}
        </Row>
        <RequireTwoStep what="save an API key">
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex-1"><Label>{profile.hibp_enabled ? "Replace key" : "Your HIBP API key"}</Label><Input value={hibpKey} onChange={(e) => setHibpKey(e.target.value.trim())} placeholder="32 letters and digits" autoComplete="off" /></div>
            <Button onClick={() => saveHibp(hibpKey)} disabled={hibpKey.length !== 32}>Save key</Button>
          </div>
          <a className="mt-2 inline-flex items-center gap-1 text-xs underline" href="https://haveibeenpwned.com/API/Key" target="_blank" rel="noreferrer">Get a key from haveibeenpwned.com <ExternalLink className="h-3 w-3" /></a>
        </RequireTwoStep>
      </Section>

      <Section title="Two-step sign-in" help="After your password, DeleteMe asks for a 6-digit code from a free authenticator app on your phone, so a stolen password alone can't get in. Needed to save or show passwords and to approve deletions. No text messages; works without a signal.">
        <Row label={mfa === "aal2" || mfa === "enrolled_aal1" ? "On" : "Off"}>
          <Button size="sm" variant={mfa === "none" ? "default" : "outline"} asChild><Link to="/two-step">{mfa === "none" ? "Turn on (step-by-step guide)" : "Manage or set up on a new phone"}</Link></Button>
        </Row>
      </Section>

      <Section title="Delete my DeleteMe account" help="Deletes your saved passwords, accounts list, requests, schedules and history, and cancels any paid plan straight away. This can't be undone. It doesn't delete any account on other sites.">
        <div className="flex flex-wrap items-end gap-2">
          <div><Label>Type DELETE to confirm</Label><Input value={deleteText} onChange={(e) => setDeleteText(e.target.value)} className="w-48" /></div>
          <Confirm trigger={<Button variant="destructive" disabled={deleteText !== "DELETE"}>Delete everything</Button>} destructive
            title="Delete your DeleteMe account for good?" body="Everything is erased now, and your subscription is cancelled with no refund for the rest of the period." confirm="Delete everything" onConfirm={deleteAll} />
        </div>
      </Section>
    </div>
  );
}

function Row({ label, help, children }: { label: string; help?: string; children?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <div className="flex-1"><div className="text-sm font-medium">{label}</div>{help && <div className="text-xs text-muted-foreground">{help}</div>}</div>
      {children}
    </div>
  );
}
