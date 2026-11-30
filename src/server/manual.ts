import "server-only";
import { requireWorkspaceId } from "@/lib/tenant";
import { db } from "@/lib/db";
import { sha256, randomToken } from "@/lib/crypto";
import { sensitiveRuleFlags } from "@/lib/policy";
import { getStoryModel } from "@/server/ai";
import { AnthropicStoryModel } from "@/server/ai/anthropic";
import { recordUsage } from "@/server/ai-costs";
import { generateStory } from "@/server/pipeline/generate";
import { storyPeople } from "@/server/people";
import { providerName } from "@/server/evidence";
import { shareNow } from "@/server/publishing";
import { getVoice } from "@/server/voice";
import { DEFAULT_DETAIL, Detail, getCompanyRules } from "@/server/rules";
import { Prisma } from "@/generated/prisma/client";
import { describeEmpty, parseComposeRequest, type ComposeRequest } from "@/lib/compose-request";
import type { VisualSpec } from "@/server/ai/schemas";
import { setting } from "@/lib/setting";

export interface ManualReference {
  id: string;
  provider: string;
  title: string;
  occurredAt: string;
}

export interface ManualDraft {
  headline: string;
  summary: string;
  body: string;
  whyItMatters: string | null;
  visual: VisualSpec | null;
  topics: string[];
  references: ManualReference[];
  note: string | null;
}

/**
 * Retrieval for manual posts over records this employee may use: company-wide sources plus
 * their own personal sources, never someone else's mailbox or meetings.
 *
 * Sources and dates named in the request ("my Read.ai calls from today") are filters, not
 * search words. Within them the remaining words only rank, so "today's calls" still finds
 * today's meetings; with no filters, the words have to match.
 */
export async function retrieveForUser(userId: string, request: string | ComposeRequest, limit = 6) {
  const req = typeof request === "string" ? parseComposeRequest(request, new Date(), composeTimeZone()) : request;
  const q = req.keywords.slice(0, 300);
  const filtered = req.providers.length > 0 || req.since !== null;
  if (!q && !filtered) return [];
  const workspaceId = await requireWorkspaceId("retrieveForUser");
  const doc = Prisma.sql`to_tsvector('english', e.title || ' ' || e.body)`;
  // Any of the words, for ranking within filters; all of them when they are the only thing to go by.
  const anyWord = Prisma.sql`replace(plainto_tsquery('english', ${q})::text, '&', '|')::tsquery`;
  const allWords = Prisma.sql`websearch_to_tsquery('english', ${q})`;
  const conditions = [
    req.providers.length ? Prisma.sql`AND e.provider::text IN (${Prisma.join(req.providers)})` : Prisma.empty,
    req.since ? Prisma.sql`AND e."occurredAt" >= ${req.since}` : Prisma.empty,
    req.until ? Prisma.sql`AND e."occurredAt" < ${req.until}` : Prisma.empty,
    !filtered ? Prisma.sql`AND ${doc} @@ ${allWords}` : Prisma.empty,
  ];
  const rank = !q ? Prisma.empty : Prisma.sql`ts_rank(${doc}, ${filtered ? anyWord : allWords}) DESC,`;
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT e.id
    FROM "SourceEvent" e
    JOIN "Source" s ON s.id = e."sourceId"
    WHERE e."workspaceId" = ${workspaceId}
      AND s.enabled = true
      AND s.policy <> 'EXCLUDED'
      AND (
        e."accessDomain" IN ('public', 'company')
        OR e."accessDomain" = ${"user:" + userId}
        OR e."ownerId" = ${userId}
      )
      ${Prisma.join(conditions, " ")}
    ORDER BY ${rank} e."occurredAt" DESC
    LIMIT ${limit}`;
  if (rows.length === 0) return [];
  return db.sourceEvent.findMany({ where: { id: { in: rows.map((r) => r.id) } }, include: { source: true } });
}

/** "Today" in the composer means the team's day, not the server's. */
const composeTimeZone = () => setting("TIMEZONE") || "Asia/Jerusalem";

/** `onFound` hears which records were found before the (slow) writing starts, so the composer can show progress. */
export async function draftManualPost(userId: string, intent: string, onFound?: (references: ManualReference[], scope: string | null) => void): Promise<ManualDraft> {
  const request = parseComposeRequest(intent, new Date(), composeTimeZone());
  const events = await retrieveForUser(userId, request);
  const references = events.map((e) => ({ id: e.id, provider: e.provider, title: e.title, occurredAt: e.occurredAt.toISOString() }));
  onFound?.(references, describeEmpty(request));
  const empty: ManualDraft = { headline: "", summary: "", body: "", whyItMatters: null, visual: null, topics: [], references, note: null };

  if (events.length === 0) {
    const scope = describeEmpty(request);
    return {
      ...empty,
      note: scope
        ? `Flingi has no ${scope} that you can use (connections are listed in Settings). You can write the post yourself.`
        : "Flingi couldn't find records about this in your connected sources. You can write the post yourself.",
    };
  }
  const model = getStoryModel();
  if (!model || model.name === "recorded") {
    return { ...empty, note: "AI drafting isn't configured, so here are the records Flingi found. You can write the post yourself." };
  }
  // Colleagues come with their @handles; the draft may @mention the people in these records.
  const { writerNames: names, mentions } = await storyPeople([...new Set(events.flatMap((e) => e.actorIds))]);
  let story: Awaited<ReturnType<typeof generateStory>>;
  try {
    story = await generateStory(
      model,
      events.map((e) => ({
        id: e.id,
        externalId: e.externalId,
        provider: providerName(e.provider),
        kind: e.kind,
        occurredAt: e.occurredAt.toISOString(),
        title: e.title,
        body: e.body,
        people: e.actorIds.map((id) => names.get(id) ?? "a colleague"),
        entityRefs: e.entityRefs,
        url: e.url,
      })),
      [],
      [],
      intent,
      await getVoice(),
      { ...(await rulesFor(userId, events.some((e) => e.source.visibility === "PRIVATE" || e.source.visibility === "RESTRICTED"))), people: mentions },
    );
  } finally {
    // What drafting cost, whether or not it produced a usable draft.
    if (model instanceof AnthropicStoryModel) await recordUsage("compose", model.usage, userId);
  }
  if (story.relevance < 0.3 || story.grounding < 0.5) {
    return { ...empty, note: "The records Flingi found don't say enough to write this reliably. You can write the post yourself." };
  }
  return {
    headline: story.headline,
    summary: story.summary,
    body: story.body,
    whyItMatters: story.whyItMatters,
    visual: story.visual,
    topics: story.topics,
    references,
    note: story.ruleFlags.length ? `Check before sharing: this may touch on ${story.ruleFlags.join(", ")}.` : null,
  };
}

export interface ManualPublish {
  headline: string;
  summary: string;
  body: string;
  whyItMatters: string | null;
  visual: VisualSpec | null;
  topics: string[];
  referenceIds: string[];
}

/** Publishes an employee-written (or AI-drafted and approved) post. */
export async function publishManualPost(userId: string, input: ManualPublish) {
  // Only references the employee is allowed to use can be attached.
  const allowed = input.referenceIds.length
    ? await db.sourceEvent.findMany({
        where: {
          id: { in: input.referenceIds },
          OR: [{ accessDomain: { in: ["public", "company"] } }, { accessDomain: `user:${userId}` }, { ownerId: userId }],
        },
        select: { id: true, provider: true },
      })
    : [];
  const providers = [...new Set(allowed.map((a) => providerName(a.provider)))];
  const suggestion = await db.suggestion.create({
    data: {
      clusterKey: sha256(`manual:${userId}:${randomToken(12)}`),
      ownerId: userId,
      origin: "manual",
      status: "NEEDS_APPROVAL",
      headline: input.headline.trim(),
      summary: input.summary.trim(),
      body: input.body.trim(),
      whyItMatters: input.whyItMatters?.trim() || null,
      visual: (input.visual ?? undefined) as Prisma.InputJsonValue | undefined,
      topics: input.topics.slice(0, 4),
      sourceLabel: providers.length ? providers.join(", ") : "Written by hand",
      relevance: 1,
      grounding: 1,
      sensitivity: "LOW",
      ruleFlags: sensitiveRuleFlags([input.headline, input.summary, input.body]),
      basePolicy: "MANUAL",
      policy: "MANUAL",
      evidence: { create: allowed.map((a) => ({ sourceEventId: a.id })) },
    },
  });
  return shareNow(userId, suggestion.id, suggestion.revision);
}

/** Company rules plus the author's own, and their detail level when private records are involved. */
async function rulesFor(userId: string, hasPrivate: boolean) {
  const me = await db.user.findUnique({ where: { id: userId }, select: { storyRules: true, privateDetail: true } });
  return {
    rules: [...new Set([...(await getCompanyRules()), ...(me?.storyRules ?? [])])],
    detail: hasPrivate ? Detail.catch(DEFAULT_DETAIL).parse(me?.privateDetail) : undefined,
  };
}
