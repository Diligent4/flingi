import { db } from "@/lib/db";
import { isSingleEmoji, type ReactionUse } from "@/components/reactions/reaction-set";
import { mentionedIds } from "@/server/people";

export class SocialError extends Error {
  constructor(
    message: string,
    public code: "not_found" | "forbidden" | "invalid",
  ) {
    super(message);
  }
}

const MAX_COMMENT = 2000;

function cleanBody(body: string) {
  const text = body.replace(/\r\n/g, "\n").trim();
  if (!text) throw new SocialError("Comment is empty", "invalid");
  if (text.length > MAX_COMMENT) throw new SocialError(`Comments are limited to ${MAX_COMMENT} characters`, "invalid");
  return text;
}

/** Hidden posts take no new reactions or comments. */
async function requirePost(postId: string) {
  const post = await db.post.findUnique({ where: { id: postId }, select: { id: true, hiddenAt: true } });
  if (!post || post.hiddenAt) throw new SocialError("Post not found", "not_found");
}

/** Adds the reaction if absent, removes it if present. One of each emoji per person per post. Any single emoji is allowed. */
export async function toggleReaction(userId: string, postId: string, emoji: string): Promise<"added" | "removed"> {
  if (!isSingleEmoji(emoji)) throw new SocialError("Reactions must be a single emoji", "invalid");
  await requirePost(postId);
  await noteSeen(userId, postId);
  const removed = await db.reaction.deleteMany({ where: { postId, userId, emoji } });
  if (removed.count > 0) return "removed";
  try {
    await db.reaction.create({ data: { postId, userId, emoji } });
  } catch (err) {
    if ((err as { code?: string }).code !== "P2002") throw err; // double click: already added
  }
  return "added";
}

/** Like toggleReaction, on a reply. The reply's post must be visible in this workspace. */
export async function toggleCommentReaction(userId: string, commentId: string, emoji: string): Promise<"added" | "removed"> {
  if (!isSingleEmoji(emoji)) throw new SocialError("Reactions must be a single emoji", "invalid");
  const comment = await db.comment.findUnique({ where: { id: commentId }, select: { postId: true } });
  if (!comment) throw new SocialError("Comment not found", "not_found");
  // Comments hang off posts; the scoped post lookup is what keeps this inside the workspace.
  await requirePost(comment.postId);
  const removed = await db.commentReaction.deleteMany({ where: { commentId, userId, emoji } });
  if (removed.count > 0) return "removed";
  try {
    await db.commentReaction.create({ data: { commentId, userId, emoji } });
  } catch (err) {
    if ((err as { code?: string }).code !== "P2002") throw err;
  }
  return "added";
}

export async function addComment(userId: string, postId: string, body: string) {
  await requirePost(postId);
  const comment = await db.comment.create({ data: { postId, authorId: userId, body: cleanBody(body) } });
  await syncMentions(comment.id, comment.body);
  await noteSeen(userId, postId);
  return comment;
}

/**
 * Records who a comment @mentions. Handles resolve through the workspace-scoped user list, so a handle from
 * another company never matches. On an edit, people still mentioned keep their original row (and aren't
 * notified again), newly mentioned people are added, and people no longer mentioned are dropped.
 */
async function syncMentions(commentId: string, body: string) {
  const ids = await mentionedIds([body]);
  await db.commentMention.deleteMany({ where: { commentId, userId: { notIn: ids } } });
  if (ids.length) await db.commentMention.createMany({ data: ids.map((userId) => ({ commentId, userId })), skipDuplicates: true });
}

/** Replying or reacting means the person has seen the post and everything on it so far. */
async function noteSeen(userId: string, postId: string) {
  const now = new Date();
  await db.postView.upsert({ where: { userId_postId: { userId, postId } }, create: { userId, postId, seenAt: now }, update: { seenAt: now } });
}

export async function editComment(userId: string, commentId: string, body: string) {
  const text = cleanBody(body);
  const updated = await db.comment.updateMany({ where: { id: commentId, authorId: userId }, data: { body: text, editedAt: new Date() } });
  if (updated.count === 0) await explainMissing(commentId);
  await syncMentions(commentId, text);
}

export async function deleteComment(userId: string, commentId: string) {
  const deleted = await db.comment.deleteMany({ where: { id: commentId, authorId: userId } });
  if (deleted.count === 0) await explainMissing(commentId);
}

async function explainMissing(commentId: string): Promise<never> {
  const exists = await db.comment.findUnique({ where: { id: commentId }, select: { id: true } });
  throw exists ? new SocialError("You can only change your own comments", "forbidden") : new SocialError("Comment not found", "not_found");
}

/** How many of a person's latest reactions shape their quick row, so it follows changing habits. */
const HISTORY_WINDOW = 200;

/** A person's recent reaction habits, for ordering their quick reaction row. */
export async function reactionHistory(userId: string): Promise<ReactionUse[]> {
  const rows = await db.reaction.findMany({
    where: { userId },
    select: { emoji: true, createdAt: true },
    orderBy: { createdAt: "desc" },
    take: HISTORY_WINDOW,
  });
  const byEmoji = new Map<string, ReactionUse>();
  for (const r of rows) {
    const use = byEmoji.get(r.emoji) ?? { emoji: r.emoji, count: 0, lastUsed: r.createdAt.getTime() };
    use.count++;
    byEmoji.set(r.emoji, use);
  }
  return [...byEmoji.values()];
}
