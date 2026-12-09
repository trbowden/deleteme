// Shown once after the email is confirmed: the privacy-law notices for where the user lives.
import { useNavigate } from "react-router-dom";
import { AlertTriangle, Info } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { supabase, useRows, useSave } from "@/hooks/useDb";
import { Button } from "@/components/ui/button";
import { AuthShell } from "@/pages/Auth";
import { COUNTRIES, EU, US_STATES } from "@/lib/geo";

interface Notice { id: string; country: string; region: string | null; severity: string; title: string; body: string; sort: number }

export function noticesFor(all: Notice[], country: string | null, region: string | null): Notice[] {
  const c = (country ?? "").toUpperCase();
  const r = (region ?? "").toUpperCase();
  return all.filter((n) =>
    (n.country === "*" && !n.region) ||
    (n.country === "*" && n.region === "EU" && EU.has(c)) ||
    (n.country === c && (!n.region || n.region === r))).sort((a, b) => a.sort - b.sort);
}

export default function Welcome() {
  const { profile, refresh } = useAuth();
  const nav = useNavigate();
  const q = useRows<Notice[]>(["location_notices"], () => supabase.from("location_notices").select("*"));
  const list = noticesFor(q.data ?? [], profile?.country ?? null, profile?.region ?? null);
  const where = [US_STATES.find(([c]) => c === profile?.region)?.[1], COUNTRIES.find(([c]) => c === profile?.country)?.[1]].filter(Boolean).join(", ") || "your location";
  const done = useSave(async () => {
    await supabase.from("profiles").update({ location_notices_seen_at: new Date().toISOString() }).eq("id", profile!.id);
    await refresh();
  }, ["profile"]);
  const noLaw = profile?.country === "US" && !list.some((n) => n.region);
  return (
    <AuthShell title={`Welcome${profile?.full_name ? `, ${profile.full_name.split(" ")[0]}` : ""}`} subtitle={`Here's what applies in ${where}.`}>
      <div className="space-y-3">
        {list.map((n) => (
          <div key={n.id} className={n.severity === "warning" ? "rounded-md border border-amber-300 bg-amber-50 p-3" : "rounded-md border bg-muted/40 p-3"}>
            <div className="flex items-center gap-2 text-sm font-medium">
              {n.severity === "warning" ? <AlertTriangle className="h-4 w-4 text-amber-700" /> : <Info className="h-4 w-4 text-primary" />}{n.title}
            </div>
            <p className="mt-1 text-sm text-muted-foreground">{n.body}</p>
          </div>
        ))}
        {noLaw && (
          <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">
            <div className="font-medium">Your state has no general privacy law with a deletion right yet</div>
            <p className="mt-1 text-muted-foreground">Companies may refuse a deletion request. DeleteMe will still use each site's own delete option and send polite requests, but can't promise a legal deadline.</p>
          </div>
        )}
        <p className="text-xs text-muted-foreground">Plain-language summaries, not legal advice. You can change your location in Settings.</p>
        <Button className="w-full" onClick={() => done.mutate(undefined, { onSuccess: () => nav("/google-accounts?first=1") })}>Got it: connect my first Google account</Button>
      </div>
    </AuthShell>
  );
}
