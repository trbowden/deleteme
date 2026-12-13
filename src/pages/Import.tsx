import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { toast } from "@/lib/notes";
import { FileUp, ShieldCheck, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/AppLayout";
import { RequireTwoStep } from "@/components/RequireTwoStep";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase, useRows } from "@/hooks/useDb";
import { fn } from "@/integrations/supabase/client";
import { parsePasswordExport, type CsvLogin } from "@shared/csv.ts";
import { registrableDomain } from "@shared/sites.ts";
import { useQueryClient } from "@tanstack/react-query";

/** Where people keep passwords, and how each one exports them to a .csv file. */
const MANAGERS: Record<string, { label: string; file: string; steps: React.ReactNode[]; help?: string }> = {
  google: { label: "Google Password Manager (Chrome, Android)", file: "Google Passwords.csv", help: "https://support.google.com/chrome/answer/13068232", steps: [
    <>Open <a className="underline" href="https://passwords.google.com/options" target="_blank" rel="noreferrer">Google Password Manager › Settings</a>, signed in to the right Google account.</>,
    <>Choose <strong>Export passwords</strong>, then <strong>Download file</strong>, and confirm with your Google password.</>] },
  apple: { label: "Apple Passwords (iPhone, Mac, iCloud Keychain)", file: "Passwords.csv", help: "https://support.apple.com/guide/passwords/mchl35b12625/mac", steps: [
    <>On a Mac, open the <strong>Passwords</strong> app (or Safari › Settings › Passwords on older macOS).</>,
    <>Choose <strong>File › Export All Passwords to File</strong>, confirm, and save the file.</>,
    <>iPhone only? Passwords can only be exported from a Mac or from iCloud for Windows.</>] },
  onepassword: { label: "1Password", file: "1Password export.csv", help: "https://support.1password.com/export/", steps: [
    <>In the 1Password desktop app, choose <strong>File › Export</strong> and pick the account.</>,
    <>Choose the <strong>CSV</strong> format, enter your 1Password password, and save.</>] },
  bitwarden: { label: "Bitwarden", file: "bitwarden_export.csv", help: "https://bitwarden.com/help/export-your-data/", steps: [
    <>In the Bitwarden web vault, open <strong>Tools › Export vault</strong>.</>,
    <>Choose the <strong>.csv</strong> file format, confirm with your master password, and save.</>] },
  lastpass: { label: "LastPass", file: "lastpass_export.csv", help: "https://support.lastpass.com/s/document-item?bundleId=lastpass&topicId=LastPass/export-vault-data.html", steps: [
    <>In the LastPass browser extension, open <strong>Account › Fix a problem yourself › Export vault items › Export data for use anywhere</strong>.</>,
    <>Enter your master password; LastPass downloads a .csv file.</>] },
  firefox: { label: "Firefox", file: "logins.csv", help: "https://support.mozilla.org/kb/export-login-data-firefox", steps: [
    <>Open <strong>about:logins</strong> in Firefox.</>,
    <>Open the <strong>…</strong> menu, choose <strong>Export Passwords</strong>, and save the file.</>] },
  edge: { label: "Microsoft Edge", file: "Microsoft Edge Passwords.csv", steps: [
    <>Open <strong>edge://wallet/passwords</strong> in Edge.</>,
    <>Open the <strong>…</strong> menu next to Saved passwords, choose <strong>Export passwords</strong>, and confirm.</>] },
  other: { label: "Another password manager", file: "passwords.csv", steps: [
    <>Look for <strong>Export</strong> in your password manager's settings and choose <strong>CSV</strong>.</>,
    <>BEraced reads any file with columns for the website address and the password (and usually the username).</>] },
};

interface Summary { rows: number; items: number; added: number; updated: number; over_limit: number; checked: number; found: number; remaining: number }

export default function Import() {
  const [params] = useSearchParams();
  const qc = useQueryClient();
  const gas = useRows<{ id: string; label: string; email: string | null }[]>(["google_accounts", "list"], () => supabase.from("google_accounts").select("id,label,email").order("created_at"));
  const [ga, setGa] = useState<string>(params.get("ga") ?? "");
  const [mgr, setMgr] = useState<string>(params.get("from") ?? "google");
  const m = MANAGERS[mgr] ?? MANAGERS.other;
  const [logins, setLogins] = useState<CsvLogin[] | null>(null);
  const [fileName, setFileName] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Summary | null>(null);
  const gaId = ga || gas.data?.[0]?.id || "";

  const read = async (f: File) => {
    if (f.size > 5_000_000) return toast.error("That file is larger than 5 MB. Is it a password export?");
    const r = parsePasswordExport(await f.text());
    if (r.error) return toast.error(r.error);
    setLogins(r.logins);
    setFileName(f.name);
    setResult(null);
  };

  const upload = async () => {
    if (!logins || !gaId) return;
    setBusy(true);
    try {
      const s = await fn<Summary>("vault", { action: "import", google_account_id: gaId, logins });
      setResult(s);
      setLogins(null);
      qc.invalidateQueries();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const sites = logins ? new Set(logins.map((l) => registrableDomain(l.url))).size : 0;

  return (
    <div className="max-w-3xl">
      <PageHeader title="Import passwords" subtitle="Password managers don't let other apps read your passwords, so you export them to a file and BEraced checks every one: leaked, reused and weak." />
      {gas.data && !gas.data.length && <p>First <Link to="/email-accounts" className="underline">add an email account</Link>.</p>}
      {!!gas.data?.length && (
        <RequireTwoStep what="store your passwords">
          <ol className="space-y-4">
            <li className="rounded-lg border bg-card p-4">
              <div className="font-medium">1. Which email account are these passwords for?</div>
              <p className="text-xs text-muted-foreground">If the file mixes several, pick the one you use most. It only sets where the accounts are listed.</p>
              <Select value={gaId} onValueChange={setGa}>
                <SelectTrigger className="mt-2 w-72"><SelectValue /></SelectTrigger>
                <SelectContent>{gas.data.map((g) => <SelectItem key={g.id} value={g.id}>{g.label}{g.email ? ` (${g.email})` : ""}</SelectItem>)}</SelectContent>
              </Select>
            </li>
            <li className="rounded-lg border bg-card p-4">
              <div className="font-medium">2. Export your passwords</div>
              <Select value={mgr} onValueChange={setMgr}>
                <SelectTrigger className="mt-2 w-80"><SelectValue /></SelectTrigger>
                <SelectContent>{Object.entries(MANAGERS).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}</SelectContent>
              </Select>
              <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm">
                {m.steps.map((t, i) => <li key={i}>{t}</li>)}
                <li>You get a file named like <code>{m.file}</code>.</li>
              </ol>
              <p className="mt-2 text-xs text-muted-foreground">Anyone who opens that file can read every password, so you'll delete it in step 4.{m.help && <> <a className="underline" href={m.help} target="_blank" rel="noreferrer">Official help page</a></>} Using more than one password manager? Import each file in turn.</p>
            </li>
            <li className="rounded-lg border bg-card p-4">
              <div className="font-medium">3. Drop the file here</div>
              <label className="mt-2 flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed p-8 text-sm text-muted-foreground hover:bg-muted/40"
                onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) read(f); }}>
                <FileUp className="mb-2 h-6 w-6" />
                {fileName ? `Read ${fileName}` : "Drop the .csv file, or click to choose it"}
                <input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => e.target.files?.[0] && read(e.target.files[0])} />
              </label>
              {logins && (
                <div className="mt-3 rounded-md bg-muted/50 p-3 text-sm">
                  <p><strong>{logins.length}</strong> saved logins on <strong>{sites}</strong> sites. The file was read in your browser; nothing has been sent yet.</p>
                  <p className="mt-1 text-muted-foreground"><ShieldCheck className="mr-1 inline h-4 w-4" />When you continue, the passwords are sent over an encrypted connection, encrypted with your own key, and checked against known leaks without ever sending a password to the leak service.</p>
                  <Button className="mt-3" onClick={upload} disabled={busy}>{busy ? "Importing and checking… (up to a minute)" : `Import ${logins.length} logins`}</Button>
                </div>
              )}
              {result && (
                <div className="mt-3 rounded-md border border-emerald-300 bg-emerald-50 p-3 text-sm">
                  <p className="font-medium">Imported: {result.added} new, {result.updated} updated.</p>
                  <p>{result.checked} passwords checked so far: <strong>{result.found}</strong> found in data leaks.{result.remaining ? ` ${result.remaining} more are being checked in the background.` : ""}</p>
                  {result.over_limit > 0 && <p className="mt-1">{result.over_limit} logins weren't added because of your plan's limit. <Link to="/billing" className="underline">Upgrade</Link></p>}
                  <Button size="sm" className="mt-2" asChild><Link to="/accounts?issue=compromised">See leaked passwords first</Link></Button>
                </div>
              )}
            </li>
            <li className="rounded-lg border bg-card p-4">
              <div className="font-medium"><Trash2 className="mr-1 inline h-4 w-4" />4. Delete the exported file</div>
              <p className="mt-1 text-sm">Delete <code>{fileName || m.file}</code> from your Downloads folder and empty the Trash. BEraced has its own encrypted copy now.</p>
            </li>
          </ol>
        </RequireTwoStep>
      )}
    </div>
  );
}
