"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { onUpdateFinished, useUpdateStatus, type UpdateStatus } from "./update-store";

/**
 * A thin progress line along the bottom edge of the header while an update
 * runs, whoever started it. When it finishes, the page refreshes and a short
 * note says what changed.
 */
export function UpdateStrip({ initial }: { initial: UpdateStatus }) {
  const router = useRouter();
  const { status } = useUpdateStatus(initial);
  const [note, setNote] = useState<string | null>(null);

  useEffect(
    () =>
      onUpdateFinished((s) => {
        router.refresh();
        setNote(s.state === "failed" ? `Update failed: ${s.message ?? "unknown error"}` : (s.message ?? "Up to date"));
        setTimeout(() => setNote(null), 7000);
      }),
    [router],
  );

  const running = status?.state === "running";
  const pct = Math.round((status?.progress ?? 0) * 100);

  return (
    <div className="pointer-events-none sticky top-16 z-20 h-0">
      <AnimatePresence>
        {running && (
          <motion.div key="bar" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="relative">
            <div className="h-[3px] w-full bg-indigo/15">
              <motion.div
                className="h-full bg-indigo"
                initial={false}
                animate={{ width: `${Math.max(3, pct)}%` }}
                transition={{ ease: "easeOut", duration: 0.6 }}
                role="progressbar"
                aria-label="Update progress"
                aria-valuenow={pct}
                aria-valuemin={0}
                aria-valuemax={100}
              />
            </div>
            <div className="mx-auto flex max-w-2xl justify-end px-4 pt-1.5 sm:px-5">
              {/* One line, whatever the source is called: long names are shortened, never wrapped over the page. */}
              <span className="eyebrow d-shape flex max-w-full min-w-0 gap-[0.6em] bg-paper/95 py-0.5 pr-3 pl-2 whitespace-nowrap text-ink/60" aria-live="polite">
                <span className="min-w-0 truncate">
                  {status?.phase ?? "Updating"}
                  {status?.message ? ` · ${shortName(status.message)}` : ""}
                </span>
                <span className="shrink-0">· {pct}%</span>
              </span>
            </div>
          </motion.div>
        )}
        {!running && note && (
          <motion.div key="note" initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="mx-auto flex max-w-2xl justify-end px-4 pt-1.5 sm:px-5">
            <span className="eyebrow d-shape max-w-full truncate bg-ink py-1 pr-3.5 pl-2.5 whitespace-nowrap text-sheet" aria-live="polite">
              {note}
            </span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** "Diligent4/flingoos-ambient" reads as "flingoos-ambient": the organisation adds length, not meaning. */
function shortName(name: string) {
  return /^[\w.-]+\/[\w.-]+$/.test(name) ? name.slice(name.indexOf("/") + 1) : name;
}
