"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { DRAWERS_COOKIE } from "@/lib/settings-drawers";

/**
 * Settings as a stack of drawers. Closed, a drawer is one line: its number, its
 * name and where things stand ("Sealed", "On, 3-hour review"), so the page reads
 * like an index. Which drawers are open is remembered per person in a cookie, so
 * the server renders the page the way it was left, with no flash.
 */

const YEAR = 365 * 24 * 3600;

interface Drawers {
  isOpen: (id: string) => boolean;
  toggle: (id: string) => void;
  setMany: (ids: string[], open: boolean) => void;
}

const Ctx = createContext<Drawers | null>(null);
/** Whether the drawer around a component is open. Outside any drawer, it counts as open. */
const OpenCtx = createContext(true);

/** For things inside a drawer that should only run while it's open (the Black Box cube's spin). */
export function useDrawerOpen() {
  return useContext(OpenCtx);
}

export function SettingsDrawers({ initialOpen, children }: { initialOpen: string[]; children: React.ReactNode }) {
  const [open, setOpen] = useState(() => new Set(initialOpen));

  const save = useCallback((next: Set<string>) => {
    document.cookie = `${DRAWERS_COOKIE}=${encodeURIComponent([...next].join("."))}; path=/settings; max-age=${YEAR}; samesite=lax`;
  }, []);
  const update = useCallback(
    (fn: (s: Set<string>) => void) =>
      setOpen((cur) => {
        const next = new Set(cur);
        fn(next);
        save(next);
        return next;
      }),
    [save],
  );

  // A link to /settings#github-people opens that drawer and brings it into view.
  useEffect(() => {
    const go = () => {
      const id = decodeURIComponent(location.hash.slice(1));
      const target = id ? document.getElementById(id) : null;
      // The link may point at a drawer, or at a part inside one (#work-tracking lives in Company sources).
      const drawer = target?.closest<HTMLElement>("[data-drawer]");
      if (!target || !drawer) return;
      update((s) => void s.add(drawer.id));
      // Wait for the drawer to open before scrolling to something inside it.
      setTimeout(() => target.scrollIntoView({ behavior: "smooth", block: "start" }), target === drawer ? 0 : 320);
    };
    go();
    window.addEventListener("hashchange", go);
    return () => window.removeEventListener("hashchange", go);
  }, [update]);

  const value = useMemo<Drawers>(
    () => ({
      isOpen: (id) => open.has(id),
      toggle: (id) => update((s) => void (s.has(id) ? s.delete(id) : s.add(id))),
      setMany: (ids, o) => update((s) => ids.forEach((id) => (o ? s.add(id) : s.delete(id)))),
    }),
    [open, update],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

function useDrawers() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("Drawer outside SettingsDrawers");
  return ctx;
}

/** A labelled run of drawers ("You", "Company") with one control to open or close them all. */
export function DrawerGroup({ label, note, ids, children }: { label: string; note?: string; ids: string[]; children: React.ReactNode }) {
  const { isOpen, setMany } = useDrawers();
  const allOpen = ids.every(isOpen);
  return (
    <section aria-label={label}>
      <div className="mb-1 flex items-baseline gap-3 px-1">
        <h2 className="eyebrow text-[11px] text-ink/55">{label}</h2>
        {note && <span className="text-[12.5px] text-ink/40">{note}</span>}
        <span className="flex-1" />
        <button type="button" onClick={() => setMany(ids, !allOpen)} className="text-[12.5px] font-semibold text-ink/55 underline-offset-2 hover:text-ink hover:underline">
          {allOpen ? "Close all" : "Open all"}
        </button>
      </div>
      <div className="border-t-[3px] border-ink">{children}</div>
    </section>
  );
}

/** One drawer: the header is the whole row, and the body slides open beneath it. */
export function Drawer({
  id,
  index,
  title,
  description,
  summary,
  tone = "neutral",
  sealed = false,
  children,
}: {
  id: string;
  index: number;
  title: string;
  description: string;
  /** Where things stand, shown on the closed row. */
  summary?: string | null;
  /** "attention" marks a summary that needs a look (an error, something waiting). */
  tone?: "neutral" | "good" | "attention";
  /** The Black Box: its number tag is a black box, open or shut. */
  sealed?: boolean;
  children: React.ReactNode;
}) {
  const { isOpen, toggle } = useDrawers();
  const open = isOpen(id);
  // Clip only while moving or shut, so menus and focus rings inside an open drawer aren't cut off.
  const [settled, setSettled] = useState(open);

  return (
    <div id={id} data-drawer className="scroll-mt-20 border-b-[3px] border-ink/10">
      <h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={`${id}-body`}
          onClick={() => {
            setSettled(false);
            toggle(id);
          }}
          className="group flex w-full items-center gap-3 px-1 py-4 text-left"
        >
          <span
            aria-hidden
            className={cn(
              "d-shape inline-flex h-7 min-w-11 shrink-0 items-center justify-center border-2 pr-2 pl-1.5 font-mono text-[11px] tabular-nums transition-colors duration-300",
              sealed ? "border-ink bg-ink text-sheet" : open ? "border-ink bg-lime text-ink" : "border-ink/20 text-ink/50 group-hover:border-ink/60",
            )}
          >
            {String(index).padStart(2, "0")}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[19px] leading-tight font-semibold tracking-[-0.025em] sm:text-[21px]">{title}</span>
            <span className={cn("block truncate text-[13.5px] transition-opacity duration-200 sm:hidden", open ? "text-ink/55" : tone === "attention" ? "font-medium text-destructive" : "text-ink/50")}>
              {open ? description : (summary ?? description)}
            </span>
          </span>
          {summary && (
            <span
              className={cn(
                "hidden max-w-[45%] shrink-0 truncate rounded-full px-3 py-1 text-[12.5px] font-semibold transition-opacity duration-200 sm:inline-block",
                open && "opacity-0",
                tone === "attention" ? "bg-destructive/10 text-destructive" : tone === "good" ? "bg-lime/60 text-ink" : "bg-ink/6 text-ink/65",
              )}
            >
              {summary}
            </span>
          )}
          {/* A monoline plus whose upright turns flat: open reads as minus. */}
          <span aria-hidden className="relative size-6 shrink-0">
            <span className="absolute top-1/2 left-0 h-[3px] w-6 -translate-y-1/2 rounded-full bg-ink" />
            <span className={cn("absolute top-0 left-1/2 h-6 w-[3px] -translate-x-1/2 rounded-full bg-ink transition-transform duration-300", open && "rotate-90")} />
          </span>
        </button>
      </h3>
      <div
        id={`${id}-body`}
        className={cn("grid transition-[grid-template-rows] duration-300 ease-out", open ? "grid-rows-[1fr]" : "grid-rows-[0fr]")}
        onTransitionEnd={(e) => {
          if (e.target === e.currentTarget && open) setSettled(true);
        }}
      >
        <div inert={!open} className={cn("min-h-0 min-w-0", open && settled ? "overflow-visible" : "overflow-hidden")}>
          <p className="hidden px-1 pb-3 text-[15px] text-ink/60 sm:block">{description}</p>
          <div className="pb-6">
            <OpenCtx.Provider value={open}>{children}</OpenCtx.Provider>
          </div>
        </div>
      </div>
    </div>
  );
}
