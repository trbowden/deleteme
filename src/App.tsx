import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import type { ReactNode } from "react";
import { NotesRoot } from "@/lib/notes";
import { AuthProvider, useAuth } from "@/lib/auth";
import { AppLayout } from "@/components/AppLayout";
import Landing from "@/pages/Landing";
import { SignIn, SignUp, CheckEmail, AuthCallback, ForgotPassword, ResetPassword } from "@/pages/Auth";
import TwoStep from "@/pages/TwoStep";
import Welcome from "@/pages/Welcome";
import Dashboard from "@/pages/Dashboard";
import ManagerUpdate from "@/pages/ManagerUpdate";
import Fix from "@/pages/Fix";
import PeopleSearch from "@/pages/PeopleSearch";
import Protect from "@/pages/Protect";
import EmailAccounts from "@/pages/EmailAccounts";
import Import from "@/pages/Import";
import Inventory from "@/pages/Inventory";
import AccountDetail from "@/pages/AccountDetail";
import Schedules from "@/pages/Schedules";
import Requests from "@/pages/Requests";
import Activity from "@/pages/Activity";
import Billing from "@/pages/Billing";
import Features from "@/pages/Features";
import Settings from "@/pages/Settings";
import Admin from "@/pages/Admin";
import { Legal } from "@/pages/Legal";
import OAuthGoogle from "@/pages/OAuthGoogle";
import { supabaseConfigured } from "@/integrations/supabase/client";

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: 1 } } });

function Gate({ children }: { children: ReactNode }) {
  const { session, profile, loading } = useAuth();
  const loc = useLocation();
  if (loading) return <div className="p-10 text-muted-foreground">Loading…</div>;
  if (!session) return <Navigate to={`/signin?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  if (!session.user.email_confirmed_at) return <Navigate to="/check-email" replace />;
  if (profile && !profile.location_notices_seen_at && loc.pathname !== "/welcome") return <Navigate to="/welcome" replace />;
  return <>{children}</>;
}

function NotConfigured() {
  return (
    <div className="mx-auto max-w-lg p-10">
      <h1 className="text-xl font-semibold">BEraced isn't connected to its database yet</h1>
      <p className="mt-2 text-muted-foreground">Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY and rebuild.</p>
    </div>
  );
}

export default function App() {
  if (!supabaseConfigured) return <NotConfigured />;
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <BrowserRouter>
          <NotesRoot />
          <div data-notes-page className="mx-auto max-w-3xl px-4 empty:hidden" />
          <Routes>
            <Route path="/" element={<Landing />} />
            <Route path="/signin" element={<SignIn />} />
            <Route path="/signup" element={<SignUp />} />
            <Route path="/check-email" element={<CheckEmail />} />
            <Route path="/auth/callback" element={<AuthCallback />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/reset-password" element={<ResetPassword />} />
            <Route path="/oauth/google" element={<OAuthGoogle />} />
            <Route path="/oauth/microsoft" element={<OAuthGoogle provider="microsoft" />} />
            <Route path="/terms" element={<Legal page="terms" />} />
            <Route path="/privacy" element={<Legal page="privacy" />} />
            <Route path="/security" element={<Protect standalone />} />
            <Route path="/welcome" element={<Gate><Welcome /></Gate>} />
            <Route element={<Gate><AppLayout /></Gate>}>
              <Route path="/dashboard" element={<Dashboard />} />
              <Route path="/password-manager" element={<ManagerUpdate />} />
              <Route path="/fix" element={<Fix />} />
              <Route path="/people-search" element={<PeopleSearch />} />
              <Route path="/how-we-protect-you" element={<Protect />} />
              <Route path="/email-accounts" element={<EmailAccounts />} />
              <Route path="/google-accounts" element={<KeepQuery to="/email-accounts" />} />
              <Route path="/import" element={<Import />} />
              <Route path="/accounts" element={<Inventory />} />
              <Route path="/accounts/:id" element={<AccountDetail />} />
              <Route path="/schedules" element={<Schedules />} />
              <Route path="/requests" element={<Requests />} />
              <Route path="/activity" element={<Activity />} />
              <Route path="/billing" element={<Billing />} />
              <Route path="/features" element={<Features />} />
              <Route path="/settings" element={<Settings />} />
              <Route path="/two-step" element={<TwoStep />} />
              <Route path="/admin" element={<Admin />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}

/** Old links (and Google's return page) used /google-accounts: keep their ?query on the new page. */
function KeepQuery({ to }: { to: string }) {
  const { search } = useLocation();
  return <Navigate to={`${to}${search}`} replace />;
}
