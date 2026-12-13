import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";

export interface Profile {
  id: string;
  email: string;
  full_name: string | null;
  country: string | null;
  region: string | null;
  location_notices_seen_at: string | null;
  timezone: string;
  is_admin: boolean;
  notify_push: boolean;
  notify_email: boolean;
  weekly_email?: boolean;
  notify_sms: boolean;
  phone: string | null;
  sms_opt_in_at: string | null;
  hibp_enabled: boolean;
  schedules_paused: boolean;
}

/** ok = signed in at the level needed; enroll/verify = two-step sign-in pending. */
export type MfaState = "unknown" | "none" | "enrolled_aal1" | "aal2";

interface AuthValue {
  session: Session | null;
  profile: Profile | null;
  loading: boolean;
  mfa: MfaState;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthValue | null>(null);

async function mfaState(): Promise<MfaState> {
  const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (error || !data) return "unknown";
  if (data.currentLevel === "aal2") return "aal2";
  if (data.nextLevel === "aal2") return "enrolled_aal1";
  return "none";
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [mfa, setMfa] = useState<MfaState>("unknown");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (s: Session | null) => {
    setSession(s);
    if (!s) {
      setProfile(null);
      setMfa("unknown");
      setLoading(false);
      return;
    }
    const { data } = await supabase.from("profiles").select("*").eq("id", s.user.id).maybeSingle();
    setProfile((data as Profile) ?? null);
    setMfa(await mfaState());
    setLoading(false);
  }, []);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => load(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => {
      setTimeout(() => load(s), 0); // never call supabase inside the auth callback
    });
    return () => sub.subscription.unsubscribe();
  }, [load]);

  const refresh = useCallback(async () => {
    const { data } = await supabase.auth.refreshSession();
    await load(data.session);
  }, [load]);

  const signOut = useCallback(async () => {
    await supabase.auth.signOut();
  }, []);

  return <AuthContext.Provider value={{ session, profile, loading, mfa, refresh, signOut }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const v = useContext(AuthContext);
  if (!v) throw new Error("useAuth outside AuthProvider");
  return v;
}
