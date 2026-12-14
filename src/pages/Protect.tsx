/**
 * "How we protect you" (Tim, 2026-12-13): BEraced asks for passwords, so it says plainly how it keeps
 * them. Every line here must stay true: change it when the code changes (see CLAUDE.md).
 */
import { Link } from "react-router-dom";
import { Eye, KeyRound, Lock, ShieldCheck, Trash2, Bot } from "lucide-react";

const POINTS = [
  { icon: Lock, t: "Your passwords are encrypted", d: "Each password is encrypted with a key unique to you (AES-256-GCM), and that key is itself encrypted with a master key kept outside the database. Nobody at BEraced reads them." },
  { icon: ShieldCheck, t: "Two-step sign-in guards them", d: "BEraced won't show, save or use a password until you've signed in with a code from your phone as well as your password." },
  { icon: Eye, t: "Every use is on record", d: "Each time a password is shown or used, it's written in your Activity log, so you can see exactly when and why." },
  { icon: Bot, t: "The robot is careful", d: "It types a password only into that account's own website, sends it at most once, and while checking it never presses anything that deletes, saves or changes. Deleting an account always waits for your OK. The AI assistant never sees your passwords." },
  { icon: KeyRound, t: "You stay in charge", d: "Nothing is closed or deleted until you confirm that site. Banks, brokers, government sites and your email accounts are never checked automatically." },
  { icon: Trash2, t: "Leave whenever you like", d: "We don't sell your data or use it for advertising. You can delete your BEraced account and everything in it from Settings at any time." },
];

export default function Protect({ standalone = false }: { standalone?: boolean }) {
  return (
    <div className={standalone ? "mx-auto max-w-3xl p-6" : "mx-auto max-w-3xl"}>
      <h1 className="text-2xl font-semibold">How we protect you</h1>
      <p className="mt-1 text-muted-foreground">BEraced needs your passwords to clean up your accounts. Here's how we keep them safe.</p>
      <ul className="mt-5 space-y-4">
        {POINTS.map((p) => (
          <li key={p.t} className="flex gap-3 rounded-lg border bg-card p-4">
            <p.icon className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" />
            <div><div className="font-medium">{p.t}</div><p className="text-sm text-muted-foreground">{p.d}</p></div>
          </li>
        ))}
      </ul>
      <p className="mt-5 text-sm text-muted-foreground">The details are in our <Link to="/privacy" className="underline">privacy policy</Link>.</p>
    </div>
  );
}
