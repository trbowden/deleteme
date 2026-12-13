// Sign up (with email verification and location), sign in, password reset.
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "@/lib/notes";
import type { EmailOtpType } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { COUNTRIES, TERMS_VERSION, US_STATES } from "@/lib/geo";

const callbackUrl = () => `${window.location.origin}/auth/callback`;

export function AuthShell({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 p-4">
      <div className="w-full max-w-md rounded-xl border bg-card p-6 shadow-sm">
        <Link to="/" className="text-sm font-semibold text-primary">BEraced</Link>
        <h1 className="mt-3 text-xl font-semibold">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
        <div className="mt-5">{children}</div>
      </div>
    </div>
  );
}

function passwordProblems(pw: string): string | null {
  if (pw.length < 12) return "Use at least 12 characters.";
  if (!/[a-z]/i.test(pw) || !/[0-9\W]/.test(pw)) return "Mix letters with numbers or symbols.";
  return null;
}

export function SignUp() {
  const [params] = useSearchParams();
  const nav = useNavigate();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [country, setCountry] = useState("US");
  const [region, setRegion] = useState("");
  const [terms, setTerms] = useState(false);
  const [busy, setBusy] = useState(false);
  const plan = params.get("plan");

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const problem = passwordProblems(password);
    if (problem) return toast.error(problem);
    if (country === "US" && !region) return toast.error("Choose your state. It decides which privacy rights you have.");
    if (!terms) return toast.error("Please accept the Terms and Privacy Policy.");
    setBusy(true);
    const { error } = await supabase.auth.signUp({
      email: email.trim(),
      password,
      options: {
        emailRedirectTo: `${callbackUrl()}${plan ? `?plan=${plan}` : ""}`,
        data: {
          full_name: name.trim(),
          country: country === "OTHER" ? null : country,
          region: country === "US" ? region : null,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          terms_version: TERMS_VERSION,
        },
      },
    });
    setBusy(false);
    if (error) return toast.error(error.message);
    sessionStorage.setItem("deleteme-signup-email", email.trim());
    nav("/check-email");
  };

  return (
    <AuthShell title="Create your BEraced account" subtitle="Free to start. You'll confirm your email address before anything else.">
      <form onSubmit={submit} className="space-y-4">
        <div><Label htmlFor="name">Full name</Label><Input id="name" value={name} onChange={(e) => setName(e.target.value)} required autoComplete="name" />
          <p className="mt-1 text-xs text-muted-foreground">Used to sign privacy request letters in your name.</p></div>
        <div><Label htmlFor="email">Email</Label><Input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" /></div>
        <div><Label htmlFor="pw">Password</Label><Input id="pw" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={12} autoComplete="new-password" />
          <p className="mt-1 text-xs text-muted-foreground">At least 12 characters. This protects every password you store, so don't reuse one.</p></div>
        <div className="grid grid-cols-2 gap-3">
          <div><Label>Country</Label>
            <Select value={country} onValueChange={(v) => { setCountry(v); setRegion(""); }}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{COUNTRIES.map(([c, n]) => <SelectItem key={c} value={c}>{n}</SelectItem>)}</SelectContent>
            </Select></div>
          {country === "US" && <div><Label>State</Label>
            <Select value={region} onValueChange={setRegion}>
              <SelectTrigger><SelectValue placeholder="Choose" /></SelectTrigger>
              <SelectContent>{US_STATES.map(([c, n]) => <SelectItem key={c} value={c}>{n}</SelectItem>)}</SelectContent>
            </Select></div>}
        </div>
        <p className="text-xs text-muted-foreground">Where you live decides which privacy laws let you demand deletion. We'll tell you what applies right after you confirm your email.</p>
        <label className="flex items-start gap-2 text-sm">
          <Checkbox checked={terms} onCheckedChange={(v) => setTerms(v === true)} className="mt-0.5" />
          <span>I agree to the <Link to="/terms" target="_blank" className="underline">Terms of Service</Link> and <Link to="/privacy" target="_blank" className="underline">Privacy Policy</Link>, including that BEraced stores my passwords encrypted and signs in to sites only when I approve it.</span>
        </label>
        <Button type="submit" className="w-full" disabled={busy}>{busy ? "Creating…" : "Create account"}</Button>
        <p className="text-center text-sm">Already have an account? <Link to="/signin" className="underline">Sign in</Link></p>
      </form>
    </AuthShell>
  );
}

export function CheckEmail() {
  const { session } = useAuth();
  const email = sessionStorage.getItem("deleteme-signup-email") ?? session?.user.email ?? "";
  const [sent, setSent] = useState(false);
  const resend = async () => {
    if (!email) return toast.error("Sign up again with your email address.");
    const { error } = await supabase.auth.resend({ type: "signup", email, options: { emailRedirectTo: callbackUrl() } });
    if (error) return toast.error(error.message);
    setSent(true);
  };
  return (
    <AuthShell title="Check your email" subtitle={<>We sent a confirmation link to <strong>{email || "your email address"}</strong>. Click it to finish creating your account.</>}>
      <p className="text-sm text-muted-foreground">Didn't get it? Check spam, or send it again. The link works for 24 hours.</p>
      <Button variant="outline" className="mt-4 w-full" onClick={resend} disabled={sent}>{sent ? "Sent again" : "Send the link again"}</Button>
      <p className="mt-4 text-center text-sm"><Link to="/signin" className="underline">Back to sign in</Link></p>
    </AuthShell>
  );
}

export function AuthCallback() {
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const code = params.get("code");
    const tokenHash = params.get("token_hash");
    const type = params.get("type") as EmailOtpType | null;
    const go = () => nav(params.get("plan") ? `/billing?plan=${params.get("plan")}` : "/dashboard", { replace: true });
    if (tokenHash && type) {
      // Links in our email templates carry a token hash. It is only used when this page runs,
      // so email scanners that open links in advance can't use it up, and any browser works.
      supabase.auth.verifyOtp({ token_hash: tokenHash, type }).then(({ error }) => {
        if (error) return setError(error.message);
        if (type === "recovery") return nav("/reset-password", { replace: true });
        go();
      });
    } else if (code) {
      // supabase-js already exchanges ?code while it starts up (detectSessionInUrl); a second exchange
      // fails, so only exchange here when start-up didn't produce a session.
      supabase.auth.getSession().then(({ data }) => {
        if (data.session) return go();
        supabase.auth.exchangeCodeForSession(code).then(({ error }) => (error ? setError(error.message) : go()));
      });
    } else {
      supabase.auth.getSession().then(({ data }) => (data.session ? go() : setError(params.get("error_description") ?? "This link has expired.")));
    }
  }, [nav, params]);
  return (
    <AuthShell title={error ? "That link didn't work" : "Confirming…"} subtitle={error ?? "One moment."}>
      {error && <Link to="/signin" className="underline">Sign in or request a new link</Link>}
    </AuthShell>
  );
}

export function SignIn() {
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const { data, error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    setBusy(false);
    if (error) return toast.error(error.message === "Email not confirmed" ? "Confirm your email first: check your inbox for the link." : error.message);
    const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aal?.nextLevel === "aal2" && aal.currentLevel !== "aal2") return nav(`/two-step?next=${encodeURIComponent(params.get("next") ?? "/dashboard")}`);
    nav(params.get("next") ?? (data.user ? "/dashboard" : "/"));
  };
  return (
    <AuthShell title="Sign in to BEraced">
      <form onSubmit={submit} className="space-y-4">
        <div><Label htmlFor="email">Email</Label><Input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" /></div>
        <div><Label htmlFor="pw">Password</Label><Input id="pw" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" /></div>
        <Button type="submit" className="w-full" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</Button>
        <div className="flex justify-between text-sm"><Link to="/forgot-password" className="underline">Forgot password?</Link><Link to="/signup" className="underline">Create an account</Link></div>
      </form>
    </AuthShell>
  );
}

export function ForgotPassword() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: `${window.location.origin}/reset-password` });
    if (error) return toast.error(error.message);
    setSent(true);
  };
  return (
    <AuthShell title="Reset your password" subtitle={sent ? "If that address has an account, a reset link is on its way." : "We'll email you a link to choose a new password."}>
      {!sent && <form onSubmit={submit} className="space-y-4">
        <div><Label htmlFor="email">Email</Label><Input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></div>
        <Button type="submit" className="w-full">Send reset link</Button>
      </form>}
    </AuthShell>
  );
}

export function ResetPassword() {
  const nav = useNavigate();
  const [pw, setPw] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const problem = passwordProblems(pw);
    if (problem) return toast.error(problem);
    const { error } = await supabase.auth.updateUser({ password: pw });
    if (error) return toast.error(error.message);
    toast.success("Password changed");
    nav("/dashboard");
  };
  return (
    <AuthShell title="Choose a new password">
      <form onSubmit={submit} className="space-y-4">
        <div><Label htmlFor="pw">New password</Label><Input id="pw" type="password" value={pw} onChange={(e) => setPw(e.target.value)} required minLength={12} autoComplete="new-password" /></div>
        <Button type="submit" className="w-full">Save password</Button>
      </form>
    </AuthShell>
  );
}
