// Two-step sign-in (authenticator app). Required before DeleteMe stores or shows any password.
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/AppLayout";

export default function TwoStep() {
  const { mfa, refresh } = useAuth();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const next = params.get("next") ?? "/dashboard";
  const [factorId, setFactorId] = useState<string | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [code, setCode] = useState("");

  useEffect(() => {
    (async () => {
      const { data } = await supabase.auth.mfa.listFactors();
      const verified = data?.totp?.find((f) => f.status === "verified");
      if (verified) return setFactorId(verified.id);
      for (const f of data?.all ?? []) if (f.status !== "verified") await supabase.auth.mfa.unenroll({ factorId: f.id });
      const { data: en, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: "DeleteMe" });
      if (error) return toast.error(error.message);
      setFactorId(en.id);
      setQr(en.totp.qr_code);
      setSecret(en.totp.secret);
    })();
  }, []);

  const verify = async () => {
    if (!factorId) return;
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code: code.trim() });
    if (error) return toast.error("That code didn't match. Codes change every 30 seconds; try the current one.");
    await refresh();
    toast.success("Two-step sign-in is on");
    nav(next);
  };

  if (mfa === "aal2" && !qr) {
    return (
      <div><PageHeader title="Two-step sign-in" subtitle="On. You'll enter a code from your authenticator app each time you sign in." />
        <Button onClick={() => nav(next)}>Continue</Button></div>
    );
  }
  return (
    <div className="max-w-lg">
      <PageHeader title={qr ? "Turn on two-step sign-in" : "Enter your sign-in code"}
        subtitle={qr ? "DeleteMe holds your passwords, so it needs a second step at sign-in before it stores or shows any of them." : "Open your authenticator app and enter the 6-digit code for DeleteMe."} />
      {qr && (
        <div className="mb-4 space-y-2 rounded-lg border bg-card p-4">
          <p className="text-sm">1. Scan this with an authenticator app (Google Authenticator, 1Password, Authy, Microsoft Authenticator).</p>
          <img src={qr} alt="QR code for your authenticator app" className="h-44 w-44" />
          <p className="text-xs text-muted-foreground">Can't scan? Enter this key: <code className="break-all">{secret}</code></p>
          <p className="text-sm">2. Enter the 6-digit code it shows.</p>
        </div>
      )}
      <div className="flex gap-2">
        <Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} placeholder="123456" className="w-36" />
        <Button onClick={verify} disabled={code.length !== 6}>Verify</Button>
      </div>
    </div>
  );
}
