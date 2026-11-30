import { db, type Tx } from "@/lib/db";
import { blockedTerms, mentionsBlocked } from "@/server/rules";
import { handleIndex, withNames } from "@/server/people";
import type { RelatedPost } from "@/server/ai/model";

/**
 * Shared mail: when several people are on the same email conversation, each
 * mailbox delivers its own copy. Copies are matched on the Message-ID header,
 * which every recipient's copy carries unchanged.
 *
 * Group Slack DMs work the same way: every member who connected Slack gets a
 * copy of the conversation, and each message's id (conversation + timestamp)
 * is the same in every copy.
 *
 * The bar for suppressing a story is deliberately high, so real news is never
 * lost: a record is skipped only when every one of its messages is already in
 * a teammate's live story. Anything with something new is still written, with
 * a note telling the writer which part the team has already heard about.
 */

/** Records that can arrive as several people's copies of the same messages. */
const SHARED_PROVIDERS = ["GMAIL", "SLACK"] as const;
const isShared = (p: string) => (SHARED_PROVIDERS as readonly string[]).includes(p);

/** Stories that count as covering mail: on their way out or already out. Private or rejected stories cover nothing. */
const LIVE = ["SCHEDULED", "NEEDS_APPROVAL", "PUBLISHED"] as const;

interface MailRecord {
  id: string;
  provider: string;
  messageIds: string[];
  ownerId: string | null;
  accessDomain: string;
}

export interface CoveringStory {
  id: string;
  status: string;
  ownerId: string | null;
  contributorIds: string[];
  headline: string;
  summary: string;
  body: string;
  whyItMatters: string | null;
  post: { id: string; headline: string; summary: string; publishedAt: Date; hiddenAt: Date | null } | null;
}

export interface MailCoverage {
  /** Records whose every message is already in a live story. */
  fully: Set<string>;
  /** Records with some messages already covered and some new. Value: how many of how many are covered. */
  partly: Map<string, { covered: number; total: number }>;
  /** The live stories that cover them, most messages covered first. */
  stories: CoveringStory[];
}

const ownerOf = (e: Pick<MailRecord, "ownerId" | "accessDomain">) => e.ownerId ?? (e.accessDomain.startsWith("user:") ? e.accessDomain.slice(5) : null);

/** Works out which of a cluster's mail records are already covered by other live stories. */
export async function mailCoverage(cluster: MailRecord[]): Promise<MailCoverage> {
  const result: MailCoverage = { fully: new Set(), partly: new Map(), stories: [] };
  const mail = cluster.filter((e) => isShared(e.provider) && e.messageIds.length > 0);
  const wanted = [...new Set(mail.flatMap((e) => e.messageIds))];
  if (wanted.length === 0) return result;

  const others = await db.sourceEvent.findMany({
    where: {
      provider: { in: [...new Set(mail.map((e) => e.provider))] as (typeof SHARED_PROVIDERS)[number][] },
      id: { notIn: cluster.map((e) => e.id) },
      messageIds: { hasSome: wanted },
      evidence: { some: { suggestion: { status: { in: [...LIVE] } } } },
    },
    select: {
      messageIds: true,
      evidence: {
        where: { suggestion: { status: { in: [...LIVE] } } },
        select: {
          suggestion: {
            select: {
              id: true,
              status: true,
              ownerId: true,
              contributorIds: true,
              headline: true,
              summary: true,
              body: true,
              whyItMatters: true,
              post: { select: { id: true, headline: true, summary: true, publishedAt: true, hiddenAt: true } },
            },
          },
        },
      },
    },
  });
  if (others.length === 0) return result;

  // A story an administrator hid doesn't count: the team never saw it.
  const covered = new Set<string>();
  const stories = new Map<string, { story: CoveringStory; hits: number }>();
  for (const o of others) {
    const live = o.evidence.map((ev) => ev.suggestion).filter((s) => !s.post?.hiddenAt);
    if (live.length === 0) continue;
    const hits = o.messageIds.filter((m) => wanted.includes(m));
    hits.forEach((m) => covered.add(m));
    for (const s of live) {
      const entry = stories.get(s.id) ?? { story: s, hits: 0 };
      entry.hits += hits.length;
      stories.set(s.id, entry);
    }
  }

  for (const e of mail) {
    const n = e.messageIds.filter((m) => covered.has(m)).length;
    if (n === e.messageIds.length) result.fully.add(e.id);
    else if (n > 0) result.partly.set(e.id, { covered: n, total: e.messageIds.length });
  }
  result.stories = [...stories.values()].sort((a, b) => b.hits - a.hits).map((x) => x.story);
  return result;
}

/** True when nothing in the cluster is new: every record is mail that live stories already cover. */
export function nothingNew(cluster: Array<{ id: string }>, coverage: MailCoverage) {
  return cluster.length > 0 && cluster.every((e) => coverage.fully.has(e.id));
}

/** A line for the writer, placed above a record's text, saying how much of it the team already knows. */
export function coverageNote(eventId: string, coverage: MailCoverage): string | null {
  if (coverage.fully.has(eventId)) {
    return "Note: every message in this thread is already covered by a teammate's story. Use it only as background; don't announce it again.";
  }
  const p = coverage.partly.get(eventId);
  if (p) {
    return `Note: ${p.covered} of the ${p.total} messages in this thread are already covered by a teammate's story. Lead with what the other messages add; if they add nothing that matters, score relevance low.`;
  }
  return null;
}

/** Published covering posts, so the writer can say a new story is redundant with one of them. */
export function coveringPosts(coverage: MailCoverage): RelatedPost[] {
  return coverage.stories
    .filter((s) => s.post && !s.post.hiddenAt)
    .map((s) => ({ id: s.post!.id, headline: s.post!.headline, summary: s.post!.summary, publishedAt: s.post!.publishedAt.toISOString() }));
}

/**
 * Skips a cluster that adds nothing new. Its records point at the covering
 * story (so they come back if that story is kept private), and the people
 * whose copies they were are credited on it, unless the story mentions
 * something they've asked never to be mentioned.
 */
export async function skipCovered(cluster: MailRecord[], coverage: MailCoverage) {
  const primary = coverage.stories[0];
  const people = [...new Set(cluster.map(ownerOf).filter((x): x is string => Boolean(x)))];
  const users = await db.user.findMany({ where: { id: { in: people } }, select: { id: true, storyRules: true } });
  // Stories can @mention people; a rule naming them must catch the handle too.
  const known = coverage.stories.some((s) => [s.headline, s.summary, s.body, s.whyItMatters ?? ""].some((t) => t.includes("@"))) ? await handleIndex() : new Map();

  await db.$transaction(async (tx) => {
    await tx.sourceEvent.updateMany({
      where: { id: { in: cluster.map((e) => e.id) } },
      data: { status: "IGNORED", relevanceNote: "Already covered by a teammate's story", coveredBySuggestionId: primary.id },
    });
    for (const story of coverage.stories) {
      const text = withNames([story.headline, story.summary, story.body, story.whyItMatters ?? ""], known);
      const credit = users
        .filter((u) => u.id !== story.ownerId && !story.contributorIds.includes(u.id))
        .filter((u) => mentionsBlocked(text, blockedTerms(u.storyRules)).length === 0)
        .map((u) => u.id);
      if (credit.length === 0) continue;
      if (story.post) {
        await tx.postContributor.createMany({ data: credit.map((userId) => ({ postId: story.post!.id, userId })), skipDuplicates: true });
      }
      await tx.suggestion.update({ where: { id: story.id }, data: { contributorIds: [...story.contributorIds, ...credit] } });
    }
    await tx.auditEvent.create({
      data: {
        action: "mail.already_covered",
        suggestionId: primary.id,
        data: { events: cluster.map((e) => e.id), coveredBy: coverage.stories.map((s) => s.id) },
      },
    });
  });
}

/**
 * When a covering story will never reach the team (kept private), the records
 * it suppressed go back in the queue and are written up on their own.
 */
export async function releaseCovered(suggestionId: string, tx: Tx | typeof db = db) {
  const released = await tx.sourceEvent.updateMany({
    where: { coveredBySuggestionId: suggestionId, status: "IGNORED" },
    data: { status: "PENDING", coveredBySuggestionId: null, relevanceNote: null },
  });
  return released.count;
}
