import { useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "@/lib/notes";
import { CheckCircle2, Download, ExternalLink, KeyRound, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/AppLayout";
import { RequireTwoStep } from "@/components/RequireTwoStep";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase, useRows, useSave } from "@/hooks/useDb";
import { fn } from "@/integrations/supabase/client";
import { managerCsv, pendingUpdates, type PasswordChange, type SyncAccount } from "@/lib/managerSync";

/** Where each password manager imports a file and keeps its entries. */
const MANAGERS: Record<string, { label: string; open: string; importSteps: string; removeSteps: string }> = {
  google: { label: "Google Password Manager", open: "https://passwords.google.com/",
    importSteps: "Open Google Password Manager, choose Settings, then Import passwords, and pick the file. Google replaces the old password for each of these sites.",
    removeSteps: "Open Google Password Manager, search for the site, open it, and choose Delete." },
  apple: { label: "Apple Passwords", open: "https://support.apple.com/guide/passwords/import-passwords-mchl3b6e3ead/mac",
    importSteps: "In the Passwords app on a Mac, choose File, then Import Passwords, and pick the file.", removeSteps: "In the Passwords app, find the site, then choose Delete." },
  onepassword: { label: "1Password", open: "https://my.1password.com/",
    importSteps: "In 1Password on the web, open your account menu, choose Import, then Chrome, and pick the file.", removeSteps: "Find the item in 1Password and move it to Recently Deleted." },
  bitwarden: { label: "Bitwarden", open: "https://vault.bitwarden.com/",
    importSteps: "In the Bitwarden web vault, choose Tools, then Import data, format Chrome (csv), and pick the file.", removeSteps: "Find the item in your Bitwarden vault and choose Delete." },
  other: { label: "Another password manager", open: "",
    importSteps: "Use your password manager's import option and choose the Chrome or CSV format.", removeSteps: "Find the site in your password manager and delete its entry." },
};

export default function ManagerUpdate() {
  const [mgr, setMgr] = useState("google");
  const accounts = useRows<SyncAccount[]>(["accounts", "manager-sync"], () => supabase.from("accounts").select("id,site_name,domain,username,status,done_at,manager_synced_at,password_changed_at").limit(5000));
  const changes = useRows<PasswordChange[]>(["run_items", "password-changes"], () =>
    supabase.from("run_items").select("account_id,finished_at").eq("action", "change_password").eq("status", "done").not("finished_at", "is", null).limit(5000));
  const { changed, remove } = pendingUpdates(accounts.data ?? [], changes.data ?? []);
  const m = MANAGERS[mgr];

  const mark = useSave(async (ids: string[]) => {
    for (let i = 0; i < ids.length; i += 200) {
      const { error } = await supabase.from("accounts").update({ manager_synced_at: new Date().toISOString() }).in("id", ids.slice(i, i + 200));
      if (error) throw error;
    }
  }, ["accounts"]);
  const download = useSave(async () => {
    const { logins } = await fn<{ logins: { name: string; url: string; username: string; password: string }[] }>("vault", { action: "manager_export", account_ids: changed.map((a) => a.id) });
    const url = URL.createObjectURL(new Blob([managerCsv(logins)], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "beraced-updated-passwords.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast.success(`Downloaded ${logins.length} new password${logins.length === 1 ? "" : "s"}. Import the file, then delete it.`);
  }, ["events"]);

  return (
    <div>
      <PageHeader title="Update your password manager" subtitle="BEraced can't change your password manager itself: no password manager lets other apps do that. Here is everything to bring it up to date, in two short steps." />
      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        <span>Your password manager:</span>
        <Select value={mgr} onValueChange={setMgr}>
          <SelectTrigger className="w-64"><SelectValue /></SelectTrigger>
          <SelectContent>{Object.entries(MANAGERS).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}</SelectContent>
        </Select>
        {m.open && <Button size="sm" variant="outline" asChild><a href={m.open} target="_blank" rel="noreferrer"><ExternalLink className="mr-1 h-4 w-4" />Open {m.label}</a></Button>}
      </div>

      <section className="mb-6 rounded-lg border bg-card p-4">
        <h2 className="flex items-center gap-2 font-medium"><KeyRound className="h-4 w-4" />1. New passwords BEraced set ({changed.length})</h2>
        {changed.length ? (
          <>
            <p className="mt-1 text-sm text-muted-foreground">Download them as one file and import it. {m.importSteps} The file holds passwords, so delete it once it's imported.</p>
            <ul className="mt-2 flex flex-wrap gap-1.5 text-sm">{changed.map((a) => <li key={a.id} className="rounded-full bg-muted px-2 py-0.5">{a.site_name}</li>)}</ul>
            <div className="mt-3 flex flex-wrap gap-2">
              <RequireTwoStep what="download your new passwords">
                <Button onClick={() => download.mutate(undefined)} disabled={download.isPending}><Download className="mr-1 h-4 w-4" />Download the file</Button>
              </RequireTwoStep>
              <Button variant="outline" onClick={() => mark.mutate(changed.map((a) => a.id), { onSuccess: () => toast.success("Marked as imported") })}>I've imported it</Button>
            </div>
          </>
        ) : <p className="mt-1 flex items-center gap-1 text-sm text-muted-foreground"><CheckCircle2 className="h-4 w-4 text-emerald-600" />Nothing to import: your password manager has every password BEraced set.</p>}
      </section>

      <section className="rounded-lg border bg-card p-4">
        <h2 className="flex items-center gap-2 font-medium"><Trash2 className="h-4 w-4" />2. Entries to delete ({remove.length})</h2>
        {remove.length ? (
          <>
            <p className="mt-1 text-sm text-muted-foreground">These accounts are closed, or their sites no longer exist, so their saved logins are no longer needed. {m.removeSteps} Tick each one off here as you go.</p>
            <ul className="mt-2 divide-y rounded-md border text-sm">
              {remove.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-2 px-3 py-2">
                  <span><Link to={`/accounts/${a.id}`} className="font-medium hover:underline">{a.site_name}</Link> <span className="text-muted-foreground">{a.domain} · {a.username} · {a.status === "site_gone" ? "site no longer exists" : "account closed"}</span></span>
                  <Button size="sm" variant="outline" onClick={() => mark.mutate([a.id])}>Deleted</Button>
                </li>
              ))}
            </ul>
            <Button className="mt-3" variant="ghost" size="sm" onClick={() => mark.mutate(remove.map((a) => a.id), { onSuccess: () => toast.success("All marked as deleted") })}>I've deleted them all</Button>
          </>
        ) : <p className="mt-1 flex items-center gap-1 text-sm text-muted-foreground"><CheckCircle2 className="h-4 w-4 text-emerald-600" />Nothing to delete.</p>}
      </section>
    </div>
  );
}
