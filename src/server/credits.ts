import { db } from "@/lib/db";
import { SocialError } from "@/server/social";

/**
 * "They worked on this too." Anyone can suggest crediting a teammate a post left out; the post's author confirms.
 * A post Flingi wrote on its own has no author, so its reviewer (whoever owned the draft) confirms instead.
 * Administrators can always confirm. Confirming adds the person as a contributor, which makes the post theirs
 * for notifications, their posts filter and so on. Someone who may confirm credits people directly.
 */

interface PostForCredit {
  id: string;
  authorId: string | null;
  suggestion: { ownerId: string | null } | null;
}

/** Who confirms credit on a post. */
export function mayDecideCredit(post: PostForCredit, viewer: { id: string; role: string }) {
  if (viewer.role === "ADMIN") return true;
  if (post.authorId) return post.authorId === viewer.id;
  return post.suggestion?.ownerId === viewer.id;
}

async function loadPost(postId: string) {
  // Through the post, so a post from another workspace is never found.
  const post = await db.post.findUnique({
    where: { id: postId },
    select: { id: true, hiddenAt: true, authorId: true, suggestion: { select: { ownerId: true } }, contributors: { select: { userId: true } } },
  });
  if (!post || post.hiddenAt) throw new SocialError("Post not found", "not_found");
  return post;
}

async function viewer(userId: string) {
  const v = await db.user.findUnique({ where: { id: userId }, select: { id: true, role: true } });
  if (!v) throw new SocialError("Not signed in", "forbidden");
  return v;
}

export async function suggestCredit(viewerId: string, postId: string, userId: string): Promise<"suggested" | "credited"> {
  const [post, me, person] = await Promise.all([loadPost(postId), viewer(viewerId), db.user.findUnique({ where: { id: userId }, select: { id: true } })]);
  if (!person) throw new SocialError("Person not found", "not_found");
  if (post.authorId === userId || post.contributors.some((c) => c.userId === userId)) throw new SocialError("They're already credited on this post", "invalid");

  const existing = await db.creditSuggestion.findUnique({ where: { postId_userId: { postId, userId } } });
  const direct = mayDecideCredit(post, me);
  if (existing?.status === "PENDING" && !direct) return "suggested";
  if (existing?.status === "DECLINED" && !direct) throw new SocialError("Someone already suggested them, and the author left it", "invalid");

  const now = new Date();
  await db.$transaction(async (tx) => {
    const data = direct
      ? { suggestedById: existing?.suggestedById ?? viewerId, status: "ACCEPTED" as const, decidedById: viewerId, decidedAt: now }
      : { suggestedById: viewerId, status: "PENDING" as const, decidedById: null, decidedAt: null };
    await tx.creditSuggestion.upsert({ where: { postId_userId: { postId, userId } }, create: { postId, userId, ...data }, update: data });
    if (direct) await tx.postContributor.createMany({ data: [{ postId, userId }], skipDuplicates: true });
  });
  return direct ? "credited" : "suggested";
}

export async function decideCredit(viewerId: string, creditId: string, accept: boolean) {
  const credit = await db.creditSuggestion.findUnique({ where: { id: creditId } });
  if (!credit) throw new SocialError("Suggestion not found", "not_found");
  const [post, me] = await Promise.all([loadPost(credit.postId), viewer(viewerId)]);
  if (!mayDecideCredit(post, me)) throw new SocialError("Only the post's author can confirm credit", "forbidden");
  if (credit.status !== "PENDING") return;
  await db.$transaction(async (tx) => {
    const updated = await tx.creditSuggestion.updateMany({
      where: { id: creditId, status: "PENDING" },
      data: { status: accept ? "ACCEPTED" : "DECLINED", decidedById: viewerId, decidedAt: new Date() },
    });
    if (accept && updated.count) await tx.postContributor.createMany({ data: [{ postId: credit.postId, userId: credit.userId }], skipDuplicates: true });
  });
}
