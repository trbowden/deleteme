// Two-step sign-in (authenticator app). Required for Admin and before DeleteMe stores or shows any password.
// Written for someone who has never used an authenticator app: the whole process is explained on this one page,
// and the QR code is always shown while setting up (with an "open the app" link for people on their phone).
import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { CheckCircle2, KeyRound, ShieldCheck, Smartphone } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/AppLayout";
import { Confirm } from "@/components/Confirm";

type Setup = { factorId: string; qr: string; secret: string; uri: string };

const APPS = [
  { name: "Passwords app (iPhone, iOS 18 or later)", note: "Already on your iPhone. Open Passwords, tap Codes, then +." },
  { name: "Google Authenticator", note: "Free for iPhone and Android.", ios: "https://apps.apple.com/app/google-authenticator/id388497605", android: "https://play.google.com/store/apps/details?id=com.google.android.apps.authenticator2" },
  { name: "Microsoft Authenticator", note: "Free for iPhone and Android.", ios: "https://apps.apple.com/app/microsoft-authenticator/id983156458", android: "https://play.google.com/store/apps/details?id=com.azure.authenticator" },
  { name: "1Password or Authy", note: "Fine too, if you already use one." },
];

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground">{n}</span>
      <div className="min-w-0 flex-1 space-y-2"><div className="font-medium">{title}</div>{children}</div>
    </li>
  );
}

function WhatIsIt() {
  return (
    <div className="rounded-lg border bg-muted/40 p-4 text-sm">
      <div className="mb-1 flex items-center gap-2 font-medium"><ShieldCheck className="h-4 w-4" /> What is two-step sign-in?</div>
      <p>When you sign in, DeleteMe asks for your password and then a 6-digit code from an app on your phone. The code changes every 30 seconds, and only your phone can make it. Someone who steals your password still can't get in without your phone.</p>
      <p className="mt-2">It's free, works without a phone signal or internet, and no text messages are sent. You set it up once; after that it takes a few seconds each time you sign in.</p>
    </div>
  );
}

function CodeInput({ code, setCode, onSubmit, busy, label }: { code: string; setCode: (v: string) => void; onSubmit: () => void; busy: boolean; label: string }) {
  return (
    <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
      <Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} autoFocus
        onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} placeholder="123456" className="w-36 text-lg tracking-widest" aria-label="6-digit code" />
      <Button type="submit" disabled={code.length !== 6 || busy}>{label}</Button>
    </form>
  );
}

export default function TwoStep() {
  const { mfa, refresh, profile } = useAuth();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const next = params.get("next") ?? "/dashboard";
  const [loading, setLoading] = useState(true);
  const [verifiedId, setVerifiedId] = useState<string | null>(null);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  // Start a fresh setup: drop any half-finished one and make a new QR code.
  const startSetup = async () => {
    const { data } = await supabase.auth.mfa.listFactors();
    for (const f of data?.all ?? []) if (f.status !== "verified") await supabase.auth.mfa.unenroll({ factorId: f.id });
    const { data: en, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: `DeleteMe ${new Date().toISOString().slice(0, 16)}`, issuer: "DeleteMe" });
    if (error) { toast.error(error.message); return; }
    setSetup({ factorId: en.id, qr: en.totp.qr_code, secret: en.totp.secret, uri: en.totp.uri });
    setCode("");
  };

  useEffect(() => {
    (async () => {
      const { data } = await supabase.auth.mfa.listFactors();
      const verified = data?.totp?.find((f) => f.status === "verified");
      if (verified) setVerifiedId(verified.id);
      else await startSetup();
      setLoading(false);
    })();
  }, []);

  const verify = async () => {
    const factorId = setup?.factorId ?? verifiedId;
    if (!factorId) return;
    setBusy(true);
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code: code.trim() });
    setBusy(false);
    if (error) {
      setCode("");
      return toast.error("That code didn't match. Codes change every 30 seconds: enter the one your app shows now.");
    }
    // Setting up on a new phone: remove the old phone's entry once the new one works.
    if (setup && verifiedId && verifiedId !== setup.factorId) await supabase.auth.mfa.unenroll({ factorId: verifiedId });
    await refresh();
    toast.success(setup ? "Two-step sign-in is on" : "Signed in");
    nav(next);
  };

  const turnOff = async () => {
    if (!verifiedId) return;
    const { error } = await supabase.auth.mfa.unenroll({ factorId: verifiedId });
    if (error) return toast.error(error.message);
    await refresh();
    toast.success("Two-step sign-in is off");
    nav("/settings");
  };

  if (loading) return <div className="text-sm text-muted-foreground">Loading…</div>;

  // ---- Setting up (first time, or on a new phone) ----
  if (setup) {
    return (
      <div className="max-w-2xl space-y-6">
        <PageHeader title={verifiedId ? "Set up two-step sign-in on a new phone" : "Turn on two-step sign-in"}
          subtitle={profile?.is_admin ? "Admins need two-step sign-in. It's also needed to save or show passwords." : "Needed before DeleteMe saves or shows passwords. About two minutes, once."} />
        <WhatIsIt />
        <ol className="space-y-6">
          <Step n={1} title="Get an authenticator app on your phone">
            <p className="text-sm text-muted-foreground">An authenticator app makes the 6-digit codes. Use any one of these:</p>
            <ul className="space-y-1 text-sm">
              {APPS.map((a) => (
                <li key={a.name}><span className="font-medium">{a.name}</span>: {a.note}
                  {a.ios && <> <a className="underline" href={a.ios} target="_blank" rel="noreferrer">App Store</a> · <a className="underline" href={a.android} target="_blank" rel="noreferrer">Google Play</a></>}
                </li>
              ))}
            </ul>
          </Step>

          <Step n={2} title="Add DeleteMe to the app with this QR code">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
              <img src={setup.qr} alt="QR code that adds DeleteMe to your authenticator app" className="h-48 w-48 shrink-0 rounded-md border bg-white p-2" />
              <div className="space-y-2 text-sm">
                <p><span className="font-medium">On a computer:</span> point your phone's camera at the QR code and tap the link that appears, or open your authenticator app, tap <span className="font-medium">+</span> (or "Add a code"), choose "Scan a QR code" and point it at the screen.</p>
                <p><span className="font-medium">On this phone:</span> you can't scan your own screen, so tap the button instead. It opens your authenticator app with DeleteMe ready to add.</p>
                <Button size="sm" variant="outline" asChild><a href={setup.uri}><Smartphone className="mr-1 h-4 w-4" /> Add to my authenticator app</a></Button>
                <p className="text-xs text-muted-foreground">Nothing happens? Open the app, choose "Enter a setup key" (or "Enter code manually") and type this key: <code className="break-all rounded bg-muted px-1">{setup.secret}</code>. Account name: your email. Type: time-based.</p>
              </div>
            </div>
          </Step>

          <Step n={3} title="Type the 6-digit code the app shows for DeleteMe">
            <p className="text-sm text-muted-foreground">The app now lists DeleteMe with a 6-digit code that changes every 30 seconds. Type the code shown right now. If it's about to change, wait for the next one.</p>
            <CodeInput code={code} setCode={setCode} onSubmit={verify} busy={busy} label="Turn on" />
          </Step>

          <Step n={4} title="From now on, when you sign in">
            <p className="text-sm text-muted-foreground">Enter your email and password as usual. DeleteMe then asks for a code: open the authenticator app, find DeleteMe, and type the 6-digit code it shows.</p>
            <p className="text-sm text-muted-foreground">Keep the app on your phone. If you get a new phone, move your codes with the app's transfer or backup option, or sign in on the old phone first and use "Set up on a new phone" in Settings. If you lose your phone, contact DeleteMe support to reset it.</p>
          </Step>
        </ol>
        {verifiedId && <Button variant="ghost" onClick={() => setSetup(null)}>Cancel, keep my current phone</Button>}
      </div>
    );
  }

  // ---- Already on, and this sign-in is verified: manage ----
  if (mfa === "aal2") {
    return (
      <div className="max-w-2xl space-y-6">
        <PageHeader title="Two-step sign-in" subtitle="On. Each time you sign in, you'll enter a code from your authenticator app." />
        <div className="flex items-center gap-2 text-sm"><CheckCircle2 className="h-4 w-4 text-green-600" /> Your authenticator app is set up for DeleteMe.</div>
        <div className="flex flex-wrap gap-2">
          {params.get("next") && <Button onClick={() => nav(next)}>Continue</Button>}
          <Button variant="outline" onClick={startSetup}><Smartphone className="mr-1 h-4 w-4" /> Set up on a new phone</Button>
          {!profile?.is_admin && (
            <Confirm trigger={<Button variant="ghost">Turn off</Button>} destructive title="Turn off two-step sign-in?"
              body="You'll sign in with only your password, and DeleteMe won't save or show passwords until you turn it on again." confirm="Turn off" onConfirm={turnOff} />
          )}
        </div>
        {profile?.is_admin && <p className="text-xs text-muted-foreground">Admins can't turn two-step sign-in off.</p>}
        <WhatIsIt />
      </div>
    );
  }

  // ---- Already on: enter the code for this sign-in ----
  return (
    <div className="max-w-lg space-y-6">
      <PageHeader title="Enter your sign-in code" subtitle="Your account has two-step sign-in turned on." />
      <ol className="space-y-5">
        <Step n={1} title="Open your authenticator app">
          <p className="text-sm text-muted-foreground">The app you used when you turned on two-step sign-in: for example the iPhone Passwords app (tap Codes), Google Authenticator, Microsoft Authenticator, 1Password or Authy.</p>
        </Step>
        <Step n={2} title="Find DeleteMe and type its 6-digit code">
          <p className="text-sm text-muted-foreground">The code changes every 30 seconds. Type the one shown right now.</p>
          <CodeInput code={code} setCode={setCode} onSubmit={verify} busy={busy} label="Sign in" />
        </Step>
      </ol>
      <div className="rounded-lg border bg-muted/40 p-4 text-sm">
        <div className="mb-1 flex items-center gap-2 font-medium"><KeyRound className="h-4 w-4" /> No DeleteMe in your app, or lost your phone?</div>
        <p>On a new phone, check whether your app moved your codes over (Google Authenticator: Transfer accounts; Microsoft Authenticator and 1Password: cloud backup). Otherwise contact DeleteMe support, who can reset two-step sign-in so you can set it up again.</p>
        <p className="mt-2"><Link className="underline" to="/" onClick={() => supabase.auth.signOut()}>Sign out</Link></p>
      </div>
    </div>
  );
}
