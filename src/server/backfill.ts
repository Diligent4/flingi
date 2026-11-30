import { db } from "@/lib/db";
import { requireWorkspaceId } from "@/lib/tenant";
import type { Prisma } from "@/generated/prisma/client";
import { connectors, mayReadSource } from "./connectors";
import { usesEnvCredentials } from "./workspaces";
import { activeArchives } from "./blackbox";
import { ingestEvents } from "./pipeline/ingest";

/**
 * Black Box backfill: "fill in the last N days".
 *
 * A vault only holds what Flingi read after its owner switched the Black Box on, and each source's first
 * sync only looked back a few days. A backfill re-reads a person's Black Box sources over past days, for
 * the vaults alone:
 *
 * - Records new to Flingi are stored already settled (IGNORED, BACKFILL_NOTE); records Flingi has are left
 *   exactly as they are. Nothing is drafted, published or notified (pipeline/ingest.ts, backfill mode).
 * - Source cursors are never read or moved: connectors read an explicit window (Connector.readWindow).
 * - The vault outbox keeps one row per person, record and payload hash, so nothing is sent twice.
 * - Each source is read only up to an hour before its own last sync. Anything later is its next sync's to
 *   read, so a backfill can't settle a record before the story pipeline has seen it.
 * - Push-only sources (Read.ai) have nothing to read back and are listed as "can't be filled in".
 *
 * The work is a job per person, done one (day, source) at a time by the cron runner within a time budget,
 * newest day first. Days are UTC days, which keeps Slack DM records (one per conversation per UTC day) whole.
 */

export const DEFAULT_DAYS = 14;
export const MAX_DAYS = 30;
const DAY_MS = 24 * 3600 * 1000;
/** The longest one (day, source) read may take before it's given up on (counted as failed, nothing stored). */
export const UNIT_MS = 90_000;
/** Longer than any invocation, so a live job is never picked up twice. */
const LEASE_MS = 6 * 60 * 1000;
/** Records newer than a source's last sync, less this, are left to that source's own next sync. */
export const SYNC_MARGIN_MS = 60 * 60 * 1000;

export type BackfillSkip = { name: string; reason: string };

/**
 * How far a source's own syncs have read, from its cursor: GitHub `since` (ISO), Gmail `after` (seconds),
 * Calendar, HubSpot, Linear and Jira `since` (milliseconds), Slack `lastRun` (ISO). Null before its first sync.
 */
export function readUpTo(cursor: unknown): Date | null {
  if (!cursor || typeof cursor !== "object") return null;
  const c = cursor as Record<string, unknown>;
  const raw = c.since ?? c.lastRun ?? (typeof c.after === "number" ? c.after * 1000 : undefined);
  const at = typeof raw === "number" ? raw : typeof raw === "string" ? Date.parse(raw) : NaN;
  return Number.isFinite(at) ? new Date(at) : null;
}

/** Midnight UTC at the end of today: the newest day is today. */
export function windowEndFor(now: Date) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}

/** Day i of a job, 0 being the newest. */
export function dayWindow(job: { windowEnd: Date }, i: number) {
  const until = new Date(job.windowEnd.getTime() - i * DAY_MS);
  return { since: new Date(until.getTime() - DAY_MS), until };
}

const sourceWhere = {
  enabled: true,
  policy: { not: "EXCLUDED" as const },
  blackBox: true,
  connection: { status: "ACTIVE" as const, isDemo: false },
};

/** Which of a person's sources a backfill would read, and which it leaves out and why. */
export async function planBackfill(user: { id: string; role: string }, includeCompany: boolean) {
  const archive = await db.blackBoxArchive.findUnique({ where: { userId: user.id }, select: { excludedProviders: true } });
  const sources = await db.source.findMany({
    where: {
      ...sourceWhere,
      OR: [{ accessDomain: `user:${user.id}`, connection: { userId: user.id } }, ...(includeCompany && user.role === "ADMIN" ? [{ connection: { userId: null } }] : [])],
    },
    include: { connection: { select: { userId: true } } },
    orderBy: [{ provider: "asc" }, { name: "asc" }],
  });
  const read: string[] = [];
  const skipped: BackfillSkip[] = [];
  const envCredentials = await usesEnvCredentials();
  for (const s of sources) {
    const connector = connectors[s.provider];
    const personal = s.accessDomain.startsWith("user:");
    if (!connector || !connector.configured() || !mayReadSource(s, envCredentials)) skipped.push({ name: s.name, reason: "not set up on this server" });
    else if (!connector.readWindow) skipped.push({ name: s.name, reason: "can't be filled in: it sends records as they happen" });
    else if (personal && archive?.excludedProviders.includes(s.provider)) skipped.push({ name: s.name, reason: "switched off in your Black Box" });
    else if (!readUpTo(s.syncCursor)) skipped.push({ name: s.name, reason: "not read yet" });
    else read.push(s.id);
  }
  return { sourceIds: read, skipped };
}

export class BackfillError extends Error {}

/** Starts a backfill for this person. One runs at a time per person. */
export async function startBackfill(user: { id: string; role: string }, opts: { days: number; includeCompany: boolean }, now = new Date()) {
  if (opts.includeCompany && user.role !== "ADMIN") throw new BackfillError("Only administrators can fill in company sources");
  if (!(await activeArchives()).some((a) => a.userId === user.id)) throw new BackfillError("Switch your Black Box on first");
  const days = Math.min(MAX_DAYS, Math.max(1, Math.floor(opts.days)));
  const { sourceIds, skipped } = await planBackfill(user, opts.includeCompany);
  if (sourceIds.length === 0) return { started: false as const, skipped };

  const data = {
    status: "running",
    days,
    windowEnd: windowEndFor(now),
    includeCompany: opts.includeCompany,
    sourceIds,
    skipped: skipped as Prisma.InputJsonValue,
    daysDone: 0,
    doneSourceIds: [],
    records: 0,
    created: 0,
    failed: 0,
    truncated: 0,
    lastError: null,
    leaseUntil: null,
    startedAt: now,
    finishedAt: null,
  };
  const existing = await db.blackBoxBackfill.findUnique({ where: { userId: user.id }, select: { id: true } });
  if (existing) {
    const res = await db.blackBoxBackfill.updateMany({ where: { userId: user.id, status: { not: "running" } }, data });
    if (res.count === 0) throw new BackfillError("Already filling in");
  } else {
    try {
      await db.blackBoxBackfill.create({ data: { userId: user.id, ...data } });
    } catch (err) {
      if ((err as { code?: string }).code === "P2002") throw new BackfillError("Already filling in");
      throw err;
    }
  }
  await db.auditEvent.create({
    data: { actorId: user.id, action: "blackbox.backfill.started", data: { days, includeCompany: opts.includeCompany, sources: sourceIds.length, skipped: skipped.map((s) => s.name) } },
  });
  return { started: true as const, skipped };
}

/** Stops this person's running backfill. What it already queued stays queued. */
export async function cancelBackfill(userId: string) {
  const res = await db.blackBoxBackfill.updateMany({ where: { userId, status: "running" }, data: { status: "cancelled", finishedAt: new Date(), leaseUntil: null } });
  if (res.count) await db.auditEvent.create({ data: { actorId: userId, action: "blackbox.backfill.cancelled" } });
  return res.count > 0;
}

/** This person's latest backfill, for the Black Box drawer. */
export async function backfillStatus(userId: string) {
  const job = await db.blackBoxBackfill.findUnique({ where: { userId } });
  if (!job) return null;
  return {
    status: job.status as "running" | "done" | "cancelled" | "stopped",
    days: job.days,
    daysDone: job.daysDone,
    records: job.records,
    failed: job.failed,
    truncated: job.truncated,
    includeCompany: job.includeCompany,
    skipped: (job.skipped as BackfillSkip[] | null) ?? [],
    lastError: job.lastError,
  };
}

type UnitResult = { records: number; created: number; truncated: boolean; error: string | null };

class TooLong extends Error {}

/** The read, or TooLong after `ms`. A read that loses keeps running until the invocation ends, but nothing it returns is stored. */
function within<T>(read: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TooLong(`took longer than ${Math.round(ms / 1000)} seconds`)), ms);
  });
  return Promise.race([read, late]).finally(() => clearTimeout(timer));
}

/** Reads one source over one day for the vaults. */
async function fillUnit(sourceId: string, window: { since: Date; until: Date }, who: { userId: string; isAdmin: boolean }, unitMs: number): Promise<UnitResult> {
  const none = { records: 0, created: 0, truncated: false, error: null };
  const source = await db.source.findFirst({ where: { id: sourceId, ...sourceWhere }, include: { connection: true } });
  // Switched off, paused or disconnected since the backfill started: nothing to read.
  if (!source) return none;
  if (source.accessDomain.startsWith("user:") ? source.accessDomain !== `user:${who.userId}` : !who.isAdmin) return none;
  const connector = connectors[source.provider];
  const upTo = readUpTo(source.syncCursor);
  if (!connector?.readWindow || !connector.configured() || !upTo) return none;
  if (!mayReadSource(source, await usesEnvCredentials())) return none;
  const limit = upTo.getTime() - SYNC_MARGIN_MS;
  const until = Math.min(window.until.getTime(), limit);
  if (until <= window.since.getTime()) return none;
  try {
    const { events, truncated } = await within(connector.readWindow(source, { since: window.since, until: new Date(until) }), unitMs);
    const kept = events.filter((e) => e.occurredAt.getTime() < limit);
    const res = await ingestEvents(source, kept, { backfill: true });
    // A record can come back on more than one day (a thread active on several, a meeting across midnight):
    // it's counted on the day it's dated, so each counts once.
    const dated = kept.filter((e) => e.occurredAt >= window.since && e.occurredAt < window.until).length;
    return { records: dated, created: res.created, truncated: Boolean(truncated), error: null };
  } catch (err) {
    return { ...none, error: `${source.name}: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300) };
  }
}

export interface BackfillReport {
  units: number;
  records: number;
  finished: number;
}

/**
 * Works on running backfills in the current workspace, one (day, source) at a time, saving progress after
 * each so the next cron invocation carries on where this one stopped. A piece starts only if `unitMs` (its
 * longest allowed read) still fits before the deadline, so the whole call ends by then.
 */
export async function processBackfills(opts: { deadline: number; unitMs?: number }): Promise<BackfillReport> {
  const unitMs = opts.unitMs ?? UNIT_MS;
  const report: BackfillReport = { units: 0, records: 0, finished: 0 };
  const workspaceId = await requireWorkspaceId("Black Box backfill");
  const unleased = () => ({ OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }] });
  const jobs = await db.blackBoxBackfill.findMany({ where: { status: "running", user: { workspaceId }, ...unleased() }, orderBy: { updatedAt: "asc" }, select: { id: true, startedAt: true } });
  for (const { id, startedAt } of jobs) {
    if (Date.now() + unitMs > opts.deadline) break;
    // A run is its row as started at `startedAt`: the row is reused by the person's next run, and nothing
    // from a cancelled run may land in a new one.
    const run = { id, startedAt };
    const claimed = await db.blackBoxBackfill.updateMany({ where: { ...run, status: "running", ...unleased() }, data: { leaseUntil: new Date(Date.now() + LEASE_MS) } });
    if (claimed.count === 0) continue;
    try {
      await runJob(run, opts.deadline, unitMs, report);
    } finally {
      await db.blackBoxBackfill.updateMany({ where: run, data: { leaseUntil: null } });
    }
  }
  return report;
}

async function runJob(run: { id: string; startedAt: Date }, deadline: number, unitMs: number, report: BackfillReport) {
  const running = { ...run, status: "running" };
  const found = await db.blackBoxBackfill.findFirst({ where: running, include: { user: { select: { id: true, role: true } } } });
  if (!found) return;
  let job = found;
  // Only while the person's Black Box is on and they may keep one.
  if (!(await activeArchives()).some((a) => a.userId === job.userId)) {
    await db.blackBoxBackfill.updateMany({ where: running, data: { status: "stopped", lastError: "Your Black Box was switched off", finishedAt: new Date() } });
    return;
  }
  const who = { userId: job.userId, isAdmin: job.user.role === "ADMIN" };
  while (job.daysDone < job.days) {
    const window = dayWindow(job, job.daysDone);
    for (const sourceId of job.sourceIds) {
      if (job.doneSourceIds.includes(sourceId)) continue;
      if (Date.now() + unitMs > deadline) return;
      // Cancelled from Settings (or restarted) while this was running.
      if ((await db.blackBoxBackfill.count({ where: running })) === 0) return;
      const r = await fillUnit(sourceId, window, who, unitMs);
      report.units++;
      report.records += r.records;
      await db.blackBoxBackfill.updateMany({
        where: running,
        data: {
          doneSourceIds: { push: sourceId },
          records: { increment: r.records },
          created: { increment: r.created },
          ...(r.truncated ? { truncated: { increment: 1 } } : {}),
          ...(r.error ? { failed: { increment: 1 }, lastError: r.error } : {}),
        },
      });
      job = { ...job, doneSourceIds: [...job.doneSourceIds, sourceId] };
    }
    const next = await db.blackBoxBackfill.updateMany({ where: running, data: { daysDone: { increment: 1 }, doneSourceIds: [] } });
    if (next.count === 0) return;
    job = { ...job, daysDone: job.daysDone + 1, doneSourceIds: [] };
  }
  const done = await db.blackBoxBackfill.updateMany({ where: running, data: { status: "done", finishedAt: new Date() } });
  report.finished += done.count;
}
