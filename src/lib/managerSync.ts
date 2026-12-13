/**
 * What the user's password manager needs after BEraced's work (Tim, 2026-12-12). BEraced can't write
 * to Google Password Manager or any other, so it lists the changes until the user marks them done:
 *   - passwords the robot changed: downloaded as a CSV file to import (it updates those entries);
 *   - accounts closed, or on sites that no longer exist: entries to delete by hand.
 */
export interface SyncAccount { id: string; site_name: string; domain: string; username: string; status: string; done_at: string | null; manager_synced_at: string | null; password_changed_at?: string | null }
export interface PasswordChange { account_id: string; finished_at: string }

const CLOSED = ["done", "deactivated", "site_gone"];

export function pendingUpdates(accounts: SyncAccount[], changes: PasswordChange[]) {
  const latest = new Map<string, string>();
  for (const c of changes) if (!latest.has(c.account_id) || latest.get(c.account_id)! < c.finished_at) latest.set(c.account_id, c.finished_at);
  const after = (at: string | null, synced: string | null) => Boolean(at) && (!synced || at! > synced);
  const remove = accounts.filter((a) => CLOSED.includes(a.status) && (a.status === "site_gone" ? !a.manager_synced_at : after(a.done_at ?? "1970-01-01", a.manager_synced_at)));
  const removeIds = new Set(remove.map((a) => a.id));
  // the robot's password changes, and ones the user made on the site and saved in BEraced ("Fix 5 today")
  const lastChange = (a: SyncAccount) => [latest.get(a.id), a.password_changed_at].filter(Boolean).sort().pop() ?? null;
  const changed = accounts.filter((a) => !removeIds.has(a.id) && after(lastChange(a), a.manager_synced_at));
  return { changed, remove };
}

const cell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** Google Password Manager's import format (Chrome, Edge, Bitwarden and 1Password read it too). */
export function managerCsv(logins: { name: string; url: string; username: string; password: string }[]): string {
  return ["name,url,username,password,note", ...logins.map((l) => [l.name, l.url, l.username, l.password, "Updated by BEraced"].map(cell).join(","))].join("\n") + "\n";
}
