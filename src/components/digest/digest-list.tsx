"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { EyeOff, Send, Undo2 } from "lucide-react";
import { SuggestionCard, type SwipeKind } from "@/components/digest/suggestion-card";
import { keepPrivateAction, shareNowAction } from "@/app/actions";
import type { SuggestionDTO } from "@/lib/dto";
import { cn } from "@/lib/utils";

/** How long a swipe can be taken back before it is sent. */
const UNDO_MS = 5000;
/**
 * Progress over time for a rock dropped onto the floor: it speeds up as it falls, lands hard, then makes
 * two small, quick bounces. FALL is the share of the time spent falling; BOUNCES are [height, share of time].
 */
const FALL = 0.62;
const BOUNCES: [number, number][] = [
  [0.035, 0.24],
  [0.008, 0.14],
];
function rockFall(t: number) {
  if (t < FALL) return (t / FALL) ** 2;
  let start = FALL;
  for (const [height, span] of BOUNCES) {
    if (t < start + span) {
      const u = (t - start) / span;
      return 1 - height * 4 * u * (1 - u);
    }
    start += span;
  }
  return 1;
}
/** The cards below a swiped one drop up into its place like a rock onto the ceiling. */
const SETTLE = { type: "tween", duration: 0.42, ease: rockFall } as const;

type Held = { id: string; kind: SwipeKind; revision: number };

/**
 * The digest's cards. A swiped card leaves the list at once and the rest close the gap; the swipe waits
 * UNDO_MS in a toast before it reaches the server, so it can be taken back.
 */
export function DigestList({ pending, children }: { pending: SuggestionDTO[]; children?: React.ReactNode }) {
  // Swiped away and not back: still held, or sent and waiting for the page to drop it.
  const [gone, setGone] = useState<Set<string>>(() => new Set());
  const [held, setHeld] = useState<Held | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // A card brought back by Undo or a failure slides in from the side it left by.
  const [returning, setReturning] = useState<Record<string, SwipeKind>>({});
  const heldRef = useRef<Held | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const bringBack = useCallback((id: string, kind: SwipeKind, error?: string) => {
    setGone((g) => {
      const next = new Set(g);
      next.delete(id);
      return next;
    });
    setReturning((r) => ({ ...r, [id]: kind }));
    setErrors((e) => {
      const next = { ...e };
      if (error) next[id] = error;
      else delete next[id];
      return next;
    });
  }, []);

  /** Sends the held swipe now. */
  const commit = useCallback(() => {
    const h = heldRef.current;
    if (!h) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    heldRef.current = null;
    setHeld(null);
    const sent = h.kind === "share" ? shareNowAction(h.id, h.revision) : keepPrivateAction(h.id);
    void sent.then((res) => !res.ok && bringBack(h.id, h.kind, res.error));
  }, [bringBack]);

  const onSwipe = (s: SuggestionDTO, kind: SwipeKind, revision: number) => {
    // A second swipe while one is held sends the first: only the latest can be undone.
    commit();
    const h = { id: s.id, kind, revision };
    heldRef.current = h;
    setHeld(h);
    setGone((g) => new Set(g).add(s.id));
    timer.current = setTimeout(commit, UNDO_MS);
  };

  const undo = () => {
    const h = heldRef.current;
    if (!h) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    heldRef.current = null;
    setHeld(null);
    bringBack(h.id, h.kind);
  };

  // Leaving the page sends a held swipe at once, so it is never lost.
  useEffect(() => {
    const onHide = () => document.visibilityState === "hidden" && commit();
    window.addEventListener("pagehide", commit);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", commit);
      document.removeEventListener("visibilitychange", onHide);
      commit();
    };
  }, [commit]);

  const shown = pending.filter((s) => !gone.has(s.id));

  return (
    <>
      <div className="flex flex-col gap-6">
        <AnimatePresence initial={false} mode="popLayout">
          {shown.map((s) => (
            <motion.div key={`${s.id}-${s.revision}`} layout="position" transition={{ layout: SETTLE }} exit={{ opacity: 0, transition: { duration: 0 } }}>
              <SuggestionCard
                suggestion={s}
                onSwipe={(kind, revision) => onSwipe(s, kind, revision)}
                enterFrom={returning[s.id]}
                initialError={errors[s.id]}
              />
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
      {children && (
        <motion.div layout="position" transition={{ layout: SETTLE }}>
          {children}
        </motion.div>
      )}
      <AnimatePresence>
        {held && (
          <motion.div
            key={held.id}
            initial={{ y: 24, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 24, opacity: 0, transition: { duration: 0.15 } }}
            transition={{ type: "spring", duration: 0.35, bounce: 0.25 }}
            role="status"
            className={cn(
              "d-shape fixed inset-x-4 bottom-[max(1rem,env(safe-area-inset-bottom))] z-40 mx-auto flex max-w-md items-center gap-3 overflow-hidden py-3 pr-6 pl-4 text-[15px] shadow-lg",
              held.kind === "share" ? "bg-indigo text-white" : "bg-ink text-sheet",
            )}
          >
            {held.kind === "share" ? <Send className="size-4 shrink-0" /> : <EyeOff className="size-4 shrink-0" />}
            <span className="min-w-0 flex-1 truncate">{held.kind === "share" ? "Sharing" : "Kept private"}</span>
            <button type="button" onClick={undo} className="eyebrow inline-flex shrink-0 items-center gap-1 underline underline-offset-4">
              <Undo2 className="size-3.5" /> Undo
            </button>
            <motion.span
              aria-hidden
              initial={{ scaleX: 1 }}
              animate={{ scaleX: 0 }}
              transition={{ duration: UNDO_MS / 1000, ease: "linear" }}
              className="absolute inset-x-0 bottom-0 h-[3px] origin-left bg-current opacity-40"
            />
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
