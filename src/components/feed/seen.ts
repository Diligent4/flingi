"use client";

import { useEffect, type RefObject } from "react";
import { markSeenAction } from "@/app/actions";

/** A post counts as seen after being on screen this long... */
const DWELL_MS = 1500;
/** ...with at least this much of it visible, or this much of the screen filled by it (tall posts). */
const VISIBLE_SHARE = 0.5;

const queued = new Set<string>();
const sent = new Set<string>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<(count: number) => void>();

/**
 * Called with how many posts were just marked seen, so the Feed tab's count
 * (rendered once by the layout, which doesn't re-render as you read) can keep up.
 */
export function onMarkedSeen(listener: (count: number) => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function flush() {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  const ids = [...queued];
  queued.clear();
  if (ids.length === 0) return;
  ids.forEach((id) => sent.add(id));
  void markSeenAction(ids).then((res) => {
    if (!res.ok) ids.forEach((id) => sent.delete(id)); // try again next time it's on screen
    else listeners.forEach((l) => l(ids.length));
  });
}

function enqueue(postId: string) {
  if (sent.has(postId)) return;
  queued.add(postId);
  if (!flushTimer) flushTimer = setTimeout(flush, 1000);
}

/** Marks a post seen right away (opened in stories), through the same queue so it's only counted once. */
export function markSeenNow(postId: string) {
  enqueue(postId);
  flush();
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush();
  });
}

/**
 * Marks a post as seen once it has been readable on screen for a moment.
 * Scrolling past quickly doesn't count. Does nothing when `active` is false.
 */
export function useMarkSeen(ref: RefObject<HTMLElement | null>, postId: string, active: boolean) {
  useEffect(() => {
    const el = ref.current;
    if (!active || !el || typeof IntersectionObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const stop = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    const observer = new IntersectionObserver(
      ([entry]) => {
        const readable =
          entry.isIntersecting && (entry.intersectionRatio >= VISIBLE_SHARE || entry.intersectionRect.height >= window.innerHeight * VISIBLE_SHARE);
        if (readable && !timer && document.visibilityState === "visible") {
          timer = setTimeout(() => {
            enqueue(postId);
            observer.disconnect();
          }, DWELL_MS);
        } else if (!readable) stop();
      },
      { threshold: [0, 0.25, 0.5, 0.75, 1] },
    );
    observer.observe(el);
    return () => {
      stop();
      observer.disconnect();
    };
  }, [ref, postId, active]);
}
