import { db } from "@/lib/db";
import { setting } from "@/lib/setting";
import { canBatch, ModelAccountError, type BatchStep, type BatchStepResult, type BatchStoryModel, type StoryModel } from "@/server/ai/model";
import { StoryWire, type StoryOutput } from "@/server/ai/schemas";
import { getVoice, type Voice } from "@/server/voice";
import type { Prisma, StoryJob } from "@/generated/prisma/client";
import { completeStory, storyRequest } from "./generate";
import {
  acquireLease,
  clusterKeyFor,
  finishCluster,
  markFailed,
  prepareCluster,
  releaseLease,
  type EventWithSource,
  type Outcome,
  type PipelineReport,
} from "./process";

/**
 * Story writing through the Message Batches API, which charges half for every token.
 *
 * A scheduled run sends each story's draft off in one batch instead of writing it on the spot
 * (queueStories). Later runs, and the publish cron every 15 minutes, collect what's back
 * (advanceStoryJobs): a draft is sent on for its fact-check in the next batch, and a checked
 * draft is finished exactly as a story written directly would be, rewriting once if the check
 * found unsupported statements. The rewrite runs directly, at full price, rather than adding two
 * more round trips. A step the batch couldn't do (an error, a refusal, an expired batch) also
 * runs directly, where the model has its refusal fallback.
 *
 * While a story is out its records are WRITING, so later runs leave them alone; they go back
 * to PENDING if it can't be finished. Nothing about a story is stored but record ids and the
 * draft: records are read again at each step, and the story is decided on the rules, sources
 * and coverage at the time it's finished, not when it was sent.
 */

/** Whether scheduled runs batch with this model: it has to support it, and FLINGI_BATCH=false turns it off. */
export function batchingEnabled(model: StoryModel): model is BatchStoryModel {
  return canBatch(model) && setting("BATCH") !== "false";
}

type Stage = "write" | "check";
/** Custom ids are the job and the step ("-write" or "-verify"), which is how a result is read back. */
const stepId = (jobId: string, stage: Stage) => `${jobId}-${stage === "write" ? "write" : "verify"}`;

/** A job that couldn't be sent for this long is done directly instead of waiting for another try. */
const RESEND_LIMIT_MS = 60 * 60 * 1000;
/** A job this new without a batch may still be on its way out from the run that queued it: left alone. */
const SENDING_GRACE_MS = 5 * 60 * 1000;
/** A batch that still can't be read this long after it was sent is given up on (batches end within 24 hours). */
const UNREADABLE_LIMIT_MS = 26 * 60 * 60 * 1000;

type Work = { partition: string; cluster: EventWithSource[]; theme?: string };

/**
 * Sends the drafts for these stories off in one batch. Returns the stories that should be
 * written directly instead: all of them if the batch couldn't be sent.
 */
export async function queueStories(model: BatchStoryModel, work: Work[], names: Map<string, string>, voice: Voice, report: PipelineReport): Promise<Work[]> {
  const steps: BatchStep[] = [];
  const queued: Array<{ job: StoryJob; work: Work }> = [];
  // Mail held back only for stories in this same batch. If the batch can't be sent, it's written
  // directly after them, and they cover it as usual. Mail that also shares a thread with a story
  // from an earlier batch, still out, keeps waiting for that one.
  const heldForThisBatch: Work[] = [];
  const thisBatch = new Set<string>();
  for (const w of work) {
    // Mail already out in another story waits for it, so that story covers what they share
    // (shared-mail.ts), as it would if they were written one after the other.
    const messageIds = w.cluster.flatMap((e) => e.messageIds);
    const outWith = messageIds.length
      ? await db.sourceEvent.findMany({ where: { status: "WRITING", messageIds: { hasSome: messageIds } }, select: { id: true } })
      : [];
    if (outWith.length) {
      report.waiting = (report.waiting ?? 0) + w.cluster.length;
      if (outWith.every((e) => thisBatch.has(e.id))) heldForThisBatch.push(w);
      continue;
    }
    try {
      const prepared = await prepareCluster(w.cluster, w.partition, names, voice, w.theme);
      if (typeof prepared === "string") {
        count(report, prepared);
        continue;
      }
      // The job and its records' status change together, so collection never sees one without the other.
      // A job left over from an attempt that gave its records back is replaced.
      const job = await db.$transaction(async (tx) => {
        await tx.storyJob.deleteMany({ where: { clusterKey: prepared.clusterKey } });
        const created = await tx.storyJob.create({
          data: { clusterKey: prepared.clusterKey, partition: w.partition, eventIds: prepared.eventIds, theme: w.theme, stage: "write" },
        });
        await tx.sourceEvent.updateMany({ where: { id: { in: prepared.eventIds } }, data: { status: "WRITING" } });
        return created;
      });
      steps.push({ customId: stepId(job.id, "write"), kind: "write", req: storyRequest(prepared.events, prepared.related, undefined, voice, prepared.extra) });
      queued.push({ job, work: w });
      prepared.eventIds.forEach((id) => thisBatch.add(id));
    } catch (err) {
      if (err instanceof ModelAccountError) throw err;
      await markFailed(w.cluster, err);
      report.failed += w.cluster.length;
    }
  }
  if (steps.length === 0) return [];
  try {
    const batchId = await model.submitBatch(steps);
    await db.storyJob.updateMany({ where: { id: { in: queued.map((q) => q.job.id) } }, data: { batchId } });
    report.queued = (report.queued ?? 0) + steps.length;
    return [];
  } catch (err) {
    if (err instanceof ModelAccountError) throw err;
    console.error("queueStories: couldn't send the batch, writing directly", err);
    await giveBack(queued.map((q) => q.job));
    report.waiting = Math.max(0, (report.waiting ?? 0) - heldForThisBatch.reduce((n, w) => n + w.cluster.length, 0)) || undefined;
    // In the original order, so the first copy of a thread is written before the ones it covers.
    const direct = new Set<Work>([...queued.map((q) => q.work), ...heldForThisBatch]);
    return work.filter((w) => direct.has(w));
  }
}

export interface BatchReport {
  /** Stories finished (decided and stored) this time. */
  finished: number;
  published: number;
  scheduled: number;
  needsApproval: number;
  rejected: number;
  covered: number;
  failed: number;
  /** Fact-checks sent on in a new batch. */
  sent: number;
  /** Stories whose batch is still running. */
  waiting: number;
  skipped?: string;
}

/** Collects finished batches and moves each story on a step. Safe to run from several crons: a lease keeps it to one at a time. */
export async function advanceStoryJobs(opts: { model: StoryModel; deadline: number; now?: Date }): Promise<BatchReport | null> {
  const { model } = opts;
  // Collected even if batching has since been turned off, so nothing already sent is lost.
  if (!canBatch(model)) return null;
  if ((await db.storyJob.count()) === 0 && (await db.sourceEvent.count({ where: { status: "WRITING" } })) === 0) return null;
  const report: BatchReport = { finished: 0, published: 0, scheduled: 0, needsApproval: 0, rejected: 0, covered: 0, failed: 0, sent: 0, waiting: 0 };
  const holder = await acquireLease("story-batches", 10 * 60 * 1000);
  if (!holder) return { ...report, skipped: "Another run is collecting batches" };
  try {
    // Records left WRITING with no job (a crash between steps) go back in the queue. Read before the
    // jobs, so a job queued in between, whose records were still PENDING then, isn't touched.
    const writing = await db.sourceEvent.findMany({ where: { status: "WRITING" }, select: { id: true } });
    const jobs = await db.storyJob.findMany({ orderBy: { createdAt: "asc" } });
    const held = new Set(jobs.flatMap((j) => j.eventIds));
    const orphans = writing.map((e) => e.id).filter((id) => !held.has(id));
    if (orphans.length) await db.sourceEvent.updateMany({ where: { id: { in: orphans }, status: "WRITING" }, data: { status: "PENDING" } });

    const users = await db.user.findMany({ select: { id: true, name: true } });
    const ctx: Ctx = { model, names: new Map(users.map((u) => [u.id, u.name])), voice: await getVoice(), now: opts.now ?? new Date(), report, next: [] };

    const byBatch = new Map<string | null, StoryJob[]>();
    for (const j of jobs) byBatch.set(j.batchId, [...(byBatch.get(j.batchId) ?? []), j]);
    for (const [batchId, group] of byBatch) {
      if (Date.now() > opts.deadline) break;
      let results: Map<string, BatchStepResult> | null = null;
      if (batchId) {
        try {
          results = await model.batchResults(batchId);
        } catch (err) {
          if (err instanceof ModelAccountError) throw err;
          // Most likely the API is briefly down: wait, so results already paid for aren't redone at full
          // price. Only a batch that has stayed unreadable past the longest a batch can run is given up on.
          console.error(`advanceStoryJobs: couldn't read batch ${batchId}`, err);
          const sentAt = Math.min(...group.map((j) => j.updatedAt.getTime()));
          results = Date.now() - sentAt > UNREADABLE_LIMIT_MS ? new Map() : null;
        }
        if (results === null) {
          report.waiting += group.length;
          continue;
        }
      }
      for (const job of group) {
        if (Date.now() > opts.deadline) break; // the rest are read again next time
        // Never sent and only just queued: the run that queued it may still be sending it.
        if (!batchId && Date.now() - job.updatedAt.getTime() < SENDING_GRACE_MS) {
          report.waiting++;
          continue;
        }
        const result = batchId ? (results!.get(stepId(job.id, job.stage as Stage)) ?? { ok: false as const, error: "No result for this story" }) : null;
        if (result) model.chargeBatch?.(result);
        await advanceJob(job, result, ctx);
      }
    }

    if (ctx.next.length) {
      try {
        const batchId = await model.submitBatch(ctx.next.map((n) => n.step));
        await db.storyJob.updateMany({ where: { id: { in: ctx.next.map((n) => n.jobId) } }, data: { batchId } });
        report.sent += ctx.next.length;
      } catch (err) {
        if (err instanceof ModelAccountError) throw err;
        // Left unsent: tried again next time, and done directly if it still can't be sent.
        console.error("advanceStoryJobs: couldn't send the fact-checks", err);
      }
    }
    return report;
  } catch (err) {
    if (err instanceof ModelAccountError) return { ...report, skipped: err.message };
    throw err;
  } finally {
    await releaseLease("story-batches", holder);
  }
}

interface Ctx {
  model: BatchStoryModel;
  names: Map<string, string>;
  voice: Voice;
  now: Date;
  report: BatchReport;
  /** Steps to send in the next batch. */
  next: Array<{ jobId: string; step: BatchStep }>;
}

/**
 * Moves one story on. `result` is what its batch returned, or null if the step was never sent.
 */
async function advanceJob(job: StoryJob, result: BatchStepResult | null, ctx: Ctx) {
  try {
    await moveOn(job, result, ctx);
  } catch (err) {
    if (err instanceof ModelAccountError) throw err;
    // One story's problem never holds up the others: its records go back (or fail for good after
    // a few tries), as they would if it had been written directly.
    console.error(`advanceStoryJobs: story ${job.id}`, err);
    const events = await db.sourceEvent.findMany({ where: { id: { in: job.eventIds }, status: "WRITING" }, select: { id: true, attempts: true } });
    await markFailed(events, err);
    await db.storyJob.deleteMany({ where: { id: job.id } });
    ctx.report.failed += events.length;
  }
}

async function moveOn(job: StoryJob, result: BatchStepResult | null, ctx: Ctx) {
  const { model, report } = ctx;
  const cluster = await db.sourceEvent.findMany({ where: { id: { in: job.eventIds } }, include: { source: true } });
  // Records deleted, or a source switched off, while the story was out: give the records back.
  const usable = (e: EventWithSource) => e.status === "WRITING" && e.source.enabled && !e.source.archiveOnly && e.source.policy !== "EXCLUDED";
  if (cluster.length !== job.eventIds.length || !cluster.every(usable) || clusterKeyFor(job.eventIds) !== job.clusterKey) {
    await giveBack([job]);
    return;
  }
  const prepared = await prepareCluster(cluster, job.partition, ctx.names, ctx.voice, job.theme ?? undefined);
  if (typeof prepared === "string") {
    // Already written, or a teammate's story now covers it.
    await db.storyJob.delete({ where: { id: job.id } });
    count(report, prepared);
    report.finished++;
    return;
  }
  const { events, related, privateText, voice, extra } = prepared;
  const draft = job.draft ? StoryWire.parse(job.draft) : null;
  const verifyStep = (story: StoryOutput): BatchStep => ({ customId: stepId(job.id, "check"), kind: "verify", events, story, voice, rules: extra.rules });

  // Never sent: send it now, unless it has failed to go for a while.
  if (!result && Date.now() - job.updatedAt.getTime() < RESEND_LIMIT_MS) {
    const step: BatchStep =
      job.stage === "check" && draft
        ? verifyStep(draft)
        : { customId: stepId(job.id, "write"), kind: "write", req: storyRequest(events, related, undefined, voice, extra) };
    ctx.next.push({ jobId: job.id, step });
    return;
  }

  if (job.stage === "write" && result?.ok && result.kind === "write") {
    await db.storyJob.update({ where: { id: job.id }, data: { stage: "check", draft: result.output as Prisma.InputJsonValue, batchId: null } });
    ctx.next.push({ jobId: job.id, step: verifyStep(result.output) });
    return;
  }

  // Everything else finishes now. Whatever the batch couldn't do is done directly.
  const story = job.stage === "check" && draft ? draft : await model.writeStory(storyRequest(events, related, undefined, voice, extra));
  const check = job.stage === "check" && draft && result?.ok && result.kind === "verify" ? result.output : await model.verifyStory(events, story, voice, extra.rules);
  const validated = await completeStory(model, events, related, privateText, undefined, voice, extra, story, check);
  const outcome = await finishCluster(prepared, validated, { model }, ctx.now);
  await db.storyJob.delete({ where: { id: job.id } });
  count(report, outcome);
  report.finished++;
}

/** Ends these jobs and puts their records back in the queue. */
async function giveBack(jobs: StoryJob[]) {
  for (const job of jobs) {
    await db.sourceEvent.updateMany({ where: { id: { in: job.eventIds }, status: "WRITING" }, data: { status: "PENDING" } });
    await db.storyJob.deleteMany({ where: { id: job.id } });
  }
}

function count(report: Pick<PipelineReport, Outcome | "stories"> | Pick<BatchReport, Outcome>, outcome: Outcome) {
  if ("stories" in report && outcome !== "covered") report.stories++;
  report[outcome]++;
}
