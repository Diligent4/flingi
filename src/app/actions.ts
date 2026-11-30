"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUserForAction } from "@/server/session";
import { addComment, deleteComment, editComment, toggleCommentReaction, toggleReaction, SocialError } from "@/server/social";
import { hidePost, unhidePost } from "@/server/moderation";
import { MAX_REACTION_LENGTH } from "@/components/reactions/reaction-set";
import { editSuggestion, keepPrivate, shareNow, reconcileOwnerSuggestions, PublishError } from "@/server/publishing";
import { getPost, listComments, listEarlier, listFeed, markSeen, openPrivateSuggestion } from "@/server/feed";
import { decideCredit, suggestCredit } from "@/server/credits";
import type { CommentDTO } from "@/lib/dto";
import { publishManualPost } from "@/server/manual";
import { VisualSpec } from "@/server/ai/schemas";
import { completeWelcome } from "@/server/welcome";
import { Detail } from "@/server/rules";
import { listNotifications, markNotificationsSeen } from "@/server/notifications";
import { mentionablePeople } from "@/server/people";

export type ActionResult<T = undefined> = { ok: true; data?: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    if (err instanceof SocialError || err instanceof PublishError) return { ok: false, error: err.message };
    if (err instanceof z.ZodError) return { ok: false, error: "Please check the fields and try again" };
    console.error(err);
    return { ok: false, error: "Something went wrong. Please try again." };
  }
}

const id = z.string().min(1).max(64);

export async function toggleReactionAction(postId: string, emoji: string) {
  return run(async () => {
    const user = await requireUserForAction();
    const result = await toggleReaction(user.id, id.parse(postId), z.string().max(MAX_REACTION_LENGTH).parse(emoji));
    // No revalidatePath here or for comments: reacting or replying marks the post read, and
    // re-rendering the feed would move it to "Already read" under the reader's finger. The
    // reaction bar and comments update themselves; the feed reorders on the next visit.
    return result;
  });
}

export async function toggleCommentReactionAction(commentId: string, emoji: string) {
  return run(async () => {
    const user = await requireUserForAction();
    return toggleCommentReaction(user.id, id.parse(commentId), z.string().max(MAX_REACTION_LENGTH).parse(emoji));
  });
}

export async function hidePostAction(postId: string) {
  return run(async () => {
    const user = await requireUserForAction();
    await hidePost(user.id, id.parse(postId));
    revalidatePath("/");
  });
}

export async function unhidePostAction(postId: string) {
  return run(async () => {
    const user = await requireUserForAction();
    await unhidePost(user.id, id.parse(postId));
    revalidatePath("/");
  });
}

export async function loadFeedPageAction(cursor: string, topic?: string, personId?: string) {
  return run(async () => {
    const user = await requireUserForAction();
    return listFeed(user.id, { cursor: id.parse(cursor), topic: topic?.slice(0, 80), personId: personId ? id.parse(personId) : undefined });
  });
}

/** The archive part of the home feed, a page at a time. */
export async function loadEarlierAction(cursor: string) {
  return run(async () => {
    const user = await requireUserForAction();
    return listEarlier(user.id, { cursor: id.parse(cursor) });
  });
}

/** Posts that have been on the viewer's screen long enough to read. No revalidation: the page shouldn't reshuffle while it's being read. */
export async function markSeenAction(postIds: string[]) {
  return run(async () => {
    const user = await requireUserForAction();
    return markSeen(user.id, z.array(id).max(50).parse(postIds));
  });
}

export async function loadCommentsAction(postId: string): Promise<ActionResult<CommentDTO[]>> {
  return run(async () => {
    const user = await requireUserForAction();
    return listComments(user.id, id.parse(postId));
  });
}

export async function addCommentAction(postId: string, body: string) {
  return run(async () => {
    const user = await requireUserForAction();
    await addComment(user.id, id.parse(postId), z.string().parse(body));
    return listComments(user.id, postId);
  });
}

export async function editCommentAction(postId: string, commentId: string, body: string) {
  return run(async () => {
    const user = await requireUserForAction();
    await editComment(user.id, id.parse(commentId), z.string().parse(body));
    return listComments(user.id, id.parse(postId));
  });
}

export async function deleteCommentAction(postId: string, commentId: string) {
  return run(async () => {
    const user = await requireUserForAction();
    await deleteComment(user.id, id.parse(commentId));
    return listComments(user.id, id.parse(postId));
  });
}

/** The viewer's notifications. Opening the list doesn't mark them read; markNotificationsSeenAction does. */
export async function loadNotificationsAction() {
  return run(async () => {
    const user = await requireUserForAction();
    return listNotifications(user.id);
  });
}

/** Marks notifications read up to when the list was loaded. No revalidation: the open list keeps its unread dots. */
export async function markNotificationsSeenAction(loadedAt: string) {
  return run(async () => {
    const user = await requireUserForAction();
    await markNotificationsSeen(user.id, z.coerce.date().parse(loadedAt));
  });
}

/** Everyone in the workspace with their @handle, for mention autocomplete. */
export async function mentionablePeopleAction() {
  return run(async () => {
    await requireUserForAction();
    return mentionablePeople();
  });
}

/** Who's credited on a post and what's waiting, after a credit change. */
async function creditState(viewerId: string, postId: string) {
  const post = await getPost(viewerId, postId);
  return post ? { contributors: post.contributors, credits: post.credits, canDecideCredit: post.canDecideCredit } : null;
}

/** "They worked on this too." Credits them straight away when the viewer confirms credit on this post. */
export async function suggestCreditAction(postId: string, userId: string) {
  return run(async () => {
    const user = await requireUserForAction();
    const outcome = await suggestCredit(user.id, id.parse(postId), id.parse(userId));
    return { outcome, state: await creditState(user.id, postId) };
  });
}

export async function decideCreditAction(postId: string, creditId: string, accept: boolean) {
  return run(async () => {
    const user = await requireUserForAction();
    await decideCredit(user.id, id.parse(creditId), z.boolean().parse(accept));
    return creditState(user.id, id.parse(postId));
  });
}

export async function shareNowAction(suggestionId: string, revision: number) {
  return run(async () => {
    const user = await requireUserForAction();
    const post = await shareNow(user.id, id.parse(suggestionId), z.number().int().parse(revision));
    revalidatePath("/");
    revalidatePath("/digest");
    return post.id;
  });
}

export async function keepPrivateAction(suggestionId: string) {
  return run(async () => {
    const user = await requireUserForAction();
    await keepPrivate(user.id, id.parse(suggestionId));
    revalidatePath("/digest");
  });
}

/** Opens a suggestion the viewer kept private this week, so they can share it after all. */
export async function openPrivateSuggestionAction(suggestionId: string) {
  return run(async () => {
    const user = await requireUserForAction();
    const found = await openPrivateSuggestion(user.id, id.parse(suggestionId));
    if (!found) throw new PublishError("This can no longer be shared from here", "not_found");
    return found;
  });
}

const EditSchema = z.object({
  headline: z.string().trim().min(4).max(140),
  summary: z.string().trim().min(10).max(1200),
  body: z.string().trim().max(8000),
  whyItMatters: z.string().trim().max(600).nullable(),
});

export async function editSuggestionAction(suggestionId: string, revision: number, fields: z.infer<typeof EditSchema>) {
  return run(async () => {
    const user = await requireUserForAction();
    const s = await editSuggestion(user.id, id.parse(suggestionId), EditSchema.parse(fields), z.number().int().parse(revision));
    revalidatePath("/digest");
    return { revision: s.revision, status: s.status };
  });
}

const ManualSchema = z.object({
  headline: z.string().trim().min(4).max(140),
  summary: z.string().trim().min(10).max(1200),
  body: z.string().trim().max(8000),
  whyItMatters: z.string().trim().max(600).nullable(),
  visual: VisualSpec.nullable(),
  topics: z.array(z.string().max(48)).max(4),
  referenceIds: z.array(z.string().max(64)).max(10),
});

export async function publishPostAction(input: z.infer<typeof ManualSchema>) {
  return run(async () => {
    const user = await requireUserForAction();
    const post = await publishManualPost(user.id, ManualSchema.parse(input));
    revalidatePath("/");
    return post.id;
  });
}

const Providers = z.array(z.enum(["GITHUB", "SLACK", "READAI", "GMAIL", "HUBSPOT", "LINEAR", "JIRA", "GCAL"]));

export async function updatePreferencesAction(autoPublish: boolean, disabledOn: string[]) {
  return run(async () => {
    const user = await requireUserForAction();
    await db.user.update({
      where: { id: user.id },
      data: { autoPublish: z.boolean().parse(autoPublish), autoPublishDisabledOn: Providers.parse(disabledOn) },
    });
    await db.auditEvent.create({ data: { actorId: user.id, action: "preferences.updated", data: { autoPublish, disabledOn } } });
    // Takes effect on pending suggestions immediately, not only at publication time.
    await reconcileOwnerSuggestions(user.id);
    revalidatePath("/digest");
    revalidatePath("/settings");
  });
}

/** Switches Slack pings about new suggestions in the viewer's digest on or off. */
export async function updateDigestPingsAction(on: boolean) {
  return run(async () => {
    const user = await requireUserForAction();
    const value = z.boolean().parse(on);
    await db.user.update({ where: { id: user.id }, data: { digestPings: value } });
    await db.auditEvent.create({ data: { actorId: user.id, action: "preferences.digest_pings", data: { on: value } } });
    revalidatePath("/settings");
  });
}

/** Finishes the first-login walkthrough (or a replay of it) with the choices made in it. */
export async function completeWelcomeAction(autoPublish: boolean, privateDetail: string) {
  return run(async () => {
    const user = await requireUserForAction();
    const result = await completeWelcome(user.id, { autoPublish: z.boolean().parse(autoPublish), privateDetail: Detail.parse(privateDetail) });
    revalidatePath("/", "layout");
    return result;
  });
}
