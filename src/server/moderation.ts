import "server-only";
import { db } from "@/lib/db";
import { SocialError } from "@/server/social";

/**
 * The person a post belongs to: its author, or for a post Flingi wrote on its own, its reviewer
 * (whoever owned the draft). They can take it out of the feed themselves ("unshare").
 */
export function postOwnerId(post: { authorId: string | null; suggestion: { ownerId: string | null } | null }): string | null {
  return post.authorId ?? post.suggestion?.ownerId ?? null;
}

async function load(postId: string) {
  const post = await db.post.findUnique({ where: { id: postId }, select: { id: true, authorId: true, hiddenAt: true, hiddenById: true, suggestion: { select: { ownerId: true } } } });
  if (!post) throw new SocialError("Post not found", "not_found");
  return post;
}

async function isAdmin(userId: string) {
  const user = await db.user.findUnique({ where: { id: userId }, select: { role: true } });
  return user?.role === "ADMIN";
}

/**
 * Takes a post out of the feed for everyone. The post, its comments and reactions are kept,
 * so it can come back. Administrators can do this to any post ("hide"); a post's owner can do
 * it to their own ("unshare").
 */
export async function hidePost(userId: string, postId: string) {
  const post = await load(postId);
  const owner = postOwnerId(post) === userId;
  if (!owner && !(await isAdmin(userId))) throw new SocialError("Only the post's author or an administrator can take it down", "forbidden");
  if (post.hiddenAt) return; // already down
  const updated = await db.post.updateMany({ where: { id: postId, hiddenAt: null }, data: { hiddenAt: new Date(), hiddenById: userId } });
  if (updated.count === 0) return;
  await db.auditEvent.create({ data: { actorId: userId, action: owner ? "post.unshared" : "post.hidden", postId } });
}

/**
 * Puts a post back in the feed. Administrators can bring back any post; its owner can share it
 * again only if they took it down themselves. A post an administrator hid stays down until an
 * administrator says otherwise.
 */
export async function unhidePost(userId: string, postId: string) {
  const post = await load(postId);
  if (!post.hiddenAt) return;
  const owner = postOwnerId(post) === userId;
  const admin = await isAdmin(userId);
  if (!admin && !(owner && post.hiddenById === userId)) {
    throw new SocialError(owner ? "An administrator hid this post. Ask one to bring it back." : "Only administrators can bring back hidden posts", "forbidden");
  }
  const updated = await db.post.updateMany({ where: { id: postId, hiddenAt: { not: null } }, data: { hiddenAt: null, hiddenById: null } });
  if (updated.count === 0) return;
  await db.auditEvent.create({ data: { actorId: userId, action: owner && !admin ? "post.reshared" : "post.unhidden", postId } });
}
