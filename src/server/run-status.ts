import { db } from "@/lib/db";
import { requireWorkspaceId } from "@/lib/tenant";
import type { Prisma } from "@/generated/prisma/client";

const NAME = "update";
/** A run that hasn't reported progress for this long is treated as dead. */
const STALE_MS = 10 * 60 * 1000;

export interface RunStatusView {
  state: "idle" | "running" | "done" | "failed";
  phase: string | null;
  progress: number;
  message: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

/**
 * What an update produced, in words that match what people will see: stories
 * that went straight to the feed, and stories that wait for someone to review
 * them first (in their owner's Digest, or a review window before publishing).
 * Counting both as "new updates" promised posts the feed didn't show.
 */
export function updateSummary(counts: { posted: number; waiting: number }) {
  const { posted, waiting } = counts;
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  if (posted === 0 && waiting === 0) return "Up to date. Nothing new worth sharing.";
  const parts: string[] = [];
  if (posted > 0) parts.push(plural(posted, "new post", "new posts"));
  if (waiting > 0) parts.push(posted > 0 ? `${waiting} waiting for review` : plural(waiting, "story waiting for review", "stories waiting for review"));
  return parts.join(" · ");
}

/** Whether an update (scheduled or manual) is running in this workspace right now. */
export async function updateRunning(): Promise<boolean> {
  const row = await db.runStatus.findFirst({ where: { name: NAME, state: "running", updatedAt: { gte: new Date(Date.now() - STALE_MS) } }, select: { name: true } });
  return row !== null;
}

/** Claims the run slot. Returns false if another update (scheduled or manual) is already running. */
export async function claimRun(startedById: string | null): Promise<boolean> {
  const now = new Date();
  const stale = new Date(now.getTime() - STALE_MS);
  const workspaceId = await requireWorkspaceId("claimRun");
  const rows = await db.$queryRaw<{ name: string }[]>`
    INSERT INTO "RunStatus" ("workspaceId", name, state, phase, progress, message, "startedAt", "finishedAt", "startedById", "updatedAt")
    VALUES (${workspaceId}, ${NAME}, 'running', 'Starting', 0, NULL, ${now}, NULL, ${startedById}, ${now})
    ON CONFLICT ("workspaceId", name) DO UPDATE SET
      state = 'running', phase = 'Starting', progress = 0, message = NULL,
      "startedAt" = ${now}, "finishedAt" = NULL, "startedById" = ${startedById}, report = NULL, "updatedAt" = ${now}
    WHERE "RunStatus".state <> 'running' OR "RunStatus"."updatedAt" < ${stale}
    RETURNING name`;
  return rows.length > 0;
}

/** Writes progress, at most a few times a second. */
export function progressReporter() {
  let lastWrite = 0;
  let lastPhase = "";
  return async (phase: string, progress: number, message?: string) => {
    const now = Date.now();
    if (phase === lastPhase && now - lastWrite < 600) return;
    lastWrite = now;
    lastPhase = phase;
    await db.runStatus.updateMany({
      where: { name: NAME },
      data: { phase, progress: Math.max(0, Math.min(1, progress)), message: message ?? null },
    });
  };
}

export async function finishRun(report: Record<string, unknown>, message: string) {
  await db.runStatus.updateMany({
    where: { name: NAME },
    data: { state: "done", phase: "Done", progress: 1, message, finishedAt: new Date(), report: report as Prisma.InputJsonValue },
  });
}

export async function failRun(err: unknown) {
  await db.runStatus.updateMany({
    where: { name: NAME },
    data: { state: "failed", phase: "Failed", message: (err instanceof Error ? err.message : String(err)).slice(0, 300), finishedAt: new Date() },
  });
}

export async function getRunStatus(): Promise<RunStatusView> {
  const row = await db.runStatus.findFirst({ where: { name: NAME } });
  if (!row) return { state: "idle", phase: null, progress: 0, message: null, startedAt: null, finishedAt: null };
  const stale = row.state === "running" && Date.now() - row.updatedAt.getTime() > STALE_MS;
  return {
    state: stale ? "failed" : (row.state as RunStatusView["state"]),
    phase: stale ? "Stopped" : row.phase,
    progress: row.progress,
    message: stale ? "The last update stopped responding." : row.message,
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}
