/**
 * Notes in the section doing the work (Tim, 2026-12-13: no pop-ups). `toast.success("…")` and friends
 * keep their old names, but the message appears as a note inside the card, section or form the user
 * just used (or a `data-notes` element), not as a pop-up in the corner. When that place has gone (a
 * closed dialog, a page change), the note goes at the top of the page (`data-notes-page`).
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { useLocation } from "react-router-dom";
import { createPortal } from "react-dom";
import { CheckCircle2, Info, X, XCircle } from "lucide-react";

type Kind = "success" | "error" | "info";
interface Note { id: number; kind: Kind; text: string; el: HTMLElement }

let notes: Note[] = [];
let seq = 0;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
let lastTarget: Element | null = null;

if (typeof document !== "undefined") {
  const remember = (e: Event) => { if (e.target instanceof Element) lastTarget = e.target; };
  document.addEventListener("pointerdown", remember, true);
  document.addEventListener("keydown", remember, true);
}

const AREA = "[data-notes], section, form, .rounded-lg";

/** Where a note about the user's last action belongs. */
function anchor(): HTMLElement | null {
  const from = [lastTarget, document.activeElement].find((e) => e && e !== document.body && e.isConnected) ?? null;
  const area = from?.closest(AREA) as HTMLElement | null;
  if (area && !area.closest("[role=dialog],[role=alertdialog]")) return area;
  const pages = document.querySelectorAll<HTMLElement>("[data-notes-page]");
  return pages[pages.length - 1] ?? null;
}

function push(kind: Kind, text: unknown) {
  const el = anchor();
  if (!el) return;
  const msg = typeof text === "string" ? text : String(text ?? "");
  if (!msg) return;
  // one note per place: a new one replaces the old
  notes = [...notes.filter((n) => n.el !== el), { id: ++seq, kind, text: msg, el }];
  emit();
}

export function dismiss(id: number) {
  notes = notes.filter((n) => n.id !== id);
  emit();
}

// the second argument (old pop-up options such as duration) is accepted and ignored
type Opts = Record<string, unknown> | undefined;
export const toast = Object.assign((text: unknown, _o?: Opts) => push("info", text), {
  success: (text: unknown, _o?: Opts) => push("success", text),
  error: (text: unknown, _o?: Opts) => push("error", text),
  message: (text: unknown, _o?: Opts) => push("info", text),
  info: (text: unknown, _o?: Opts) => push("info", text),
});

const STYLE: Record<Kind, string> = {
  success: "border-emerald-300 bg-emerald-50 text-emerald-900",
  error: "border-red-300 bg-red-50 text-red-900",
  info: "border-sky-300 bg-sky-50 text-sky-900",
};
const ICON = { success: CheckCircle2, error: XCircle, info: Info };

/** Renders every note inside its section. Mounted once, in App. */
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

export function NotesRoot() {
  const list = useSyncExternalStore(subscribe, () => notes);
  const loc = useLocation();
  useEffect(() => {
    // after a page change, notes whose section is gone are dropped
    const t = setTimeout(() => { const keep = notes.filter((n) => n.el.isConnected); if (keep.length !== notes.length) { notes = keep; emit(); } }, 50);
    return () => clearTimeout(t);
  }, [loc.pathname]);
  return <>{list.map((n) => <Placed key={n.id} n={n} />)}</>;
}

function Placed({ n }: { n: Note }) {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    const d = document.createElement("div");
    d.className = "w-full basis-full";
    // at the top of a page area, at the end of a card or section
    if (n.el.hasAttribute("data-notes-page")) n.el.prepend(d); else n.el.append(d);
    setBox(d);
    // successes and information fade after a while; errors stay until closed
    const t = n.kind === "error" ? undefined : setTimeout(() => dismiss(n.id), 20_000);
    return () => { if (t) clearTimeout(t); d.remove(); };
  }, [n]);
  useEffect(() => {
    // the section went away (page change): drop the note
    if (!n.el.isConnected) dismiss(n.id);
  });
  if (!box) return null;
  const Icon = ICON[n.kind];
  return createPortal(
    <div role={n.kind === "error" ? "alert" : "status"} className={`mt-3 flex items-start gap-2 rounded-md border px-3 py-2 text-sm ${STYLE[n.kind]}`}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" />
      <span className="flex-1">{n.text}</span>
      <button onClick={() => dismiss(n.id)} aria-label="Close note" className="opacity-60 hover:opacity-100"><X className="h-4 w-4" /></button>
    </div>,
    box,
  );
}
