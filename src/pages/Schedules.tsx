import { useState } from "react";
import { toast } from "@/lib/notes";
import { format } from "date-fns";
import { Pause, Play, Plus, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/AppLayout";
import { Confirm } from "@/components/Confirm";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { supabase, useRows, useSave } from "@/hooks/useDb";
import { fn } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { useEntitlements } from "@/lib/entitlements";
import { JOBS } from "@/lib/labels";
import { describe, nextRun, nextRuns, validate, type Frequency, type ScheduleTiming } from "@shared/schedule.ts";

interface Schedule extends ScheduleTiming {
  id: string; name: string; job_type: string; enabled: boolean; next_run_at: string | null; last_run_at: string | null;
  max_sites: number; pause_seconds: number; missed_run: string; scope: { google_account_ids?: string[]; filter?: string };
}

const FREQ: [Frequency, string][] = [
  ["daily", "Every day"], ["weekly", "Weekly on chosen days"], ["every_n_weeks", "Every few weeks"], ["monthly_day", "Monthly on a date"],
  ["monthly_nth_weekday", "Monthly on a weekday (e.g. first Monday)"], ["hourly", "Every hour"], ["every_n_hours", "Every few hours"],
  ["once", "Once"], ["cron", "Custom (advanced)"],
];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const blank = (tz: string): Partial<Schedule> => ({
  name: "Weekly security scan", job_type: "security_scan", frequency: "weekly", interval_n: 2, weekdays: [0], day_of_month: 1, nth: 1,
  time_of_day: "09:00", timezone: tz, run_once_at: null, cron: "0 9 * * 1", window_start: null, window_end: null,
  max_sites: 5, pause_seconds: 120, missed_run: "run", enabled: true, scope: {},
});

export default function Schedules() {
  const { profile, refresh } = useAuth();
  const ent = useEntitlements();
  const q = useRows<Schedule[]>(["schedules"], () => supabase.from("schedules").select("*").order("created_at"));
  const [edit, setEdit] = useState<Partial<Schedule> | null>(null);
  const tz = profile?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

  const pauseAll = useSave(async (v: boolean) => {
    await supabase.from("profiles").update({ schedules_paused: v }).eq("id", profile!.id);
    await refresh();
  }, ["profile"]);
  const toggle = useSave(async (s: Schedule) => {
    const next = !s.enabled ? nextRun(s) : null;
    const { error } = await supabase.from("schedules").update({ enabled: !s.enabled, next_run_at: next?.toISOString() ?? null }).eq("id", s.id);
    if (error) throw error;
  }, ["schedules"]);
  const remove = useSave(async (id: string) => {
    const { error } = await supabase.from("schedules").delete().eq("id", id);
    if (error) throw error;
  }, ["schedules"], "Schedule deleted");
  const runNow = useSave((id: string) => fn<{ report: string }>("jobs", { mode: "run_now", schedule_id: id }), ["schedules", "accounts", "google_accounts"]);

  return (
    <div>
      <PageHeader title="Schedules" subtitle="Choose what BEraced does on its own, how often, and when. Everything runs on our servers, so your computer can be off."
        actions={<>
          <Button variant="outline" onClick={() => pauseAll.mutate(!profile?.schedules_paused)}>{profile?.schedules_paused ? <><Play className="mr-1 h-4 w-4" /> Resume all</> : <><Pause className="mr-1 h-4 w-4" /> Pause all</>}</Button>
          <Button onClick={() => setEdit(blank(tz))}><Plus className="mr-1 h-4 w-4" /> New schedule</Button>
        </>} />
      {profile?.schedules_paused && <p className="mb-4 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">All schedules are paused. Nothing runs until you resume them.</p>}
      <div className="space-y-3">
        {q.data?.map((s) => (
          <div key={s.id} className="rounded-lg border bg-card p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="font-medium">{s.name} <span className="text-sm font-normal text-muted-foreground">· {JOBS[s.job_type]?.label}</span></div>
                <div className="text-sm">{describe(s)}</div>
                <div className="mt-1 text-xs text-muted-foreground">
                  {s.enabled && s.next_run_at ? `Next: ${format(new Date(s.next_run_at), "EEE PP p")}` : "Off"}{s.last_run_at ? ` · Last ran ${format(new Date(s.last_run_at), "PP p")}` : ""}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <label className="flex items-center gap-2 text-sm">{s.enabled ? "On" : "Off"}<Switch checked={s.enabled} onCheckedChange={() => toggle.mutate(s)} /></label>
                <Button size="sm" variant="outline" disabled={runNow.isPending} onClick={() => runNow.mutate(s.id, { onSuccess: (r) => toast.success((r as { report?: string }).report ?? "Done") })}>Run now</Button>
                <Button size="sm" variant="outline" onClick={() => setEdit(s)}>Edit</Button>
                <Confirm destructive trigger={<Button size="sm" variant="ghost" aria-label="Delete schedule"><Trash2 className="h-4 w-4" /></Button>} title={`Delete "${s.name}"?`} body="It stops running. Past run reports stay in the activity log." confirm="Delete" onConfirm={() => remove.mutate(s.id)} />
              </div>
            </div>
          </div>
        ))}
        {q.data && !q.data.length && (
          <div className="rounded-lg border bg-card p-6 text-sm">
            <p className="font-medium">No schedules yet</p>
            <p className="mt-1 text-muted-foreground">A good start: a weekly security scan on Sunday morning, a monthly import reminder, and a daily deadline check.</p>
            <Button className="mt-3" onClick={() => setEdit(blank(tz))}>Create the first one</Button>
          </div>
        )}
      </div>
      {edit && <Editor value={edit} onClose={() => setEdit(null)} planScanDays={ent.limit("password_checks")} has={ent.has} />}
    </div>
  );
}

function Editor({ value, onClose, planScanDays, has }: { value: Partial<Schedule>; onClose: () => void; planScanDays: number | null; has: (k: string) => boolean }) {
  const { profile } = useAuth();
  const [s, setS] = useState<Partial<Schedule>>(value);
  const set = (p: Partial<Schedule>) => setS((o) => ({ ...o, ...p }));
  const timing = s as Schedule;
  const errs = validate(timing);
  const runs = errs.length ? [] : nextRuns(timing, 5);
  const gapDays = runs.length > 1 ? (runs[1].getTime() - runs[0].getTime()) / 86400000 : Infinity;
  const tooOften = s.job_type === "security_scan" && planScanDays != null && gapDays < planScanDays - 0.05;
  const jobLocked = (j: string) => (j === "gmail_discovery" && !has("gmail_discovery")) || (j === "action_queue" && !has("automation_runs"));
  const save = useSave(async () => {
    const row = { ...s, user_id: profile!.id, next_run_at: s.enabled === false ? null : nextRun(timing)?.toISOString() ?? null };
    delete (row as Record<string, unknown>).created_at;
    const { error } = s.id ? await supabase.from("schedules").update(row).eq("id", s.id) : await supabase.from("schedules").insert(row);
    if (error) throw error;
  }, ["schedules"], "Schedule saved");

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader><DialogTitle>{s.id ? "Edit schedule" : "New schedule"}</DialogTitle></DialogHeader>
        <div className="grid gap-3 md:grid-cols-2">
          <div><Label>Name</Label><Input value={s.name ?? ""} onChange={(e) => set({ name: e.target.value })} /></div>
          <div><Label>What to do</Label>
            <Select value={s.job_type} onValueChange={(v) => set({ job_type: v, name: s.id ? s.name : `${JOBS[v].label}` })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{Object.entries(JOBS).map(([k, v]) => <SelectItem key={k} value={k} disabled={jobLocked(k)}>{v.label}{jobLocked(k) ? " (upgrade)" : ""}</SelectItem>)}</SelectContent>
            </Select>
            <p className="mt-1 text-xs text-muted-foreground">{JOBS[s.job_type ?? "security_scan"]?.help}</p></div>
          <div><Label>How often</Label>
            <Select value={s.frequency} onValueChange={(v) => set({ frequency: v as Frequency })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{FREQ.map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent>
            </Select></div>
          {s.frequency === "once"
            ? <div><Label>Date and time</Label><Input type="datetime-local" value={s.run_once_at ? format(new Date(s.run_once_at), "yyyy-MM-dd'T'HH:mm") : ""} onChange={(e) => set({ run_once_at: e.target.value ? new Date(e.target.value).toISOString() : null })} /></div>
            : s.frequency === "cron"
            ? <div><Label>Cron (minute hour day month weekday)</Label><Input value={s.cron ?? ""} onChange={(e) => set({ cron: e.target.value })} placeholder="0 9 * * 1" /></div>
            : <div><Label>{s.frequency === "hourly" || s.frequency === "every_n_hours" ? "Starting at" : "Time of day"}</Label><Input type="time" value={(s.time_of_day ?? "09:00").slice(0, 5)} onChange={(e) => set({ time_of_day: e.target.value })} /></div>}
          {(s.frequency === "every_n_hours" || s.frequency === "every_n_weeks") && (
            <div><Label>Every how many {s.frequency === "every_n_hours" ? "hours" : "weeks"}</Label><Input type="number" min={1} max={s.frequency === "every_n_hours" ? 23 : 52} value={s.interval_n} onChange={(e) => set({ interval_n: Number(e.target.value) })} /></div>
          )}
          {(s.frequency === "weekly" || s.frequency === "every_n_weeks" || s.frequency === "monthly_nth_weekday") && (
            <div className="md:col-span-2"><Label>{s.frequency === "monthly_nth_weekday" ? "Weekday" : "Days"}</Label>
              <div className="mt-1 flex flex-wrap gap-1">{DAYS.map((d, i) => {
                const on = (s.weekdays ?? []).includes(i);
                return <button key={d} type="button" onClick={() => set({ weekdays: s.frequency === "monthly_nth_weekday" ? [i] : on ? s.weekdays!.filter((x) => x !== i) : [...(s.weekdays ?? []), i] })}
                  className={`rounded-md border px-3 py-1 text-sm ${on ? "border-primary bg-primary text-primary-foreground" : ""}`} aria-pressed={on}>{d}</button>;
              })}</div></div>
          )}
          {s.frequency === "monthly_nth_weekday" && (
            <div><Label>Which one</Label>
              <Select value={String(s.nth ?? 1)} onValueChange={(v) => set({ nth: Number(v) })}><SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{["First", "Second", "Third", "Fourth", "Last"].map((n, i) => <SelectItem key={n} value={String(i + 1)}>{n}</SelectItem>)}</SelectContent></Select></div>
          )}
          {s.frequency === "monthly_day" && <div><Label>Day of the month</Label><Input type="number" min={1} max={31} value={s.day_of_month ?? 1} onChange={(e) => set({ day_of_month: Number(e.target.value) })} /></div>}
          <div><Label>Time zone</Label><Input value={s.timezone ?? ""} onChange={(e) => set({ timezone: e.target.value })} /></div>
          {(s.frequency === "hourly" || s.frequency === "every_n_hours" || s.frequency === "cron") && (
            <div className="md:col-span-2 grid grid-cols-2 gap-3">
              <div><Label>Only run between (optional)</Label><Input type="time" value={s.window_start?.slice(0, 5) ?? ""} onChange={(e) => set({ window_start: e.target.value || null })} /></div>
              <div><Label>and</Label><Input type="time" value={s.window_end?.slice(0, 5) ?? ""} onChange={(e) => set({ window_end: e.target.value || null })} /></div>
              <p className="col-span-2 -mt-1 text-xs text-muted-foreground">Runs that may need you (sign-in codes, CAPTCHAs) are best kept to hours when you're awake.</p>
            </div>
          )}
          {s.job_type === "action_queue" && (
            <>
              <div><Label>Most sites per run</Label><Input type="number" min={1} max={50} value={s.max_sites} onChange={(e) => set({ max_sites: Number(e.target.value) })} /></div>
              <div><Label>Pause between sites (seconds)</Label><Input type="number" min={30} max={3600} value={s.pause_seconds} onChange={(e) => set({ pause_seconds: Number(e.target.value) })} /></div>
            </>
          )}
          <div><Label>If a run was missed</Label>
            <Select value={s.missed_run} onValueChange={(v) => set({ missed_run: v })}><SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="run">Run it as soon as possible</SelectItem><SelectItem value="skip">Skip it</SelectItem></SelectContent></Select></div>
        </div>
        <div className="mt-2 rounded-md bg-muted/50 p-3 text-sm">
          {errs.length ? <ul className="text-destructive">{errs.map((e) => <li key={e}>{e}</li>)}</ul> : (
            <>
              <div className="font-medium">{describe(timing)}</div>
              <div className="mt-1 text-muted-foreground">Next runs: {runs.map((r) => format(r, "EEE MMM d, p")).join(" · ")}</div>
              {tooOften && <div className="mt-1 text-amber-800">Your plan checks passwords at most every {planScanDays} day(s); extra runs in between are skipped. Upgrade for more frequent checks.</div>}
            </>
          )}
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button disabled={!!errs.length || !s.name || save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>Save schedule</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
