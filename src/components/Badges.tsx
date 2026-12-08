import { AlertTriangle, KeyRound, Repeat, ShieldAlert } from "lucide-react";
import { STATUS } from "@/lib/labels";
import { cn } from "@/lib/utils";

export function StatusPill({ status }: { status: string }) {
  const s = STATUS[status] ?? { label: status, tone: "bg-slate-100" };
  return <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium", s.tone)}>{s.label}</span>;
}

export interface IssueFields {
  compromised: boolean;
  compromised_count?: number;
  reused_count: number;
  weak: boolean;
  breaches: string[];
  has_password?: boolean;
}

/** Issue badges: each says its problem in words and has an icon, never color alone. */
export function IssueBadges({ a, wrap = true }: { a: IssueFields; wrap?: boolean }) {
  const items: { icon: typeof ShieldAlert; text: string; tone: string; title: string }[] = [];
  if (a.compromised) items.push({ icon: ShieldAlert, text: "Leaked", tone: "bg-red-100 text-red-900", title: `This password appears ${a.compromised_count?.toLocaleString() ?? "many"} times in known data leaks. Change it or delete the account.` });
  if (a.reused_count > 0) items.push({ icon: Repeat, text: `Reused ×${a.reused_count + 1}`, tone: "bg-amber-100 text-amber-900", title: `The same password is used on ${a.reused_count} other account(s). One leak opens them all.` });
  if (a.weak) items.push({ icon: KeyRound, text: "Weak", tone: "bg-amber-50 text-amber-900", title: "Short or easy to guess." });
  if (a.breaches?.length) items.push({ icon: AlertTriangle, text: `${a.breaches.length} breach${a.breaches.length > 1 ? "es" : ""}`, tone: "bg-orange-100 text-orange-900", title: `In breach: ${a.breaches.join(", ")}` });
  if (!items.length) return <span className="text-xs text-muted-foreground">{a.has_password === false ? "No password saved" : "No issues found"}</span>;
  return (
    <span className={cn("flex gap-1", wrap && "flex-wrap")}>
      {items.map((i) => (
        <span key={i.text} title={i.title} className={cn("inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium", i.tone)}>
          <i.icon className="h-3 w-3" aria-hidden /> {i.text}
        </span>
      ))}
    </span>
  );
}

export function Grade({ score }: { score: number | null }) {
  if (score == null) return <span className="text-muted-foreground">Not scored yet</span>;
  const grade = score >= 90 ? "A" : score >= 75 ? "B" : score >= 60 ? "C" : score >= 40 ? "D" : "F";
  const tone = score >= 75 ? "text-emerald-700" : score >= 60 ? "text-amber-700" : "text-red-700";
  return <span className={cn("font-semibold tabular-nums", tone)}>{score} <span className="text-sm">({grade})</span></span>;
}
