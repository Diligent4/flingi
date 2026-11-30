import "server-only";
import { postOwnerId } from "@/server/moderation";
import { mailCoverage } from "@/server/pipeline/shared-mail";
import { db } from "@/lib/db";
import { mayDecideCredit } from "@/server/credits";
import type { CommentDTO, CreditDTO, EvidenceDTO, MentionablePersonDTO, PersonDTO, PostDTO, ReactionGroupDTO, SuggestionDTO } from "@/lib/dto";
import { handleIndex, mentionablePeople } from "@/server/people";
import { findMentions } from "@/lib/mentions";
import { requireWorkspaceId } from "@/lib/tenant";
import { rank } from "@/lib/ranking";
import { VisualSpec } from "@/server/ai/schemas";
import type { User } from "@/generated/prisma/client";

export function person(u: Pick<User, "id" | "name" | "title" | "avatarUrl" | "avatarHue">): PersonDTO {
  return { id: u.id, name: u.name, title: u.title, avatarUrl: u.avatarUrl, avatarHue: u.avatarHue };
}

function parseVisual(v: unknown) {
  if (!v) return null;
  const parsed = VisualSpec.safeParse(v);
  return parsed.success ? parsed.data : null;
}

/** Everything a post card needs, plus what this viewer has seen of it. */
function postInclude(viewerId: string) {
  return {
    author: true,
    contributors: { include: { user: true } },
    evidence: { orderBy: { occurredAt: "asc" as const } },
    reactions: { include: { user: { select: { id: true, name: true } } }, orderBy: { createdAt: "asc" as const } },
    _count: { select: { comments: true } },
    views: { where: { userId: viewerId }, select: { seenAt: true } },
    mentions: { select: { userId: true } },
    suggestion: { select: { ownerId: true } },
    credits: { where: { status: "PENDING" as const }, include: { user: true, suggestedBy: true }, orderBy: { createdAt: "asc" as const } },
    // Others' replies, newest first: those after the viewer last saw the post are new to them.
    comments: { where: { authorId: { not: viewerId } }, select: { createdAt: true }, orderBy: { createdAt: "desc" as const }, take: 50 },
  };
}

type PostRow = Awaited<ReturnType<typeof loadPosts>>[number];

function loadPosts(viewerId: string, where: object, take: number, cursor?: string) {
  return db.post.findMany({
    where,
    include: postInclude(viewerId),
    orderBy: [{ publishedAt: "desc" }, { id: "desc" }],
    take,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });
}

const DAY_MS = 24 * 3600 * 1000;
/**
 * Posts from the last few days show in full on the home feed; older ones fold
 * into one-line rows. Posts older than this that were never opened count as
 * seen: they belong to the archive, not to "new".
 */
const RECENT_WINDOW_MS = 3 * DAY_MS;
/** A seen post up to this old comes back as new when someone replies. */
const REPLY_WINDOW_MS = 14 * DAY_MS;
/** At most this many already-read recent posts in full. */
const RECENT_LIMIT = 30;
/** At most this many posts in the "new" part of the feed. */
const FRESH_LIMIT = 30;

interface SeenState {
  seen: boolean;
  newReplies: number;
  /** When the post last had something new for this viewer: published, or the latest new reply. */
  activityAt: Date;
}

/**
 * Whether a post is new to the viewer. Unseen posts are new; seen posts become
 * new again when someone else replies afterwards. People's own posts count
 * as seen from the moment they're published.
 */
function seenState(
  p: { authorId: string | null; publishedAt: Date; views: { seenAt: Date }[]; comments: { createdAt: Date }[] },
  viewerId: string,
  now = Date.now(),
): SeenState {
  const seenAt = p.views[0]?.seenAt ?? (p.authorId === viewerId ? p.publishedAt : null);
  if (!seenAt) {
    const archived = now - p.publishedAt.getTime() > RECENT_WINDOW_MS;
    return { seen: archived, newReplies: 0, activityAt: p.publishedAt };
  }
  const fresh = p.comments.filter((c) => c.createdAt > seenAt);
  return { seen: true, newReplies: fresh.length, activityAt: fresh[0]?.createdAt ?? p.publishedAt };
}

const isFresh = (s: SeenState) => !s.seen || s.newReplies > 0;

/**
 * How many people have seen each post, not counting its author. Seen means on screen long enough to read, or
 * reacted to or replied to (PostView). A count only: who saw a post is never shown.
 */
export async function viewCounts(postIds: string[]): Promise<Map<string, number>> {
  if (postIds.length === 0) return new Map();
  // Raw SQL, so the workspace filter is explicit (PostView hangs off Post and isn't scoped by the client).
  const workspaceId = await requireWorkspaceId("PostView counts");
  const rows = await db.$queryRaw<{ postId: string; n: number }[]>`
    SELECT v."postId", COUNT(*)::int AS n
    FROM "PostView" v JOIN "Post" p ON p.id = v."postId"
    WHERE p."workspaceId" = ${workspaceId} AND v."postId" = ANY(${postIds}::text[]) AND v."userId" IS DISTINCT FROM p."authorId"
    GROUP BY v."postId"`;
  return new Map(rows.map((r) => [r.postId, r.n]));
}

type EvidenceRow = PostRow["evidence"][number];

/**
 * A post's sources as this viewer sees them. Their own personal records (mail, meetings, calendar) show with
 * the real title and link; everyone else's stay generic, and identical generic lines fold into one with a count.
 */
function evidenceFor(rows: EvidenceRow[], viewerId: string, own: Map<string, { title: string; url: string | null }>): EvidenceDTO[] {
  const out: EvidenceDTO[] = [];
  const grouped = new Map<string, EvidenceDTO>();
  for (const e of rows) {
    const record = e.ownerId === viewerId && e.sourceEventId ? own.get(e.sourceEventId) : undefined;
    if (record) {
      out.push({ provider: e.provider, label: record.title.slice(0, 160), url: record.url, occurredAt: e.occurredAt.toISOString(), count: 1, mine: true });
      continue;
    }
    const key = `${e.provider}\u0000${e.label}\u0000${e.url ?? ""}`;
    const same = grouped.get(key);
    if (same) {
      same.count++;
      continue;
    }
    const dto = { provider: e.provider, label: e.label, url: e.url, occurredAt: e.occurredAt.toISOString(), count: 1, mine: false };
    grouped.set(key, dto);
    out.push(dto);
  }
  return out;
}

/**
 * The viewer's own records behind these posts' sources, by id. The feed otherwise never reads private records;
 * this reads only ones the viewer owns, so nobody sees someone else's.
 */
async function ownRecords(rows: PostRow[], viewerId: string) {
  const ids = rows.flatMap((r) => r.evidence.filter((e) => e.ownerId === viewerId && e.sourceEventId).map((e) => e.sourceEventId!));
  if (ids.length === 0) return new Map<string, { title: string; url: string | null }>();
  const events = await db.sourceEvent.findMany({
    where: { id: { in: ids }, OR: [{ ownerId: viewerId }, { accessDomain: `user:${viewerId}` }] },
    select: { id: true, title: true, url: true },
  });
  return new Map(events.map((e) => [e.id, { title: e.title, url: e.url }]));
}

/** Post rows to card DTOs, with view counts read in one query. */
async function toPostDTOs(rows: PostRow[], viewerId: string): Promise<PostDTO[]> {
  const [views, people, viewer, own] = await Promise.all([
    viewCounts(rows.map((r) => r.id)),
    // Handles depend on the whole workspace, so they're only worked out when a post mentions someone.
    rows.some((r) => r.mentions.length) ? mentionablePeople() : Promise.resolve([]),
    db.user.findUnique({ where: { id: viewerId }, select: { id: true, role: true } }),
    ownRecords(rows, viewerId),
  ]);
  const byId = new Map(people.map((p) => [p.id, p]));
  return rows.map((r) => {
    const canDecideCredit = viewer ? mayDecideCredit(r, viewer) : false;
    const credits = r.credits
      .filter((c) => canDecideCredit || c.suggestedById === viewerId)
      .map((c) => ({ id: c.id, person: person(c.user), suggestedBy: person(c.suggestedBy) }));
    return toPostDTO(r, viewerId, views.get(r.id) ?? 0, r.mentions.map((m) => byId.get(m.userId)).filter((p): p is MentionablePersonDTO => Boolean(p)), credits, canDecideCredit, evidenceFor(r.evidence, viewerId, own));
  });
}

/** Reactions grouped by emoji, in the order each emoji first appeared. */
function groupReactions(rows: { emoji: string; userId: string; user: { name: string } }[], viewerId: string): ReactionGroupDTO[] {
  const groups = new Map<string, ReactionGroupDTO>();
  for (const r of rows) {
    const g = groups.get(r.emoji) ?? { emoji: r.emoji, count: 0, mine: false, people: [] };
    g.count++;
    g.mine ||= r.userId === viewerId;
    g.people.push(r.user.name);
    groups.set(r.emoji, g);
  }
  return [...groups.values()];
}

function toPostDTO(p: PostRow, viewerId: string, viewCount: number, mentions: MentionablePersonDTO[], credits: CreditDTO[], canDecideCredit: boolean, evidence: EvidenceDTO[]): PostDTO {
  const state = seenState(p, viewerId);
  return {
    id: p.id,
    origin: p.origin,
    author: p.author ? person(p.author) : null,
    sourceLabel: p.sourceLabel,
    contributors: p.contributors.map((c) => person(c.user)),
    headline: p.headline,
    summary: p.summary,
    body: p.body,
    whyItMatters: p.whyItMatters,
    visual: parseVisual(p.visual),
    topics: p.topics,
    publishedAt: p.publishedAt.toISOString(),
    isDemo: p.isDemo,
    evidence,
    reactions: groupReactions(p.reactions, viewerId),
    commentCount: p._count.comments,
    viewCount,
    mentions,
    credits,
    canDecideCredit,
    hidden: p.hiddenAt !== null,
    unshared: p.hiddenAt !== null && p.hiddenById !== null && p.hiddenById === postOwnerId(p),
    canUnshare: postOwnerId(p) === viewerId,
    seen: state.seen,
    newReplies: state.newReplies,
  };
}

/** Ids of the posts that are new to the viewer, ranked by engagement and age (src/lib/ranking.ts). */
async function freshIds(viewerId: string): Promise<string[]> {
  const rows = await db.post.findMany({
    where: { hiddenAt: null, publishedAt: { gte: new Date(Date.now() - REPLY_WINDOW_MS) } },
    select: {
      id: true,
      authorId: true,
      publishedAt: true,
      views: { where: { userId: viewerId }, select: { seenAt: true } },
      comments: { where: { authorId: { not: viewerId } }, select: { createdAt: true }, orderBy: { createdAt: "desc" }, take: 50 },
      _count: { select: { reactions: true, comments: true } },
    },
    orderBy: { publishedAt: "desc" },
    take: 300,
  });
  const fresh = rows.map((r) => ({ r, state: seenState(r, viewerId) })).filter((x) => isFresh(x.state));
  const views = await viewCounts(fresh.map((x) => x.r.id));
  const ranked = rank(fresh, (x) => ({ reactions: x.r._count.reactions, replies: x.r._count.comments, views: views.get(x.r.id) ?? 0, at: x.state.activityAt }));
  return ranked.slice(0, FRESH_LIMIT).map((x) => x.r.id);
}

/** Card DTOs in feed order: engagement weighed against age. */
function rankPosts(posts: PostDTO[]) {
  return rank(posts, (p) => ({ reactions: p.reactions.reduce((n, g) => n + g.count, 0), replies: p.commentCount, views: p.viewCount, at: new Date(p.publishedAt) }));
}

/** How many posts are new to the viewer, for the Feed tab. */
export async function freshCount(viewerId: string) {
  return (await freshIds(viewerId)).length;
}

/**
 * The home feed, in three parts:
 * - fresh: what's new to the viewer (unseen posts from the last few days, and
 *   seen posts with new replies), in full;
 * - recent: the rest of the last few days, already read, still in full;
 * - earlier: everything older, as one-line rows, a page at a time.
 * Fresh and recent are each ranked by engagement and age (src/lib/ranking.ts); earlier stays newest first.
 */
export async function listHome(viewerId: string, opts: { limit?: number } = {}) {
  const ids = await freshIds(viewerId);
  const since = new Date(Date.now() - RECENT_WINDOW_MS);
  const [rows, recentRows, earlier] = await Promise.all([
    ids.length ? db.post.findMany({ where: { id: { in: ids } }, include: postInclude(viewerId) }) : Promise.resolve([]),
    loadPosts(viewerId, { hiddenAt: null, publishedAt: { gte: since }, ...(ids.length ? { id: { notIn: ids } } : {}) }, RECENT_LIMIT),
    listEarlier(viewerId, { limit: opts.limit, exclude: ids }),
  ]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const [fresh, recent] = await Promise.all([
    toPostDTOs(ids.map((id) => byId.get(id)).filter((r): r is PostRow => Boolean(r)), viewerId),
    toPostDTOs(recentRows, viewerId),
  ]);
  // Fresh is already in rank order (freshIds); what's been read is ranked the same way. The archive stays by date.
  return { fresh, recent: rankPosts(recent), earlier: earlier.posts, nextCursor: earlier.nextCursor };
}

/** The archive part of the home feed (older than the last few days), a page at a time. */
export async function listEarlier(viewerId: string, opts: { cursor?: string; limit?: number; exclude?: string[] } = {}) {
  const limit = Math.min(opts.limit ?? 20, 50);
  const exclude = opts.exclude ?? (await freshIds(viewerId));
  const where = { hiddenAt: null, publishedAt: { lt: new Date(Date.now() - RECENT_WINDOW_MS) }, ...(exclude.length ? { id: { notIn: exclude } } : {}) };
  const rows = await loadPosts(viewerId, where, limit + 1, opts.cursor);
  const hasMore = rows.length > limit;
  return { posts: await toPostDTOs(rows.slice(0, limit), viewerId), nextCursor: hasMore ? rows[limit - 1].id : null };
}

/** Records that the viewer has seen these posts now. Hidden or missing posts are ignored. */
export async function markSeen(viewerId: string, postIds: string[], now = new Date()) {
  const ids = [...new Set(postIds)].slice(0, 50);
  if (ids.length === 0) return 0;
  const posts = await db.post.findMany({ where: { id: { in: ids }, hiddenAt: null }, select: { id: true } });
  await db.$transaction(
    posts.map((p) =>
      db.postView.upsert({
        where: { userId_postId: { userId: viewerId, postId: p.id } },
        create: { userId: viewerId, postId: p.id, seenAt: now },
        update: { seenAt: now },
      }),
    ),
  );
  return posts.length;
}

/** The newest visible post's publication time, so an open page can offer "New posts". */
export async function latestPublishedAt() {
  const row = await db.post.findFirst({ where: { hiddenAt: null }, orderBy: { publishedAt: "desc" }, select: { publishedAt: true } });
  return row?.publishedAt.toISOString() ?? null;
}

/** Filtered views (a topic or a person) list everything, newest first, without the new/earlier split. */
export async function listFeed(viewerId: string, opts: { cursor?: string; limit?: number; topic?: string; personId?: string } = {}) {
  const limit = Math.min(opts.limit ?? 20, 50);
  const where: Record<string, unknown> = { hiddenAt: null };
  if (opts.topic) where.topics = { has: opts.topic };
  if (opts.personId) where.OR = [{ authorId: opts.personId }, { contributors: { some: { userId: opts.personId } } }];
  const rows = await loadPosts(viewerId, where, limit + 1, opts.cursor);
  const hasMore = rows.length > limit;
  return { posts: await toPostDTOs(rows.slice(0, limit), viewerId), nextCursor: hasMore ? rows[limit - 1].id : null };
}

/** A single post. Hidden posts are only returned to administrators (`includeHidden`) and to the post's own owner. */
export async function getPost(viewerId: string, postId: string, opts: { includeHidden?: boolean } = {}) {
  const row = await db.post.findUnique({ where: { id: postId }, include: postInclude(viewerId) });
  if (!row || (row.hiddenAt && !opts.includeHidden && postOwnerId(row) !== viewerId)) return null;
  return (await toPostDTOs([row], viewerId))[0];
}

/** Recently hidden posts, for administrators to review and restore. */
export async function listHidden(viewerId: string, limit = 20) {
  const rows = await db.post.findMany({ where: { hiddenAt: { not: null } }, include: postInclude(viewerId), orderBy: { hiddenAt: "desc" }, take: limit });
  return toPostDTOs(rows, viewerId);
}

export async function listComments(viewerId: string, postId: string): Promise<CommentDTO[]> {
  // Comments hang off posts; the post lookup is what keeps them inside the workspace.
  const post = await db.post.findFirst({ where: { id: postId }, select: { id: true, hiddenAt: true, authorId: true, suggestion: { select: { ownerId: true } } } });
  if (!post) return [];
  // A hidden post's comments go only to those who can still open it: its owner and administrators.
  if (post.hiddenAt && postOwnerId(post) !== viewerId) {
    const viewer = await db.user.findUnique({ where: { id: viewerId }, select: { role: true } });
    if (viewer?.role !== "ADMIN") return [];
  }
  const rows = await db.comment.findMany({
    where: { postId },
    include: {
      author: true,
      mentions: { select: { userId: true } },
      reactions: { include: { user: { select: { id: true, name: true } } }, orderBy: { createdAt: "asc" } },
    },
    orderBy: { createdAt: "asc" },
  });
  // Handles depend on the whole workspace (clashes), so they're only worked out when something mentions someone.
  const byId = new Map(rows.some((c) => c.mentions.length) ? (await mentionablePeople()).map((p) => [p.id, p]) : []);
  return rows.map((c) => ({
    id: c.id,
    author: person(c.author),
    body: c.body,
    createdAt: c.createdAt.toISOString(),
    editedAt: c.editedAt?.toISOString() ?? null,
    mine: c.authorId === viewerId,
    mentions: c.mentions.map((m) => byId.get(m.userId)).filter((p): p is MentionablePersonDTO => Boolean(p)),
    reactions: groupReactions(c.reactions, viewerId),
  }));
}

/**
 * My Digest: the viewer's own private suggestions. Evidence here shows the
 * owner's own records with links, since the owner already has access to them.
 */
export async function listDigest(userId: string): Promise<{ pending: SuggestionDTO[]; recent: SuggestionDTO[] }> {
  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000);
  const rows = await db.suggestion.findMany({
    where: {
      ownerId: userId,
      OR: [
        { status: { in: ["SCHEDULED", "NEEDS_APPROVAL"] } },
        { status: { in: ["PUBLISHED", "PRIVATE"] }, updatedAt: { gte: since } },
        // Posts they unshared stay listed, however old, so they can share them again.
        { status: "PUBLISHED", post: { hiddenById: userId, hiddenAt: { not: null } } },
      ],
    },
    include: {
      evidence: { include: { sourceEvent: { select: { provider: true, title: true, url: true, occurredAt: true, ownerId: true, accessDomain: true } } } },
      post: { select: { id: true, hiddenAt: true, hiddenById: true } },
    },
    orderBy: [{ createdAt: "desc" }],
  });
  // Drafts can be edited, so who they @mention is read from their text each time.
  const index = rows.some((s) => [s.headline, s.summary, s.body, s.whyItMatters ?? ""].some((t) => t.includes("@"))) ? await handleIndex() : new Map<string, MentionablePersonDTO>();
  const mentionsIn = (texts: string[]) => [...new Map(texts.flatMap((t) => findMentions(t)).map((m) => index.get(m.handle)).filter((p): p is MentionablePersonDTO => Boolean(p)).map((p) => [p.id, p])).values()];
  const dto = rows.map<SuggestionDTO>((s) => ({
    id: s.id,
    status: s.status,
    origin: s.origin,
    revision: s.revision,
    headline: s.headline,
    summary: s.summary,
    body: s.body,
    whyItMatters: s.whyItMatters,
    visual: parseVisual(s.visual),
    topics: s.topics,
    sourceLabel: s.sourceLabel,
    publishAt: s.publishAt?.toISOString() ?? null,
    approvalReason: s.approvalReason,
    sensitivity: s.sensitivity,
    evidence: s.evidence
      // Only show the owner records they can access: their own, or company-wide.
      .filter((e) => !e.sourceEvent.accessDomain.startsWith("user:") || e.sourceEvent.accessDomain === `user:${userId}`)
      .map((e) => ({
        provider: e.sourceEvent.provider,
        label: e.sourceEvent.title,
        url: e.sourceEvent.url,
        occurredAt: e.sourceEvent.occurredAt.toISOString(),
        count: 1,
        mine: e.sourceEvent.accessDomain === `user:${userId}` || e.sourceEvent.ownerId === userId,
      })),
    postId: s.post?.id ?? null,
    postOut: !s.post?.hiddenAt ? null : s.post.hiddenById === userId ? "unshared" : "hidden",
    mentions: mentionsIn([s.headline, s.summary, s.body, s.whyItMatters ?? ""]),
    createdAt: s.createdAt.toISOString(),
    isDemo: s.isDemo,
  }));
  const order = (s: SuggestionDTO) => (s.status === "NEEDS_APPROVAL" ? 0 : s.status === "SCHEDULED" ? 1 : 2);
  const pending = dto
    .filter((s) => s.status === "SCHEDULED" || s.status === "NEEDS_APPROVAL")
    .sort((a, b) => order(a) - order(b) || (a.publishAt ?? "").localeCompare(b.publishAt ?? ""));
  return { pending, recent: dto.filter((s) => s.status === "PUBLISHED" || s.status === "PRIVATE") };
}

/** A teammate's story that already tells the team about the same email or Slack thread. */
export interface AlreadyCovered {
  headline: string;
  /** Set when it's a published post; unset for another update still in the viewer's own digest. */
  postId: string | null;
  /** The viewer's own story, not a teammate's. */
  mine: boolean;
}

/**
 * A suggestion its owner kept private in the last week, opened again so they can share it after
 * all. Keeping it private let teammates on the same email or Slack thread get their own story,
 * so that is checked here, to warn before the team hears the same news twice.
 */
export async function openPrivateSuggestion(userId: string, suggestionId: string): Promise<{ suggestion: SuggestionDTO; alreadyCovered: AlreadyCovered | null } | null> {
  const { recent } = await listDigest(userId);
  const suggestion = recent.find((s) => s.id === suggestionId && s.status === "PRIVATE");
  if (!suggestion) return null;
  const records = await db.sourceEvent.findMany({
    where: { evidence: { some: { suggestionId } } },
    select: { id: true, provider: true, messageIds: true, ownerId: true, accessDomain: true },
  });
  const coverage = await mailCoverage(records);
  const other = coverage.stories.filter((x) => x.id !== suggestionId);
  // Only what the team can already see counts, and only it is named: a teammate's draft is
  // private to them, so their unpublished headlines never show here. The viewer's own drafts may.
  const published = other.find((x) => x.post && !x.post.hiddenAt);
  if (published) {
    // The story's owner, not its contributors: those are everyone on the thread, the viewer included.
    const mine = published.ownerId === userId;
    return { suggestion, alreadyCovered: { headline: published.post!.headline, postId: published.post!.id, mine } };
  }
  const ownDraft = other.find((x) => x.ownerId === userId && !x.post);
  return { suggestion, alreadyCovered: ownDraft ? { headline: ownDraft.headline, postId: null, mine: true } : null };
}

export async function digestCount(userId: string) {
  return db.suggestion.count({ where: { ownerId: userId, status: { in: ["SCHEDULED", "NEEDS_APPROVAL"] } } });
}
