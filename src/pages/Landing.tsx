import { useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { CheckCircle2, ListChecks, Lock, ShieldAlert, Trash2 } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { PricingTable } from "@/components/Pricing";

export default function Landing() {
  const { session, loading } = useAuth();
  const [interval, setInterval] = useState<"month" | "year">("month");
  if (!loading && session) return <Navigate to="/dashboard" replace />;
  return (
    <div className="min-h-screen bg-background">
      <header className="mx-auto flex max-w-6xl items-center justify-between p-4">
        <span className="text-lg font-semibold text-primary">BEraced</span>
        <div className="flex gap-2"><Button variant="ghost" asChild><Link to="/signin">Sign in</Link></Button><Button asChild><Link to="/signup">Start free</Link></Button></div>
      </header>
      <section className="mx-auto max-w-4xl px-4 py-16 text-center">
        <h1 className="text-4xl font-semibold tracking-tight md:text-5xl">Find the accounts you forgot. Close the ones you don't need. Lock down the ones you keep.</h1>
        <p className="mx-auto mt-4 max-w-2xl text-lg text-muted-foreground">BEraced works from your own logins and email, from Gmail, Outlook, Yahoo, iCloud and others. It finds every account, shows which passwords leaked or are reused, and helps you close or secure each one, doing it for you where a site allows. Privacy services remove you from data brokers; BEraced cleans up the accounts you made yourself.</p>
        <div className="mt-8 flex justify-center gap-3"><Button size="lg" asChild><Link to="/signup">Create a free account</Link></Button><Button size="lg" variant="outline" asChild><a href="#pricing">See plans</a></Button></div>
      </section>
      <section className="mx-auto grid max-w-6xl gap-4 px-4 md:grid-cols-4">
        {[
          { icon: ListChecks, t: "One list of every account", d: "From all your email accounts and password managers, with leaked, reused and weak passwords flagged." },
          { icon: ShieldAlert, t: "Watched on your schedule", d: "Daily, weekly or monthly checks, at the times you choose, with alerts when something changes." },
          { icon: Trash2, t: "Deleted for you, with your OK", d: "Automated where a site allows it, guided steps or a legal request letter where it doesn't." },
          { icon: Lock, t: "Your passwords stay sealed", d: "Encrypted with a key of your own, used only on the site they belong to, and every use is logged." },
        ].map((f) => (
          <div key={f.t} className="rounded-lg border bg-card p-4"><f.icon className="h-5 w-5 text-primary" /><div className="mt-2 font-medium">{f.t}</div><p className="mt-1 text-sm text-muted-foreground">{f.d}</p></div>
        ))}
      </section>
      <section id="pricing" className="mx-auto max-w-6xl px-4 py-16">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 className="text-2xl font-semibold">Plans</h2>
          <div className="inline-flex rounded-md border p-1 text-sm">
            <button className={`rounded px-3 py-1 ${interval === "month" ? "bg-primary text-primary-foreground" : ""}`} onClick={() => setInterval("month")}>Monthly</button>
            <button className={`rounded px-3 py-1 ${interval === "year" ? "bg-primary text-primary-foreground" : ""}`} onClick={() => setInterval("year")}>Yearly (2 months free)</button>
          </div>
        </div>
        <div className="mt-6"><PricingTable interval={interval} action={(p) => <Button size="sm" variant={p.id === "plus" ? "default" : "outline"} asChild><Link to={`/signup${p.id === "free" ? "" : `?plan=${p.id}`}`}>{p.id === "free" ? "Start free" : `Choose ${p.name}`}</Link></Button>} /></div>
      </section>
      <footer className="border-t py-6 text-center text-sm text-muted-foreground">
        <CheckCircle2 className="mr-1 inline h-4 w-4" /> A Market Platform Pro app · <Link to="/terms" className="underline">Terms</Link> · <Link to="/privacy" className="underline">Privacy</Link> · <Link to="/security" className="underline">How we protect you</Link>
      </footer>
    </div>
  );
}
