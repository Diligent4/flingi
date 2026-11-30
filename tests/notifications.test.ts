import { beforeEach, describe, expect, it } from "vitest";
import { db, rootDb } from "@/lib/db";
import { runInWorkspace } from "@/lib/tenant";
import { addComment, deleteComment, editComment, toggleReaction } from "@/server/social";
import { listComments } from "@/server/feed";
import { listNotifications, markNotificationsSeen, unreadNotificationCount } from "@/server/notifications";
import { assignHandles, baseHandle, findMentions, mentionAtCaret, splitMentions } from "@/lib/mentions";
import { makeUser, makeWorkspace, resetDb } from "./helpers";

beforeEach(resetDb);

const HEART = "\u{2764}\u{FE0F}";
const PARTY = "\u{1F389}";

async function makePost(opts: { authorId?: string; contributorIds?: string[]; hidden?: boolean } = {}) {
  return db.post.create({
    data: {
      origin: opts.authorId ? "employee" : "system",
      sourceLabel: "Test",
      headline: "Retries resume where they stopped",
      summary: "Summary",
      body: "",
      authorId: opts.authorId ?? null,
      hiddenAt: opts.hidden ? new Date() : null,
      contributors: { create: (opts.contributorIds ?? []).map((userId) => ({ userId })) },
    },
  });
}

async function person(local: string) {
  return makeUser({ email: `${local}@pulse.test`, name: local[0].toUpperCase() + local.slice(1) });
}

describe("handles and mention parsing", () => {
  it("derives handles from emails, earliest keeps the bare one", () => {
    expect(baseHandle("Dana.Levi+feed@acme.com")).toBe("dana.levi");
    expect(baseHandle("'@x.com")).toBe("person");
    const t = (s: number) => new Date(2026, 0, 1, 0, 0, s);
    const handles = assignHandles([
      { id: "b", email: "dana@two.test", createdAt: t(2) },
      { id: "a", email: "dana@one.test", createdAt: t(1) },
      { id: "c", email: "dana@three.test", createdAt: t(3) },
    ]);
    expect([handles.get("a"), handles.get("b"), handles.get("c")]).toEqual(["dana", "dana2", "dana3"]);
  });

  it("finds mentions but not emails, and drops sentence punctuation", () => {
    expect(findMentions("thanks @Dana. and @tom-, cc dana@acme.com, (@priya)").map((m) => m.handle)).toEqual(["dana", "tom", "priya"]);
    expect(findMentions("@maya.k first")).toMatchObject([{ handle: "maya.k", start: 0, end: 7 }]);
  });

  it("only renders known handles as mentions", () => {
    const parts = splitMentions("hi @dana and @nobody", new Map([["dana", 1]]));
    expect(parts).toEqual([{ text: "hi " }, { text: "@dana", mention: 1 }, { text: " and @nobody" }]);
  });

  it("knows when the caret is in a mention", () => {
    expect(mentionAtCaret("hey @da", 7)).toEqual({ query: "da", start: 4 });
    expect(mentionAtCaret("@", 1)).toEqual({ query: "", start: 0 });
    expect(mentionAtCaret("mail dana@ac", 12)).toBeNull();
    expect(mentionAtCaret("hey @dana now", 13)).toBeNull();
  });
});

describe("mentions in comments", () => {
  it("records who a comment mentions, and returns them with the comment", async () => {
    const [maya, tom] = [await person("maya"), await person("tom")];
    const post = await makePost();
    await addComment(maya.id, post.id, "@tom can you look? @nobody");
    const [c] = await listComments(maya.id, post.id);
    expect(c.mentions.map((m) => [m.id, m.handle])).toEqual([[tom.id, "tom"]]);
  });

  it("doesn't resolve handles from another workspace", async () => {
    const maya = await person("maya");
    const other = await makeWorkspace("othercorp");
    await runInWorkspace(other.id, () => rootDb.user.create({ data: { email: "tom@othercorp.test", name: "Tom", workspaceId: other.id } }));
    const post = await makePost();
    await addComment(maya.id, post.id, "@tom are you there?");
    expect(await db.commentMention.count()).toBe(0);
  });

  it("an edit adds new mentions, drops removed ones, and doesn't notify again", async () => {
    const [maya, tom, priya] = [await person("maya"), await person("tom"), await person("priya")];
    const post = await makePost();
    const c = await addComment(maya.id, post.id, "@tom thoughts?");
    const first = await db.commentMention.findUniqueOrThrow({ where: { commentId_userId: { commentId: c.id, userId: tom.id } } });

    await markNotificationsSeen(tom.id, new Date());
    await editComment(maya.id, c.id, "@tom and @priya, thoughts?");
    const again = await db.commentMention.findUniqueOrThrow({ where: { commentId_userId: { commentId: c.id, userId: tom.id } } });
    expect(again.createdAt).toEqual(first.createdAt);
    expect(await unreadNotificationCount(tom.id)).toBe(0);
    expect(await unreadNotificationCount(priya.id)).toBe(1);

    await editComment(maya.id, c.id, "never mind");
    expect(await db.commentMention.count()).toBe(0);
  });
});

describe("notifications", () => {
  it("reactions on your posts, grouped per post, never your own", async () => {
    const [ana, maya, tom] = [await person("ana"), await person("maya"), await person("tom")];
    const post = await makePost({ authorId: ana.id, contributorIds: [ana.id] });
    await toggleReaction(maya.id, post.id, HEART);
    await toggleReaction(tom.id, post.id, PARTY);
    await toggleReaction(tom.id, post.id, HEART);
    await toggleReaction(ana.id, post.id, HEART);

    const { items, unread } = await listNotifications(ana.id);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "reactions", post: { id: post.id }, unread: true });
    if (items[0].kind !== "reactions") throw new Error();
    expect(items[0].people.map((p) => p.name)).toEqual(["Tom", "Maya"]);
    expect(new Set(items[0].emojis)).toEqual(new Set([HEART, PARTY]));
    expect(unread).toBe(1);
    expect(await unreadNotificationCount(ana.id)).toBe(1);
  });

  it("contributors on a story the pipeline wrote are notified too", async () => {
    const [ana, maya] = [await person("ana"), await person("maya")];
    const post = await makePost({ contributorIds: [ana.id] });
    await addComment(maya.id, post.id, "Nice work");
    const { items } = await listNotifications(ana.id);
    expect(items).toMatchObject([{ kind: "reply", actor: { id: maya.id }, excerpt: "Nice work" }]);
  });

  it("people unrelated to a post hear nothing unless mentioned", async () => {
    const [ana, maya, tom] = [await person("ana"), await person("maya"), await person("tom")];
    const post = await makePost({ authorId: ana.id, contributorIds: [ana.id] });
    await toggleReaction(maya.id, post.id, HEART);
    await addComment(maya.id, post.id, "Looks good");
    expect((await listNotifications(tom.id)).items).toHaveLength(0);

    await addComment(maya.id, post.id, "@tom you'll want this");
    expect((await listNotifications(tom.id)).items).toMatchObject([{ kind: "mention", actor: { id: maya.id } }]);
  });

  it("a reply that mentions you shows once, as the mention", async () => {
    const [ana, maya] = [await person("ana"), await person("maya")];
    const post = await makePost({ authorId: ana.id, contributorIds: [ana.id] });
    await addComment(maya.id, post.id, "@ana question for you");
    const { items, unread } = await listNotifications(ana.id);
    expect(items.map((n) => n.kind)).toEqual(["mention"]);
    expect(unread).toBe(1);
    expect(await unreadNotificationCount(ana.id)).toBe(1);
  });

  it("taking a reaction back or deleting a reply takes the notification with it", async () => {
    const [ana, maya] = [await person("ana"), await person("maya")];
    const post = await makePost({ authorId: ana.id, contributorIds: [ana.id] });
    await toggleReaction(maya.id, post.id, HEART);
    const c = await addComment(maya.id, post.id, "@ana hello");
    expect((await listNotifications(ana.id)).items).toHaveLength(2);
    await toggleReaction(maya.id, post.id, HEART);
    await deleteComment(maya.id, c.id);
    expect((await listNotifications(ana.id)).items).toHaveLength(0);
  });

  it("hidden posts bring no notifications", async () => {
    const [ana, maya, tom] = [await person("ana"), await person("maya"), await person("tom")];
    const post = await makePost({ authorId: ana.id, contributorIds: [ana.id] });
    await toggleReaction(maya.id, post.id, HEART);
    await addComment(maya.id, post.id, "@tom see this");
    await db.post.update({ where: { id: post.id }, data: { hiddenAt: new Date() } });
    expect((await listNotifications(ana.id)).items).toHaveLength(0);
    expect((await listNotifications(tom.id)).items).toHaveLength(0);
    expect(await unreadNotificationCount(tom.id)).toBe(0);
  });

  it("reading marks everything up to when the list was loaded, not what came after", async () => {
    const [ana, maya, tom] = [await person("ana"), await person("maya"), await person("tom")];
    const post = await makePost({ authorId: ana.id, contributorIds: [ana.id] });
    await addComment(maya.id, post.id, "First");
    const { loadedAt } = await listNotifications(ana.id);
    await new Promise((r) => setTimeout(r, 5));
    await addComment(tom.id, post.id, "Second");
    await markNotificationsSeen(ana.id, new Date(loadedAt));

    const { items, unread } = await listNotifications(ana.id);
    expect(items.map((n) => [n.kind === "reply" && n.excerpt, n.unread])).toEqual([
      ["Second", true],
      ["First", false],
    ]);
    expect(unread).toBe(1);
    expect(await unreadNotificationCount(ana.id)).toBe(1);

    // Never moves backwards.
    await markNotificationsSeen(ana.id, new Date(0));
    expect(await unreadNotificationCount(ana.id)).toBe(1);
  });

  it("a reaction group is unread when any of it is new", async () => {
    const [ana, maya, tom] = [await person("ana"), await person("maya"), await person("tom")];
    const post = await makePost({ authorId: ana.id, contributorIds: [ana.id] });
    await toggleReaction(maya.id, post.id, HEART);
    await markNotificationsSeen(ana.id, new Date());
    await new Promise((r) => setTimeout(r, 5));
    expect(await unreadNotificationCount(ana.id)).toBe(0);
    await toggleReaction(tom.id, post.id, PARTY);
    const { items } = await listNotifications(ana.id);
    expect(items).toMatchObject([{ kind: "reactions", unread: true }]);
    expect(await unreadNotificationCount(ana.id)).toBe(1);
  });
});
