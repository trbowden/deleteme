// Schedule timing for DeleteMe: next run times and plain-words descriptions.
// Pure TypeScript with no Deno or browser APIs, so the website imports this same file
// (src/lib/schedule.ts re-exports it) and the two can never disagree.

export type Frequency =
  | "once"
  | "hourly"
  | "every_n_hours"
  | "daily"
  | "weekdays"
  | "weekly"
  | "every_n_weeks"
  | "monthly_day"
  | "monthly_nth_weekday"
  | "cron";

export interface ScheduleTiming {
  frequency: Frequency;
  interval_n: number; // hours for every_n_hours, weeks for every_n_weeks
  weekdays: number[]; // 0 = Sunday .. 6 = Saturday
  day_of_month: number | null;
  nth: number | null; // 1..4, 5 = last
  time_of_day: string; // "HH:MM" or "HH:MM:SS"
  timezone: string;
  run_once_at: string | null;
  cron: string | null;
  window_start: string | null;
  window_end: string | null;
  created_at?: string | null; // anchor for every_n_weeks
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const NTH_NAMES = ["", "first", "second", "third", "fourth", "last"];

// ------------------------------------------------------------------ time zone helpers

interface Local {
  y: number;
  m: number; // 1..12
  d: number;
  h: number;
  mi: number;
  dow: number; // 0..6
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

const WD: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** The wall-clock time in `tz` at instant `t`. */
export function toLocal(t: Date, tz: string): Local {
  const parts: Record<string, string> = {};
  for (const p of fmt(tz).formatToParts(t)) parts[p.type] = p.value;
  return {
    y: Number(parts.year),
    m: Number(parts.month),
    d: Number(parts.day),
    h: Number(parts.hour) % 24,
    mi: Number(parts.minute),
    dow: WD[parts.weekday] ?? 0,
  };
}

function offsetMs(t: Date, tz: string): number {
  const l = toLocal(t, tz);
  const asUtc = Date.UTC(l.y, l.m - 1, l.d, l.h, l.mi);
  return asUtc - Math.floor(t.getTime() / 60000) * 60000;
}

/** The instant when the wall clock in `tz` shows y-m-d h:mi (DST gaps move forward). */
export function fromLocal(y: number, m: number, d: number, h: number, mi: number, tz: string): Date {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let t = new Date(guess - offsetMs(new Date(guess), tz));
  const second = new Date(guess - offsetMs(t, tz));
  if (second.getTime() !== t.getTime()) t = second;
  return t;
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function addDays(y: number, m: number, d: number, n: number): { y: number; m: number; d: number; dow: number } {
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), dow: t.getUTCDay() };
}

function hm(s: string | null | undefined): [number, number] | null {
  if (!s) return null;
  const [h, mi] = s.split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(mi)) return null;
  return [h, mi];
}

function inWindow(s: ScheduleTiming, h: number, mi: number): boolean {
  const a = hm(s.window_start);
  const b = hm(s.window_end);
  if (!a || !b) return true;
  const x = h * 60 + mi;
  const lo = a[0] * 60 + a[1];
  const hi = b[0] * 60 + b[1];
  return lo <= hi ? x >= lo && x <= hi : x >= lo || x <= hi; // window may cross midnight
}

// ------------------------------------------------------------------ cron (5 fields, local time)

function cronField(expr: string, min: number, max: number): Set<number> | null {
  const out = new Set<number>();
  for (const part of expr.split(",")) {
    const [rangePart, stepPart] = part.split("/");
    const step = stepPart ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step < 1) return null;
    let lo = min;
    let hi = max;
    if (rangePart !== "*") {
      const [a, b] = rangePart.split("-").map(Number);
      if (!Number.isInteger(a)) return null;
      lo = a;
      hi = b === undefined ? (stepPart ? max : a) : b;
      if (!Number.isInteger(hi)) return null;
    }
    if (lo < min || hi > max || lo > hi) return null;
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

export interface ParsedCron {
  minute: Set<number>;
  hour: Set<number>;
  dom: Set<number>;
  month: Set<number>;
  dow: Set<number>;
  domStar: boolean;
  dowStar: boolean;
}

export function parseCron(expr: string): ParsedCron | null {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const minute = cronField(f[0], 0, 59);
  const hour = cronField(f[1], 0, 23);
  const dom = cronField(f[2], 1, 31);
  const month = cronField(f[3], 1, 12);
  const dowRaw = cronField(f[4], 0, 7);
  if (!minute || !hour || !dom || !month || !dowRaw) return null;
  const dow = new Set([...dowRaw].map((v) => v % 7));
  return { minute, hour, dom, month, dow, domStar: f[2] === "*", dowStar: f[4] === "*" };
}

function cronDayMatches(c: ParsedCron, m: number, d: number, dow: number): boolean {
  if (!c.month.has(m)) return false;
  // standard cron: when both day fields are restricted, either may match
  if (!c.domStar && !c.dowStar) return c.dom.has(d) || c.dow.has(dow);
  return c.dom.has(d) && c.dow.has(dow);
}

// ------------------------------------------------------------------ next run

function weeksBetween(a: { y: number; m: number; d: number }, b: { y: number; m: number; d: number }): number {
  // whole weeks between the Sundays starting a's and b's weeks
  const da = Date.UTC(a.y, a.m - 1, a.d);
  const db = Date.UTC(b.y, b.m - 1, b.d);
  const sa = da - new Date(da).getUTCDay() * 86400000;
  const sb = db - new Date(db).getUTCDay() * 86400000;
  return Math.round((sb - sa) / (7 * 86400000));
}

function dayMatches(s: ScheduleTiming, y: number, m: number, d: number, dow: number, anchor: Local): boolean {
  switch (s.frequency) {
    case "daily":
      return true;
    case "weekdays":
    case "weekly":
      return (s.weekdays.length ? s.weekdays : [anchor.dow]).includes(dow);
    case "every_n_weeks": {
      const days = s.weekdays.length ? s.weekdays : [anchor.dow];
      if (!days.includes(dow)) return false;
      const w = weeksBetween(anchor, { y, m, d });
      return w >= 0 && w % Math.max(1, s.interval_n) === 0;
    }
    case "monthly_day": {
      const want = Math.min(s.day_of_month ?? 1, daysInMonth(y, m));
      return d === want;
    }
    case "monthly_nth_weekday": {
      const wd = s.weekdays[0] ?? 1;
      if (dow !== wd) return false;
      const nth = s.nth ?? 1;
      if (nth === 5) return d + 7 > daysInMonth(y, m);
      return Math.ceil(d / 7) === nth;
    }
    default:
      return false;
  }
}

/**
 * The first run strictly after `after`, or null when there is none (a past one-off,
 * an invalid cron, or nothing within ~2 years).
 */
export function nextRun(s: ScheduleTiming, after: Date = new Date()): Date | null {
  const tz = s.timezone || "UTC";
  const [th, tm] = hm(s.time_of_day) ?? [9, 0];
  const now = toLocal(after, tz);
  const anchor = toLocal(s.created_at ? new Date(s.created_at) : after, tz);

  if (s.frequency === "once") {
    if (!s.run_once_at) return null;
    const t = new Date(s.run_once_at);
    return t.getTime() > after.getTime() ? t : null;
  }

  if (s.frequency === "hourly" || s.frequency === "every_n_hours") {
    const step = s.frequency === "hourly" ? 1 : Math.max(1, s.interval_n);
    // slots are anchored at time_of_day each day: e.g. every 6 hours from 09:00 -> 09, 15, 21, 03
    for (let day = 0; day < 3; day++) {
      const dd = addDays(now.y, now.m, now.d, day - 1);
      for (let k = 0; k * step < 24 + step; k++) {
        const totalMin = th * 60 + tm + k * step * 60;
        const dayShift = Math.floor(totalMin / 1440);
        const minOfDay = totalMin % 1440;
        const ld = addDays(dd.y, dd.m, dd.d, dayShift);
        const h = Math.floor(minOfDay / 60);
        const mi = minOfDay % 60;
        if (!inWindow(s, h, mi)) continue;
        const t = fromLocal(ld.y, ld.m, ld.d, h, mi, tz);
        if (t.getTime() > after.getTime()) return t;
      }
    }
    return null;
  }

  if (s.frequency === "cron") {
    const c = s.cron ? parseCron(s.cron) : null;
    if (!c) return null;
    for (let day = 0; day < 800; day++) {
      const ld = addDays(now.y, now.m, now.d, day);
      if (!cronDayMatches(c, ld.m, ld.d, ld.dow)) continue;
      for (const h of [...c.hour].sort((a, b) => a - b)) {
        for (const mi of [...c.minute].sort((a, b) => a - b)) {
          if (!inWindow(s, h, mi)) continue;
          const t = fromLocal(ld.y, ld.m, ld.d, h, mi, tz);
          if (t.getTime() > after.getTime()) return t;
        }
      }
    }
    return null;
  }

  for (let day = 0; day < 800; day++) {
    const ld = addDays(now.y, now.m, now.d, day);
    if (!dayMatches(s, ld.y, ld.m, ld.d, ld.dow, anchor)) continue;
    const t = fromLocal(ld.y, ld.m, ld.d, th, tm, tz);
    if (t.getTime() > after.getTime()) return t;
  }
  return null;
}

/** The next `count` run times after `after`. */
export function nextRuns(s: ScheduleTiming, count = 5, after: Date = new Date()): Date[] {
  const out: Date[] = [];
  let t: Date | null = after;
  while (out.length < count && t) {
    t = nextRun(s, t);
    if (t) out.push(t);
  }
  return out;
}

// ------------------------------------------------------------------ plain words

function clock(s: string | null | undefined): string {
  const v = hm(s);
  if (!v) return "";
  const [h, mi] = v;
  const ampm = h < 12 ? "AM" : "PM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(mi).padStart(2, "0")} ${ampm}`;
}

function list(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/** e.g. "Every Monday and Thursday at 9:00 AM (America/New_York), only between 9:00 AM and 9:00 PM". */
export function describe(s: ScheduleTiming): string {
  const at = clock(s.time_of_day);
  const days = (s.weekdays.length ? s.weekdays : []).slice().sort().map((d) => DAY_NAMES[d]);
  let text: string;
  switch (s.frequency) {
    case "once":
      text = s.run_once_at ? `Once, on ${new Date(s.run_once_at).toLocaleString("en-US", { timeZone: s.timezone, dateStyle: "medium", timeStyle: "short" })}` : "Once (no date set)";
      break;
    case "hourly":
      text = `Every hour, on the minute ${String(hm(s.time_of_day)?.[1] ?? 0).padStart(2, "0")}`;
      break;
    case "every_n_hours":
      text = `Every ${s.interval_n} hours, starting at ${at}`;
      break;
    case "daily":
      text = `Every day at ${at}`;
      break;
    case "weekdays":
    case "weekly":
      text = `Every ${days.length ? list(days) : "week"} at ${at}`;
      break;
    case "every_n_weeks":
      text = `Every ${s.interval_n === 1 ? "week" : `${s.interval_n} weeks`} on ${days.length ? list(days) : "the same day"} at ${at}`;
      break;
    case "monthly_day":
      text = `Monthly on the ${ordinal(s.day_of_month ?? 1)} at ${at}${(s.day_of_month ?? 1) > 28 ? " (or the last day of shorter months)" : ""}`;
      break;
    case "monthly_nth_weekday":
      text = `Monthly on the ${NTH_NAMES[s.nth ?? 1]} ${DAY_NAMES[s.weekdays[0] ?? 1]} at ${at}`;
      break;
    case "cron":
      text = s.cron && parseCron(s.cron) ? `Custom schedule "${s.cron}"` : "Custom schedule (not valid yet)";
      break;
    default:
      text = "Unknown schedule";
  }
  if (s.frequency !== "once") text += ` (${s.timezone})`;
  if (s.window_start && s.window_end && ["hourly", "every_n_hours", "cron"].includes(s.frequency)) {
    text += `, only between ${clock(s.window_start)} and ${clock(s.window_end)}`;
  }
  return text;
}

/** Problems that make a schedule unusable, in plain words. Empty = fine. */
export function validate(s: ScheduleTiming): string[] {
  const errs: string[] = [];
  if (!hm(s.time_of_day)) errs.push("Pick a time of day.");
  try {
    fmt(s.timezone);
  } catch {
    errs.push("That time zone isn't recognised.");
  }
  if (s.frequency === "once" && !s.run_once_at) errs.push("Pick the date and time to run.");
  if (s.frequency === "cron" && !(s.cron && parseCron(s.cron))) errs.push("The custom schedule needs 5 parts: minute hour day month weekday.");
  if (["weekly", "weekdays", "every_n_weeks"].includes(s.frequency) && !s.weekdays.length) errs.push("Pick at least one day of the week.");
  if (s.frequency === "monthly_day" && !s.day_of_month) errs.push("Pick a day of the month.");
  if (s.frequency === "monthly_nth_weekday" && (!s.nth || !s.weekdays.length)) errs.push("Pick which weekday of the month.");
  if ((s.window_start && !s.window_end) || (!s.window_start && s.window_end)) errs.push("Set both ends of the run window, or neither.");
  if (!errs.length && s.frequency !== "once" && !nextRun(s)) errs.push("This schedule never runs.");
  return errs;
}
