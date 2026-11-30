"use client";

import { useSyncExternalStore } from "react";

export interface UpdateStatus {
  state: "idle" | "running" | "done" | "failed";
  phase: string | null;
  progress: number;
  message: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

/**
 * One shared view of the update's progress for the whole page. Polls quickly
 * while an update runs (manual or scheduled) and slowly otherwise.
 */
let status: UpdateStatus | null = null;
let error: string | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let started = false;
const listeners = new Set<() => void>();
const finishListeners = new Set<(s: UpdateStatus) => void>();

const emit = () => listeners.forEach((l) => l());

async function poll() {
  try {
    const res = await fetch("/api/update", { cache: "no-store" });
    if (res.ok) {
      const next = (await res.json()) as UpdateStatus;
      const wasRunning = status?.state === "running";
      status = next;
      if (wasRunning && next.state !== "running") finishListeners.forEach((l) => l(next));
      emit();
    }
  } catch {
    // Network hiccup: try again on the next tick.
  }
  schedule();
}

function schedule() {
  if (timer) clearTimeout(timer);
  const running = status?.state === "running";
  timer = setTimeout(poll, running ? 1500 : 30_000);
}

function ensureStarted(initial?: UpdateStatus) {
  if (started) return;
  started = true;
  if (initial) {
    status = initial;
    schedule();
  } else {
    void poll();
  }
}

export async function startUpdate() {
  error = null;
  const res = await fetch("/api/update", { method: "POST" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 409) {
    error = body.error ?? "Couldn't start the update";
  } else {
    status = { ...(status ?? { startedAt: null, finishedAt: null, message: null }), ...body, state: "running" } as UpdateStatus;
  }
  emit();
  schedule();
}

export function onUpdateFinished(fn: (s: UpdateStatus) => void) {
  finishListeners.add(fn);
  return () => {
    finishListeners.delete(fn);
  };
}

export function useUpdateStatus(initial?: UpdateStatus) {
  ensureStarted(initial);
  const snapshot = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => status,
    () => initial ?? null,
  );
  return { status: snapshot ?? initial ?? null, error };
}
