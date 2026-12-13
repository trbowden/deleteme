import { NavLink, Outlet } from "react-router-dom";
import { useState, type ReactNode } from "react";
import { KeyRound, Wrench, UserSearch, ChevronDown, ChevronRight,
  Activity as ActivityIcon, CalendarClock, CreditCard, FileText, LayoutDashboard, List, LogOut, Menu, Settings as SettingsIcon,
  ShieldCheck, SlidersHorizontal, Upload, UserCircle, Users,
} from "lucide-react";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { supabase, useRows } from "@/hooks/useDb";
import { NotificationsBell } from "@/components/Notifications";

// The few pages everyone needs come first; the rest are under "More" (Tim, 2026-12-13: keep it simple).
const NAV = [
  { to: "/dashboard", label: "Today", icon: LayoutDashboard },
  { to: "/fix", label: "Fix 5 today", icon: Wrench },
  { to: "/accounts", label: "All accounts", icon: List },
  { to: "/email-accounts", label: "Email accounts", icon: Users },
  { to: "/import", label: "Import passwords", icon: Upload },
  { to: "/password-manager", label: "Update password manager", icon: KeyRound },
  { to: "/people-search", label: "People-search sites", icon: UserSearch },
];
const MORE = [
  { to: "/requests", label: "Privacy requests", icon: FileText },
  { to: "/schedules", label: "Schedules", icon: CalendarClock },
  { to: "/activity", label: "Activity log", icon: ActivityIcon },
  { to: "/features", label: "Features", icon: SlidersHorizontal },
  { to: "/how-we-protect-you", label: "How we protect you", icon: ShieldCheck },
  { to: "/billing", label: "Plan & billing", icon: CreditCard },
  { to: "/settings", label: "Settings", icon: SettingsIcon },
];

export function AppLayout() {
  const { profile, signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const needs = useRows<{ id: string }[]>(["needs-count"], () => supabase.from("accounts").select("id").eq("status", "needs_you").limit(99));
  const badge = (to: string) => (to === "/accounts" ? needs.data?.length ?? 0 : 0);
  const [more, setMore] = useState(false);
  const extra = profile?.is_admin ? [...MORE, { to: "/admin", label: "Admin", icon: ShieldCheck }] : MORE;
  const link = (n: (typeof NAV)[number]) => (
        <NavLink key={n.to} to={n.to} onClick={() => setOpen(false)}
          className={({ isActive }) => cn("flex items-center gap-3 rounded-md px-3 py-2 text-sm text-sidebar-foreground hover:bg-sidebar-accent",
            isActive && "bg-sidebar-accent font-medium text-sidebar-primary")}>
          <n.icon className="h-4 w-4 shrink-0" />
          {n.label}
          {badge(n.to) > 0 && <span className="ml-auto rounded-full bg-warning px-1.5 text-xs text-warning-foreground" title="Accounts that need you">{badge(n.to)}</span>}
        </NavLink>
  );
  const nav = (
    <nav className="flex flex-col gap-1 p-3">
      {NAV.map(link)}
      <button onClick={() => setMore((v) => !v)} aria-expanded={more} className="flex items-center gap-3 rounded-md px-3 py-2 text-sm text-sidebar-foreground opacity-80 hover:bg-sidebar-accent">
        {more ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />} More
      </button>
      {more && extra.map(link)}
    </nav>
  );
  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col overflow-y-auto bg-sidebar md:flex">
        <div className="flex items-center justify-between py-4 pl-6 pr-3">
          <span className="text-lg font-semibold text-sidebar-primary">BEraced</span>
          <NotificationsBell dark />
        </div>
        {nav}
        <div className="mt-auto border-t border-sidebar-border p-3 text-sm text-sidebar-foreground">
          <div className="flex items-center gap-2 px-3 py-2"><UserCircle className="h-4 w-4" /><span className="truncate">{profile?.full_name || profile?.email}</span></div>
          <button onClick={signOut} className="mt-1 flex items-center gap-2 px-3 py-1 text-xs opacity-80 hover:opacity-100"><LogOut className="h-3 w-3" /> Sign out</button>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between border-b bg-sidebar px-4 py-3 md:hidden">
          <span className="font-semibold text-sidebar-primary">BEraced</span>
          <div className="flex items-center gap-1">
            <NotificationsBell dark />
            <Button variant="ghost" size="icon" className="text-sidebar-foreground" onClick={() => setOpen(!open)} aria-label="Menu"><Menu /></Button>
          </div>
        </header>
        {open && <div className="bg-sidebar md:hidden">{nav}<button onClick={signOut} className="px-6 pb-4 text-sm text-sidebar-foreground">Sign out</button></div>}
        <main data-notes-page className="mx-auto w-full max-w-6xl flex-1 p-4 md:p-8"><Outlet /></main>
      </div>
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-1 max-w-3xl text-sm text-muted-foreground">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

