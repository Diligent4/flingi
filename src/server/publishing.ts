import { mentionedIds } from "@/server/people";
import { requireWorkspaceId } from "@/lib/tenant";
import { db, type Tx } from "@/lib/db";
import {
  applyPreferences,
  basePolicy,
  sensitiveRuleFlags,
  REVIEW_WINDOW_MS,
  type Policy,
  type ProviderName,
} from "@/lib/policy";
import type { Prisma, Suggestion } from "@/generated/prisma/client";
import { evidenceLabel, recordOwner } from "./evidence";
import { releaseCovered } from "./pipeline/shared-mail";
import { sanitizeDisplayContent } from "@/lib/emoji";

export class PublishError extends Error {
  constructor(
    message: string,
    public code: "not_found" | "forbidden" | "conflict" | "invalid",
  ) {
    super(message);
  }
}

type SuggestionWithSources = Prisma.SuggestionGetPayload<{
  include: { evidence: { include: { sourceEvent: { include: { source: true } } } }; owner: true };
}>;

const withSources = {
  evidence: { include: { sourceEvent: { include: { source: true } } } },
  owner: true,
} as const;

/** Locks the suggestion row for the rest of the transaction. */
async function lockSuggestion(tx: Tx, id: string): Promise<SuggestionWithSources | null> {
  const workspaceId = await requireWorkspaceId("lockSuggestion");
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Suggestion" WHERE id = ${id} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
  if (rows.length === 0) return null;
  return tx.suggestion.findUnique({ where: { id }, include: withSources });
}

/** Re-evaluates the policy from current source settings, content and owner preferences. */
export function currentPolicy(s: SuggestionWithSources) {
  const sources = uniqueSources(s);
  const providers = sources.map((x) => x.provider as ProviderName);
  const base = basePolicy(
    // A Black Box only source never publishes, whatever its policy says.
    sources.map((x) => ({ provider: x.provider as ProviderName, policy: (x.archiveOnly ? "EXCLUDED" : x.policy) as Policy, enabled: x.enabled })),
    {
      relevance: s.relevance,
      grounding: s.grounding,
      sensitivity: s.sensitivity,
      ruleFlags: s.ruleFlags,
    },
  );
  return applyPreferences(
    base,
    providers,
    s.owner && s.origin !== "system"
      ? { autoPublish: s.owner.autoPublish, autoPublishDisabledOn: s.owner.autoPublishDisabledOn as ProviderName[], activated: Boolean(s.owner.activatedAt && s.owner.welcomedAt) }
      : null,
  );
}

function uniqueSources(s: SuggestionWithSources) {
  const map = new Map<string, SuggestionWithSources["evidence"][number]["sourceEvent"]["source"]>();
  for (const e of s.evidence) map.set(e.sourceEvent.source.id, e.sourceEvent.source);
  return [...map.values()];
}

async function audit(tx: Tx, action: string, data: { actorId?: string | null; suggestionId?: string; postId?: string; data?: Prisma.InputJsonValue }) {
  await tx.auditEvent.create({ data: { action, actorId: data.actorId ?? null, suggestionId: data.suggestionId, postId: data.postId, data: data.data } });
}

/** Supersedes every outstanding job for the suggestion. */
async function cancelJobs(tx: Tx, suggestionId: string, outcome: string) {
  await tx.publishJob.updateMany({
    where: { suggestionId, status: "SCHEDULED" },
    data: { status: "CANCELED", outcome },
  });
}

async function createJob(tx: Tx, suggestionId: string, revision: number, runAt: Date) {
  await tx.publishJob.upsert({
    where: { suggestionId_revision: { suggestionId, revision } },
    create: { suggestionId, revision, runAt },
    update: { runAt, status: "SCHEDULED", outcome: null },
  });
}

/** Called by the pipeline after creating a suggestion with status SCHEDULED. */
export async function scheduleSuggestion(tx: Tx, suggestion: Pick<Suggestion, "id" | "revision" | "publishAt">) {
  if (!suggestion.publishAt) throw new PublishError("Scheduled suggestion needs publishAt", "invalid");
  await createJob(tx, suggestion.id, suggestion.revision, suggestion.publishAt);
}

/** Copies approved content into a Post. Never copies private source bodies. */
async function materializePost(tx: Tx, s: SuggestionWithSources, actorId: string | null, now: Date) {
  // System stories (e.g. GitHub) are attributed to the source; the owner is only their reviewer.
  const isSystem = s.origin === "system";
  const contributors = new Set(s.contributorIds);
  if (s.ownerId && !isSystem) contributors.add(s.ownerId);
  const seen = new Set<string>();
  const evidence = s.evidence
    .map((e) => e.sourceEvent)
    .filter((ev) => (seen.has(ev.id) ? false : (seen.add(ev.id), true)))
    .map((ev) => {
      const { label, url } = evidenceLabel(ev, ev.source);
      return { provider: ev.provider, label, url, occurredAt: ev.occurredAt, sourceEventId: ev.id, ownerId: recordOwner(ev, ev.source) };
    });

  // Final safety net: published text never carries decorative emoji from generation.
  const content =
    s.origin === "manual"
      ? { headline: s.headline, summary: s.summary, body: s.body, whyItMatters: s.whyItMatters }
      : sanitizeDisplayContent({ headline: s.headline, summary: s.summary, body: s.body, whyItMatters: s.whyItMatters }).value;

  const post = await tx.post.create({
    data: {
      suggestionId: s.id,
      authorId: isSystem ? null : s.ownerId,
      origin: s.origin,
      sourceLabel: s.sourceLabel,
      headline: content.headline,
      summary: content.summary,
      body: content.body,
      whyItMatters: content.whyItMatters,
      visual: s.visual ?? undefined,
      topics: s.topics,
      publishedAt: now,
      isDemo: s.isDemo,
      evidence: { create: evidence },
      contributors: { create: [...contributors].map((userId) => ({ userId })) },
    },
  });
  // Everyone the post @mentions hears about it in their notifications.
  const mentioned = await mentionedIds([content.headline, content.summary, content.body, content.whyItMatters ?? ""], tx);
  if (mentioned.length) await tx.postMention.createMany({ data: mentioned.map((userId) => ({ postId: post.id, userId })), skipDuplicates: true });
  await tx.suggestion.update({ where: { id: s.id }, data: { status: "PUBLISHED", publishAt: null } });
  await audit(tx, "post.published", { actorId, suggestionId: s.id, postId: post.id, data: { revision: s.revision, by: actorId ? "user" : "system" } });
  return post;
}

/** Publishes a suggestion created with an IMMEDIATE policy, inside the pipeline transaction. */
export async function publishImmediately(tx: Tx, suggestionId: string, now: Date) {
  const s = await lockSuggestion(tx, suggestionId);
  if (!s || s.status === "PUBLISHED") return null;
  const p = currentPolicy(s);
  if (p.policy !== "IMMEDIATE") throw new PublishError("Suggestion is not eligible for immediate publication", "conflict");
  return materializePost(tx, s, null, now);
}

/** Employee action: publish now. Explicit approval may publish MANUAL items, never EXCLUDED ones. */
export async function shareNow(userId: string, suggestionId: string, expectedRevision?: number, now = new Date()) {
  return db.$transaction(async (tx) => {
    const s = await lockSuggestion(tx, suggestionId);
    if (!s) throw new PublishError("Suggestion not found", "not_found");
    if (s.ownerId !== userId) throw new PublishError("Not your suggestion", "forbidden");
    if (s.status === "PUBLISHED") throw new PublishError("Already shared", "conflict");
    if (s.status === "REJECTED") throw new PublishError("This suggestion was withdrawn", "conflict");
    if (expectedRevision !== undefined && expectedRevision !== s.revision)
      throw new PublishError("This suggestion changed since you opened it", "conflict");
    const p = currentPolicy(s);
    const handWritten = s.origin === "manual" && s.evidence.length === 0;
    if (p.basePolicy === "EXCLUDED" && !handWritten) throw new PublishError(p.reason ?? "This source is excluded from publishing", "forbidden");
    await cancelJobs(tx, s.id, "published_by_owner");
    return materializePost(tx, s, userId, now);
  });
}

export interface SuggestionEdit {
  headline: string;
  summary: string;
  body: string;
  whyItMatters?: string | null;
}

/** Edits bump the revision and supersede the scheduled job. Scheduling continues on the new revision. */
export async function editSuggestion(userId: string, suggestionId: string, edit: SuggestionEdit, expectedRevision: number, now = new Date()) {
  return db.$transaction(async (tx) => {
    const s = await lockSuggestion(tx, suggestionId);
    if (!s) throw new PublishError("Suggestion not found", "not_found");
    if (s.ownerId !== userId) throw new PublishError("Not your suggestion", "forbidden");
    if (s.status === "PUBLISHED" || s.status === "REJECTED") throw new PublishError("This suggestion can no longer be edited", "conflict");
    if (s.revision !== expectedRevision) throw new PublishError("This suggestion changed since you opened it", "conflict");

    const revision = s.revision + 1;
    // Flags from the edited text are added to, never replace, flags found earlier (for
    // example in private source text), so an edit can't lift a sensitivity hold.
    const editFlags = sensitiveRuleFlags([edit.headline, edit.summary, edit.body, edit.whyItMatters ?? ""]);
    const ruleFlags = [...new Set([...s.ruleFlags, ...editFlags])];
    await cancelJobs(tx, s.id, "superseded_by_edit");

    let status = s.status;
    let approvalReason = s.approvalReason;
    let publishAt = s.publishAt;
    if (s.status === "SCHEDULED" && editFlags.length > 0) {
      status = "NEEDS_APPROVAL";
      publishAt = null;
      approvalReason = `Your edit may contain sensitive information (${editFlags.join(", ")})`;
    }
    const updated = await tx.suggestion.update({
      where: { id: s.id },
      data: {
        headline: edit.headline.trim(),
        summary: edit.summary.trim(),
        body: edit.body.trim(),
        whyItMatters: edit.whyItMatters?.trim() || null,
        revision,
        ruleFlags,
        status,
        approvalReason,
        publishAt,
      },
    });
    if (status === "SCHEDULED" && publishAt) await createJob(tx, s.id, revision, publishAt);
    await audit(tx, "suggestion.edited", { actorId: userId, suggestionId: s.id, data: { revision, at: now.toISOString() } });
    return updated;
  });
}

/** Keep private: cancels any scheduled publication immediately. */
export async function keepPrivate(userId: string, suggestionId: string) {
  return db.$transaction(async (tx) => {
    const s = await lockSuggestion(tx, suggestionId);
    if (!s) throw new PublishError("Suggestion not found", "not_found");
    if (s.ownerId !== userId) throw new PublishError("Not your suggestion", "forbidden");
    if (s.status === "PUBLISHED") throw new PublishError("Already shared", "conflict");
    await cancelJobs(tx, s.id, "kept_private");
    const updated = await tx.suggestion.update({
      where: { id: s.id },
      data: { status: "PRIVATE", publishAt: null, revision: s.revision + 1 },
    });
    await audit(tx, "suggestion.kept_private", { actorId: userId, suggestionId: s.id });
    // Teammates' copies of the same mail were waiting on this story; now they get their own.
    await releaseCovered(s.id, tx);
    return updated;
  });
}

/**
 * Runs due publication jobs. Safe to call concurrently and repeatedly:
 * jobs are claimed with SKIP LOCKED, the suggestion row is locked, and only a
 * job whose revision matches the suggestion's current revision may publish.
 */
export async function runDueJobs(now = new Date(), limit = 25) {
  const results: Array<{ jobId: string; outcome: string }> = [];
  const workspaceId = await requireWorkspaceId("runDueJobs");
  for (let i = 0; i < limit; i++) {
    const outcome = await db.$transaction(async (tx) => {
      const [job] = await tx.$queryRaw<{ id: string; suggestionId: string; revision: number }[]>`
        SELECT id, "suggestionId", revision FROM "PublishJob"
        WHERE status = 'SCHEDULED' AND "runAt" <= ${now} AND "workspaceId" = ${workspaceId}
        ORDER BY "runAt" ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED`;
      if (!job) return null;
      const finish = async (status: "DONE" | "CANCELED", o: string) => {
        await tx.publishJob.update({ where: { id: job.id }, data: { status, outcome: o, attempts: { increment: 1 } } });
        return { jobId: job.id, outcome: o };
      };
      const s = await lockSuggestion(tx, job.suggestionId);
      if (!s) return finish("CANCELED", "suggestion_missing");
      if (s.revision !== job.revision) return finish("CANCELED", "superseded");
      if (s.status !== "SCHEDULED") return finish("CANCELED", `status_${s.status.toLowerCase()}`);
      if (s.publishAt && s.publishAt > now) return finish("CANCELED", "rescheduled");

      const p = currentPolicy(s);
      if (p.policy !== "REVIEW_WINDOW" && p.policy !== "IMMEDIATE") {
        const reason = p.reason ?? "Needs your approval";
        await tx.suggestion.update({
          where: { id: s.id },
          data: { status: p.policy === "EXCLUDED" ? "REJECTED" : "NEEDS_APPROVAL", publishAt: null, approvalReason: reason, policy: p.policy, revision: s.revision + 1 },
        });
        await audit(tx, "suggestion.auto_publish_blocked", { suggestionId: s.id, data: { reason } });
        return finish("CANCELED", "policy_changed");
      }
      await materializePost(tx, s, null, now);
      return finish("DONE", "published");
    });
    if (!outcome) break;
    results.push(outcome);
  }
  return results;
}

/**
 * Re-evaluates an employee's pending suggestions after a preference change,
 * so the change takes effect immediately rather than at publication time.
 */
export async function reconcileOwnerSuggestions(userId: string, now = new Date()) {
  const pending = await db.suggestion.findMany({
    where: { ownerId: userId, status: { in: ["SCHEDULED", "NEEDS_APPROVAL"] } },
    select: { id: true },
  });
  for (const { id } of pending) await reconcileSuggestion(id, now);
}

/** Re-evaluates every pending suggestion that uses a source, after an administrator changes it. */
export async function reconcileSourceSuggestions(sourceId: string, now = new Date()) {
  const pending = await db.suggestion.findMany({
    where: { status: { in: ["SCHEDULED", "NEEDS_APPROVAL"] }, evidence: { some: { sourceEvent: { sourceId } } } },
    select: { id: true },
  });
  for (const { id } of pending) await reconcileSuggestion(id, now);
}

export async function reconcileSuggestion(id: string, now = new Date()) {
  await db.$transaction(async (tx) => {
    const s = await lockSuggestion(tx, id);
    if (!s || (s.status !== "SCHEDULED" && s.status !== "NEEDS_APPROVAL")) return;
    const p = currentPolicy(s);
    const autoEligible = p.policy === "REVIEW_WINDOW" || p.policy === "IMMEDIATE";

    if (s.status === "SCHEDULED" && !autoEligible) {
      await cancelJobs(tx, s.id, "policy_changed");
      await tx.suggestion.update({
        where: { id: s.id },
        data: {
          status: p.policy === "EXCLUDED" ? "REJECTED" : "NEEDS_APPROVAL",
          publishAt: null,
          policy: p.policy,
          approvalReason: p.reason,
          revision: s.revision + 1,
        },
      });
      await audit(tx, "suggestion.auto_publish_disabled", { suggestionId: s.id, data: { reason: p.reason } });
    } else if (s.status === "NEEDS_APPROVAL" && autoEligible && s.policy !== p.policy) {
      // Only items that were held back by a setting (not by content) return to the queue.
      const publishAt = new Date(now.getTime() + REVIEW_WINDOW_MS);
      const revision = s.revision + 1;
      await tx.suggestion.update({
        where: { id: s.id },
        data: { status: "SCHEDULED", publishAt, policy: p.policy, approvalReason: null, revision },
      });
      await createJob(tx, s.id, revision, publishAt);
      await audit(tx, "suggestion.auto_publish_enabled", { suggestionId: s.id });
    }
  });
}
