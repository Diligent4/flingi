import { cn } from "@/lib/utils";

/**
 * One stop on the feed's thread. A single ink line runs down the left of the
 * feed; at each post it sweeps out in a quarter circle and becomes the indigo
 * crossbar under the byline, crossed by a short tick. Stem, bowl, crossbar,
 * tick: the D flowing into the 4, as in the Diligent4 monogram.
 */
export function ThreadItem({ meta, last = false, children, className }: { meta: React.ReactNode; last?: boolean; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("relative grid grid-cols-[36px_1fr] sm:grid-cols-[48px_1fr]", className)}>
      <div aria-hidden className="relative">
        <span className={cn("absolute top-0 left-[10.5px] w-[3px] bg-ink sm:left-[16.5px]", last ? "h-[22px]" : "bottom-0")} />
        <svg className="absolute top-0 left-0 hidden overflow-visible sm:block" width="48" height="44" viewBox="0 0 48 44">
          <path d="M18 0 V20.5 A22 22 0 0 0 40 42.5 H48" fill="none" stroke="var(--ink)" strokeWidth="3" />
        </svg>
        <svg className="absolute top-0 left-0 overflow-visible sm:hidden" width="36" height="44" viewBox="0 0 36 44">
          <path d="M12 0 V24.5 A18 18 0 0 0 30 42.5 H36" fill="none" stroke="var(--ink)" strokeWidth="3" />
        </svg>
      </div>
      <div className="min-w-0 pb-14">
        <div className="relative flex h-11 items-center gap-2 border-b-[3px] border-indigo pr-10">
          {meta}
          <span aria-hidden className="absolute right-5 bottom-[-14px] h-[38px] w-[3px] bg-indigo" />
        </div>
        <div className="pt-5">{children}</div>
      </div>
    </div>
  );
}
