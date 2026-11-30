import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { addComment, deleteComment, toggleCommentReaction } from "@/server/social";
import { listComments } from "@/server/feed";
import { listNotifications, unreadNotificationCount } from "@/server/notifications";
import { makeUser, resetDb } from "./helpers";

beforeEach(resetDb);

const HEART = "\u{2764}\u{FE0F}";
const LAUGH = "\u{1F602}";

async function makePost() {
  return db.post.create({ data: { origin: "manual", sourceLabel: "T", headline: "Launch day", summary: "s", body: "" } });
}

describe("reactions on replies", () => {
  it("adds, groups and removes, one of each emoji per person", async () => {
    const [ana, bob, cara] = [await makeUser({ name: "Ana" }), await makeUser({ name: "Bob" }), await makeUser({ name: "Cara" })];
    const post = await makePost();
    const reply = await addComment(ana.id, post.id, "We did it");
    expect(await toggleCommentReaction(bob.id, reply.id, HEART)).toBe("added");
    expect(await toggleCommentReaction(cara.id, reply.id, HEART)).toBe("added");
    expect(await toggleCommentReaction(cara.id, reply.id, LAUGH)).toBe("added");

    let [c] = await listComments(bob.id, post.id);
    expect(c.reactions).toEqual([
      { emoji: HEART, count: 2, mine: true, people: ["Bob", "Cara"] },
      { emoji: LAUGH, count: 1, mine: false, people: ["Cara"] },
    ]);

    expect(await toggleCommentReaction(bob.id, reply.id, HEART)).toBe("removed");
    [c] = await listComments(bob.id, post.id);
    expect(c.reactions[0]).toMatchObject({ emoji: HEART, count: 1, mine: false });
  });

  it("rejects non-emoji, and replies on hidden posts", async () => {
    const [ana, bob] = [await makeUser(), await makeUser()];
    const post = await makePost();
    const reply = await addComment(ana.id, post.id, "Hi");
    await expect(toggleCommentReaction(bob.id, reply.id, "nope")).rejects.toMatchObject({ code: "invalid" });
    await db.post.update({ where: { id: post.id }, data: { hiddenAt: new Date() } });
    await expect(toggleCommentReaction(bob.id, reply.id, HEART)).rejects.toMatchObject({ code: "not_found" });
  });

  it("tells the reply's author, grouped per reply, never for their own reactions", async () => {
    const [ana, bob, cara] = [await makeUser({ name: "Ana" }), await makeUser({ name: "Bob" }), await makeUser({ name: "Cara" })];
    const post = await makePost();
    const reply = await addComment(ana.id, post.id, "Shipped the fix");
    await toggleCommentReaction(ana.id, reply.id, HEART);
    await toggleCommentReaction(bob.id, reply.id, HEART);
    await toggleCommentReaction(cara.id, reply.id, LAUGH);

    const { items } = await listNotifications(ana.id);
    expect(items).toMatchObject([{ kind: "comment_reactions", commentId: reply.id, excerpt: "Shipped the fix", unread: true }]);
    if (items[0].kind !== "comment_reactions") throw new Error();
    expect(items[0].people.map((p) => p.name).sort()).toEqual(["Bob", "Cara"]);
    expect(await unreadNotificationCount(ana.id)).toBe(1);

    await deleteComment(ana.id, reply.id);
    expect((await listNotifications(ana.id)).items).toHaveLength(0);
  });
});
