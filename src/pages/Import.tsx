import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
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

interface Summary { rows: number; items: number; added: number; updated: number; over_limit: number; checked: number; found: number; remaining: number }

export default function Import() {
  const [params] = useSearchParams();
  const qc = useQueryClient();
  const gas = useRows<{ id: string; label: string; email: string | null }[]>(["google_accounts", "list"], () => supabase.from("google_accounts").select("id,label,email").order("created_at"));
  const [ga, setGa] = useState<string>(params.get("ga") ?? "");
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
      <PageHeader title="Import passwords" subtitle="Google has no way for apps to read Password Checkup directly, so you export your saved passwords and DeleteMe runs the same checks: leaked, reused and weak." />
      {gas.data && !gas.data.length && <p>First <Link to="/google-accounts" className="underline">add a Google account</Link>.</p>}
      {!!gas.data?.length && (
        <RequireTwoStep what="store your passwords">
          <ol className="space-y-4">
            <li className="rounded-lg border bg-card p-4">
              <div className="font-medium">1. Which Google account is this file from?</div>
              <Select value={gaId} onValueChange={setGa}>
                <SelectTrigger className="mt-2 w-72"><SelectValue /></SelectTrigger>
                <SelectContent>{gas.data.map((g) => <SelectItem key={g.id} value={g.id}>{g.label}{g.email ? ` (${g.email})` : ""}</SelectItem>)}</SelectContent>
              </Select>
            </li>
            <li className="rounded-lg border bg-card p-4">
              <div className="font-medium">2. Export the passwords from Google</div>
              <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm">
                <li>In Chrome signed in to that Google account, open <a className="underline" href="https://passwords.google.com/options" target="_blank" rel="noreferrer">Google Password Manager › Settings</a>.</li>
                <li>Choose <strong>Export passwords</strong>, then <strong>Download file</strong>, and confirm with your Google password.</li>
                <li>Chrome saves a file named like <code>Google Passwords.csv</code>.</li>
              </ol>
              <p className="mt-2 text-xs text-muted-foreground">Anyone who opens that file can read every password, so you'll delete it in step 4. <a className="underline" href="https://support.google.com/chrome/answer/13068232" target="_blank" rel="noreferrer">Google's help page</a></p>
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
              <p className="mt-1 text-sm">Delete <code>{fileName || "Google Passwords.csv"}</code> from your Downloads folder and empty the Trash. DeleteMe has its own encrypted copy now.</p>
            </li>
          </ol>
        </RequireTwoStep>
      )}
    </div>
  );
}
