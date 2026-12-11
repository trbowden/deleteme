// Security score per Google account (0..100) and what lowers it. Pure TypeScript.

export interface ScoreInput {
  items: { compromised: boolean; reused_count: number; weak: boolean; breaches: string[]; status: string }[];
  checklist: Record<string, boolean | undefined>; // two_step, recovery_phone, recovery_email, third_party_reviewed, devices_reviewed
  lastImportAt: string | null;
  openBreaches: number; // HIBP breaches for this account's addresses
}

export interface ScoreResult {
  score: number;
  grade: "A" | "B" | "C" | "D" | "F";
  penalties: { reason: string; points: number; fix: string }[];
}

export function securityScore(i: ScoreInput, now = new Date()): ScoreResult {
  const live = i.items.filter((x) => !["done", "deactivated", "ignored", "site_gone"].includes(x.status));
  const n = Math.max(1, live.length);
  const penalties: ScoreResult["penalties"] = [];
  const add = (reason: string, points: number, fix: string) => points > 0 && penalties.push({ reason, points: Math.round(points), fix });
  const comp = live.filter((x) => x.compromised).length;
  const reused = live.filter((x) => x.reused_count > 0).length;
  const weak = live.filter((x) => x.weak).length;
  add(`${comp} leaked password${comp === 1 ? "" : "s"}`, comp ? 10 + 30 * (comp / n) : 0, "Change or delete the accounts with leaked passwords first.");
  add(`${reused} reused password${reused === 1 ? "" : "s"}`, reused ? 5 + 15 * (reused / n) : 0, "Give each account you keep its own password.");
  add(`${weak} weak password${weak === 1 ? "" : "s"}`, weak ? 3 + 12 * (weak / n) : 0, "Replace weak passwords with long random ones.");
  add(`${i.openBreaches} breach${i.openBreaches === 1 ? "" : "es"} include this email`, Math.min(15, i.openBreaches * 3), "Review each breach and change the passwords it exposed.");
  if (i.checklist.two_step !== true) add("Two-step verification not confirmed on this Google account", 12, "Turn on 2-Step Verification in your Google Account.");
  if (i.checklist.recovery_phone !== true || i.checklist.recovery_email !== true) add("Recovery phone or email not confirmed", 4, "Check your recovery phone and email in Google's Security Checkup.");
  const days = i.lastImportAt ? (now.getTime() - new Date(i.lastImportAt).getTime()) / 86400000 : Infinity;
  if (days > 90) add(i.lastImportAt ? "Password list is more than 90 days old" : "No password list imported yet", i.lastImportAt ? 8 : 20, "Export a fresh password file from Google and import it.");
  const score = Math.max(0, Math.min(100, Math.round(100 - penalties.reduce((s, p) => s + p.points, 0))));
  const grade = score >= 90 ? "A" : score >= 75 ? "B" : score >= 60 ? "C" : score >= 40 ? "D" : "F";
  penalties.sort((a, b) => b.points - a.points);
  return { score, grade, penalties };
}
