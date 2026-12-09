import { Link, useLocation } from "react-router-dom";
import { ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";
import { useAuth } from "@/lib/auth";
import { Button } from "@/components/ui/button";

/** Wraps anything that stores or shows passwords: needs two-step sign-in (aal2). */
export function RequireTwoStep({ children, what = "store or show passwords" }: { children: ReactNode; what?: string }) {
  const { mfa } = useAuth();
  const loc = useLocation();
  if (mfa === "aal2") return <>{children}</>;
  return (
    <div className="rounded-lg border border-amber-300 bg-amber-50 p-4">
      <div className="flex items-center gap-2 font-medium"><ShieldCheck className="h-4 w-4" /> Two-step sign-in needed</div>
      <p className="mt-1 text-sm text-muted-foreground">Before DeleteMe can {what}, turn on two-step sign-in{mfa === "enrolled_aal1" ? " or enter your code" : ""}. It's a 6-digit code from a free app on your phone; the guide walks you through it in about two minutes.</p>
      <Button size="sm" className="mt-3" asChild><Link to={`/two-step?next=${encodeURIComponent(loc.pathname + loc.search)}`}>{mfa === "enrolled_aal1" ? "Enter my code" : "Turn on two-step sign-in"}</Link></Button>
    </div>
  );
}
