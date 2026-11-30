import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { addComment, deleteComment, editComment, reactionHistory, toggleReaction } from "@/server/social";
import { getPost, listComments } from "@/server/feed";
import { DEFAULT_REACTIONS, isSingleEmoji, rankQuickReactions } from "@/components/reactions/reaction-set";
import { makeUser, resetDb } from "./helpers";

beforeEach(resetDb);

async function makePost() {
  return db.post.create({ data: { origin: "manual", sourceLabel: "Test", headline: "Hello", summary: "World", body: "" } });
}

describe("reactions", () => {
  it("adds, counts and removes, one per person per emoji", async () => {
    const [a, b] = [await makeUser(), await makeUser()];
    const post = await makePost();
    const heart = DEFAULT_REACTIONS[1].emoji;
    expect(await toggleReaction(a.id, post.id, heart)).toBe("added");
    expect(await toggleReaction(b.id, post.id, heart)).toBe("added");
    expect(await toggleReaction(a.id, post.id, DEFAULT_REACTIONS[0].emoji)).toBe("added");

    let dto = await getPost(a.id, post.id);
    expect(dto!.reactions.find((r) => r.emoji === heart)).toMatchObject({ count: 2, mine: true });

    expect(await toggleReaction(a.id, post.id, heart)).toBe("removed");
    dto = await getPost(a.id, post.id);
    expect(dto!.reactions.find((r) => r.emoji === heart)).toMatchObject({ count: 1, mine: false });
  });

  it("survives a double click without duplicating", async () => {
    const a = await makeUser();
    const post = await makePost();
    await Promise.all([toggleReaction(a.id, post.id, DEFAULT_REACTIONS[0].emoji), toggleReaction(a.id, post.id, DEFAULT_REACTIONS[0].emoji)]);
    expect(await db.reaction.count()).toBeLessThanOrEqual(1);
  });

  it("rejects anything that isn't a single emoji", async () => {
    const a = await makeUser();
    const post = await makePost();
    for (const bad of ["<script>", "", "ok", "\u{1F44D}\u{1F44D}", "\u{1F44D} ", "a\u{1F44D}", "7", "\u{200D}"]) {
      await expect(toggleReaction(a.id, post.id, bad), JSON.stringify(bad)).rejects.toMatchObject({ code: "invalid" });
    }
  });

  it("accepts any single emoji, not only the defaults", async () => {
    const a = await makeUser();
    const post = await makePost();
    const any = [
      "\u{1F602}", // face with tears of joy
      "\u{1F44B}\u{1F3FD}", // waving hand, medium skin tone
      "\u{1F469}\u{200D}\u{1F4BB}", // woman technologist (ZWJ)
      "\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}\u{200D}\u{1F466}", // family
      "\u{1F1EE}\u{1F1F1}", // flag
      "1\u{FE0F}\u{20E3}", // keycap
      "\u{2764}\u{FE0F}\u{200D}\u{1F525}", // heart on fire
      "\u{1FAE9}", // face with bags under eyes (Emoji 16)
    ];
    for (const emoji of any) {
      expect(isSingleEmoji(emoji), emoji).toBe(true);
      expect(await toggleReaction(a.id, post.id, emoji)).toBe("added");
    }
    expect((await getPost(a.id, post.id))!.reactions).toHaveLength(any.length);
  });
});

describe("quick reaction row", () => {
  const [thumbs, heart, celebrate] = DEFAULT_REACTIONS.map((r) => r.emoji);
  const laugh = "\u{1F602}";
  const fire = "\u{1F525}";

  it("starts with the defaults", () => {
    expect(rankQuickReactions([])).toEqual(DEFAULT_REACTIONS.map((r) => r.emoji));
  });

  it("puts a person's most used emoji first, newest wins ties, and tops up with defaults", () => {
    const row = rankQuickReactions([
      { emoji: heart, count: 1, lastUsed: 1 },
      { emoji: laugh, count: 5, lastUsed: 2 },
      { emoji: fire, count: 1, lastUsed: 3 },
    ]);
    expect(row.slice(0, 3)).toEqual([laugh, fire, heart]);
    expect(row).toHaveLength(6);
    expect(row).toContain(thumbs);
    expect(new Set(row).size).toBe(6);
  });

  it("is built from what the person actually reacted with", async () => {
    const [a, b] = [await makeUser(), await makeUser()];
    const posts = [await makePost(), await makePost(), await makePost()];
    for (const p of posts) await toggleReaction(a.id, p.id, laugh);
    await toggleReaction(a.id, posts[0].id, celebrate);
    await toggleReaction(b.id, posts[0].id, fire); // someone else's habits don't count

    const row = rankQuickReactions(await reactionHistory(a.id));
    expect(row.slice(0, 2)).toEqual([laugh, celebrate]);
    expect(row).not.toContain(fire);
  });
});

describe("comments", () => {
  it("lets authors edit and delete their own comments only", async () => {
    const [author, other] = [await makeUser(), await makeUser()];
    const post = await makePost();
    const c = await addComment(author.id, post.id, "  First!  ");
    expect(c.body).toBe("First!");

    await expect(editComment(other.id, c.id, "hacked")).rejects.toMatchObject({ code: "forbidden" });
    await expect(deleteComment(other.id, c.id)).rejects.toMatchObject({ code: "forbidden" });

    await editComment(author.id, c.id, "First, edited");
    const list = await listComments(author.id, post.id);
    expect(list[0]).toMatchObject({ body: "First, edited", mine: true });
    expect(list[0].editedAt).not.toBeNull();
    expect((await listComments(other.id, post.id))[0].mine).toBe(false);

    await deleteComment(author.id, c.id);
    expect(await listComments(author.id, post.id)).toEqual([]);
  });

  it("allows emoji in user-written comments and rejects empty ones", async () => {
    const a = await makeUser();
    const post = await makePost();
    const c = await addComment(a.id, post.id, "Nice work \u{1F389}");
    expect(c.body).toContain("\u{1F389}");
    await expect(addComment(a.id, post.id, "   ")).rejects.toMatchObject({ code: "invalid" });
  });

  it("counts comments on the feed card", async () => {
    const a = await makeUser();
    const post = await makePost();
    await addComment(a.id, post.id, "one");
    await addComment(a.id, post.id, "two");
    expect((await getPost(a.id, post.id))!.commentCount).toBe(2);
  });
});
