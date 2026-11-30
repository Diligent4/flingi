import { db } from "@/lib/db";
import { requireWorkspaceId } from "@/lib/tenant";
import type { CommentNotificationDTO, CommentReactionNotificationDTO, CreditNotificationDTO, NotificationDTO, PersonDTO, PostMentionNotificationDTO, ReactionNotificationDTO } from "@/lib/dto";
import { plainMentions } from "@/lib/mentions";
import { handleIndex } from "@/server/people";

/**
 * Notifications: what other people did on the viewer's posts (reactions and replies) and replies (reactions), comments or posts
 * anywhere that @mention them, and credit: someone suggesting a person be credited on the viewer's post, and the
 * viewer being credited on someone else's. "The viewer's posts" are the ones they wrote or are credited on, since a story the pipeline
 * writes about someone's work names them as a contributor rather than the author.
 *
 * Reactions and replies are read straight from their own tables rather than copied into notification rows, so
 * taking a reaction back, deleting a reply or hiding a post takes the notification with it. Anything newer than
 * the person's notificationsSeenAt is unread.
 */

const DAY_MS = 24 * 3600 * 1000;
/** How far back the list goes. */
const WINDOW_MS = 30 * DAY_MS;
/** At most this many rows of each kind are read, and this many notifications shown. */
const FETCH = 200;
const LIMIT = 40;
const EXCERPT = 140;

const personFields = { id: true, name: true, title: true, avatarUrl: true, avatarHue: true } as const;
const postFields = { id: true, headline: true } as const;

/** Published posts that @mention the viewer, other than their own. */
function mentionsInPosts(userId: string) {
  return { userId, post: { hiddenAt: null, OR: [{ authorId: null }, { authorId: { not: userId } }] } };
}

/**
 * Pending credit suggestions the viewer is asked to confirm: on posts they wrote, or reviewed if Flingi wrote
 * them. A post with neither an author nor a reviewer goes to administrators, so nobody's suggestion is stuck.
 */
function creditRequests(userId: string, isAdmin: boolean, workspaceId: string) {
  const whose: object[] = [{ authorId: userId }, { authorId: null, suggestion: { is: { ownerId: userId } } }];
  if (isAdmin) whose.push({ authorId: null, OR: [{ suggestion: { is: null } }, { suggestion: { is: { ownerId: null } } }] });
  // CreditSuggestion isn't workspace-scoped, and the administrators' branch names no person, so the post's
  // workspace has to be stated here: without it an administrator saw ownerless posts from every workspace.
  return { status: "PENDING" as const, suggestedById: { not: userId }, post: { workspaceId, hiddenAt: null, OR: whose } };
}

/** The viewer credited on someone's post by someone else. */
function creditedMe(userId: string) {
  return { userId, status: "ACCEPTED" as const, decidedById: { not: userId }, post: { hiddenAt: null } };
}

/** Others' reactions on the viewer's replies, on posts that aren't hidden. */
function reactionsOnMyReplies(userId: string) {
  return { userId: { not: userId }, comment: { authorId: userId, post: { hiddenAt: null } } };
}

/** Posts that are the viewer's: written by them or crediting them, and not hidden. */
function theirPosts(userId: string) {
  return { hiddenAt: null, OR: [{ authorId: userId }, { contributors: { some: { userId } } }] };
}

function excerpt(body: string) {
  const line = body.replace(/\s+/g, " ").trim();
  return line.length > EXCERPT ? `${line.slice(0, EXCERPT - 1).trimEnd()}…` : line;
}

async function viewerState(userId: string) {
  const me = await db.user.findUnique({ where: { id: userId }, select: { notificationsSeenAt: true, role: true } });
  return { seen: me?.notificationsSeenAt ?? null, isAdmin: me?.role === "ADMIN" };
}

export async function listNotifications(userId: string, now = new Date()): Promise<{ items: NotificationDTO[]; unread: number; loadedAt: string }> {
  const { seen, isAdmin } = await viewerState(userId);
  const since = new Date(now.getTime() - WINDOW_MS);
  const isUnread = (at: Date) => !seen || at > seen;

  const [reactions, replies, mentions, postMentions, requests, credited, replyReactions] = await Promise.all([
    db.reaction.findMany({
      where: { userId: { not: userId }, createdAt: { gte: since }, post: theirPosts(userId) },
      select: { emoji: true, createdAt: true, user: { select: personFields }, post: { select: postFields } },
      orderBy: { createdAt: "desc" },
      take: FETCH,
    }),
    db.comment.findMany({
      where: { authorId: { not: userId }, createdAt: { gte: since }, post: theirPosts(userId) },
      select: { id: true, body: true, createdAt: true, author: { select: personFields }, post: { select: postFields } },
      orderBy: { createdAt: "desc" },
      take: FETCH,
    }),
    db.commentMention.findMany({
      where: { userId, createdAt: { gte: since }, comment: { authorId: { not: userId }, post: { hiddenAt: null } } },
      select: { createdAt: true, comment: { select: { id: true, body: true, author: { select: personFields }, post: { select: postFields } } } },
      orderBy: { createdAt: "desc" },
      take: FETCH,
    }),
    db.postMention.findMany({
      where: { ...mentionsInPosts(userId), createdAt: { gte: since } },
      select: { createdAt: true, post: { select: { ...postFields, sourceLabel: true, author: { select: personFields } } } },
      orderBy: { createdAt: "desc" },
      take: FETCH,
    }),
    db.creditSuggestion.findMany({
      where: { ...creditRequests(userId, isAdmin, await requireWorkspaceId()), createdAt: { gte: since } },
      select: { id: true, createdAt: true, user: { select: personFields }, suggestedBy: { select: personFields }, post: { select: postFields } },
      orderBy: { createdAt: "desc" },
      take: FETCH,
    }),
    db.creditSuggestion.findMany({
      where: { ...creditedMe(userId), decidedAt: { gte: since } },
      select: { id: true, decidedAt: true, decidedById: true, user: { select: personFields }, post: { select: postFields } },
      orderBy: { decidedAt: "desc" },
      take: FETCH,
    }),
    db.commentReaction.findMany({
      where: { ...reactionsOnMyReplies(userId), createdAt: { gte: since } },
      select: { emoji: true, createdAt: true, user: { select: personFields }, comment: { select: { id: true, body: true, post: { select: postFields } } } },
      orderBy: { createdAt: "desc" },
      take: FETCH,
    }),
  ]);

  // One row per post for reactions: "Maya and Tom reacted to ...".
  const groups = new Map<string, { post: { id: string; headline: string }; people: Map<string, PersonDTO>; emojis: Set<string>; at: Date; unread: boolean }>();
  for (const r of reactions) {
    const g = groups.get(r.post.id) ?? { post: r.post, people: new Map(), emojis: new Set(), at: r.createdAt, unread: false };
    if (!g.people.has(r.user.id)) g.people.set(r.user.id, r.user);
    g.emojis.add(r.emoji);
    g.unread ||= isUnread(r.createdAt);
    groups.set(r.post.id, g);
  }
  const reactionItems = [...groups.values()].map<ReactionNotificationDTO>((g) => ({
    kind: "reactions",
    key: `reactions:${g.post.id}`,
    post: g.post,
    at: g.at.toISOString(),
    unread: g.unread,
    people: [...g.people.values()],
    emojis: [...g.emojis],
  }));

  // A reply that also mentions the viewer shows once, as the mention.
  const mentioned = new Set(mentions.map((m) => m.comment.id));
  const commentItems: CommentNotificationDTO[] = [
    ...mentions.map<CommentNotificationDTO>((m) => ({
      kind: "mention",
      key: `mention:${m.comment.id}`,
      post: m.comment.post,
      at: m.createdAt.toISOString(),
      unread: isUnread(m.createdAt),
      actor: m.comment.author,
      commentId: m.comment.id,
      excerpt: excerpt(m.comment.body),
    })),
    ...replies
      .filter((c) => !mentioned.has(c.id))
      .map<CommentNotificationDTO>((c) => ({
        kind: "reply",
        key: `reply:${c.id}`,
        post: c.post,
        at: c.createdAt.toISOString(),
        unread: isUnread(c.createdAt),
        actor: c.author,
        commentId: c.id,
        excerpt: excerpt(c.body),
      })),
  ];

  const postMentionItems = postMentions.map<PostMentionNotificationDTO>((m) => ({
    kind: "post_mention",
    key: `post_mention:${m.post.id}`,
    post: { id: m.post.id, headline: m.post.headline },
    at: m.createdAt.toISOString(),
    unread: isUnread(m.createdAt),
    actor: m.post.author,
    sourceLabel: m.post.sourceLabel,
  }));

  const deciders = new Map(
    credited.length
      ? (await db.user.findMany({ where: { id: { in: [...new Set(credited.map((c) => c.decidedById!))] } }, select: personFields })).map((u) => [u.id, u])
      : [],
  );
  const creditItems: CreditNotificationDTO[] = [
    ...requests.map<CreditNotificationDTO>((c) => ({
      kind: "credit_request",
      key: `credit_request:${c.id}`,
      post: c.post,
      at: c.createdAt.toISOString(),
      unread: isUnread(c.createdAt),
      actor: c.suggestedBy,
      person: c.user,
    })),
    ...credited
      .filter((c) => deciders.has(c.decidedById!))
      .map<CreditNotificationDTO>((c) => ({
        kind: "credited",
        key: `credited:${c.id}`,
        post: c.post,
        at: c.decidedAt!.toISOString(),
        unread: isUnread(c.decidedAt!),
        actor: deciders.get(c.decidedById!)!,
        person: c.user,
      })),
  ];

  // One row per reply for reactions on the viewer's replies.
  const replyGroups = new Map<string, CommentReactionNotificationDTO>();
  for (const r of replyReactions) {
    const g = replyGroups.get(r.comment.id) ?? {
      kind: "comment_reactions" as const,
      key: `comment_reactions:${r.comment.id}`,
      post: r.comment.post,
      at: r.createdAt.toISOString(),
      unread: false,
      people: [],
      emojis: [],
      commentId: r.comment.id,
      excerpt: excerpt(r.comment.body),
    };
    if (!g.people.some((p) => p.id === r.user.id)) g.people.push(r.user);
    if (!g.emojis.includes(r.emoji)) g.emojis.push(r.emoji);
    g.unread ||= isUnread(r.createdAt);
    replyGroups.set(r.comment.id, g);
  }

  const all = [...reactionItems, ...replyGroups.values(), ...commentItems, ...postMentionItems, ...creditItems].sort((a, b) => b.at.localeCompare(a.at));
  const items = all.slice(0, LIMIT);
  // Headlines can @mention people; the list shows them as names.
  if (items.some((n) => n.post.headline.includes("@"))) {
    const index = await handleIndex();
    for (const n of items) n.post = { ...n.post, headline: plainMentions(n.post.headline, index) };
  }
  return { items, unread: all.filter((n) => n.unread).length, loadedAt: now.toISOString() };
}

/** How many notifications are unread, for the header. Counts the same way as listNotifications, reading less. */
export async function unreadNotificationCount(userId: string, now = new Date()) {
  const { seen, isAdmin } = await viewerState(userId);
  const windowStart = new Date(now.getTime() - WINDOW_MS);
  const since = seen && seen > windowStart ? seen : windowStart;
  const after = seen && seen > windowStart ? { gt: since } : { gte: since };
  const [reactionPosts, replies, mentions, postMentions, requests, credited, replyReactions] = await Promise.all([
    db.reaction.findMany({ where: { userId: { not: userId }, createdAt: after, post: theirPosts(userId) }, select: { postId: true }, distinct: ["postId"], take: FETCH }),
    db.comment.findMany({ where: { authorId: { not: userId }, createdAt: after, post: theirPosts(userId) }, select: { id: true }, take: FETCH }),
    db.commentMention.findMany({ where: { userId, createdAt: after, comment: { authorId: { not: userId }, post: { hiddenAt: null } } }, select: { commentId: true }, take: FETCH }),
    db.postMention.count({ where: { ...mentionsInPosts(userId), createdAt: after } }),
    db.creditSuggestion.count({ where: { ...creditRequests(userId, isAdmin, await requireWorkspaceId()), createdAt: after } }),
    db.creditSuggestion.count({ where: { ...creditedMe(userId), decidedAt: after } }),
    db.commentReaction.findMany({ where: { ...reactionsOnMyReplies(userId), createdAt: after }, select: { commentId: true }, distinct: ["commentId"], take: FETCH }),
  ]);
  // A reply that mentions the viewer is one notification. Its mention is never older than the reply, so it's in `mentions`.
  const mentioned = new Set(mentions.map((m) => m.commentId));
  return reactionPosts.length + replies.filter((r) => !mentioned.has(r.id)).length + mentions.length + Math.min(postMentions, FETCH) + Math.min(requests, FETCH) + Math.min(credited, FETCH) + replyReactions.length;
}

/**
 * Marks notifications read up to when the list was loaded, so anything that arrived while it was open stays unread.
 * Never moves backwards, and never past now.
 */
export async function markNotificationsSeen(userId: string, upTo: Date, now = new Date()) {
  const at = upTo > now ? now : upTo;
  await db.user.updateMany({ where: { id: userId, OR: [{ notificationsSeenAt: null }, { notificationsSeenAt: { lt: at } }] }, data: { notificationsSeenAt: at } });
}
