import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { hidePost, unhidePost } from "@/server/moderation";
import { getPost, listDigest, listFeed, listHidden } from "@/server/feed";
import { addComment, toggleReaction } from "@/server/social";
import { DEFAULT_REACTIONS } from "@/components/reactions/reaction-set";
import { makeUser, resetDb } from "./helpers";

beforeEach(resetDb);

async function makePost(headline = "Hello", authorId: string | null = null) {
  return db.post.create({ data: { origin: "manual", sourceLabel: "Test", headline, summary: "World", body: "", authorId } });
}

describe("hiding posts", () => {
  it("lets an administrator hide a post from everyone's feed and bring it back", async () => {
    const admin = await makeUser({ role: "ADMIN" });
    const member = await makeUser();
    const [keep, hide] = [await makePost("Keep"), await makePost("Hide")];

    await hidePost(admin.id, hide.id);
    for (const viewer of [admin, member]) {
      expect((await listFeed(viewer.id)).posts.map((p) => p.id)).toEqual([keep.id]);
    }
    expect(await getPost(member.id, hide.id)).toBeNull();
    expect(await getPost(admin.id, hide.id, { includeHidden: true })).toMatchObject({ id: hide.id, hidden: true });
    expect((await listHidden(admin.id)).map((p) => p.id)).toEqual([hide.id]);
    expect(await db.auditEvent.count({ where: { action: "post.hidden", postId: hide.id, actorId: admin.id } })).toBe(1);

    await unhidePost(admin.id, hide.id);
    expect((await listFeed(member.id)).posts).toHaveLength(2);
    expect(await getPost(member.id, hide.id)).toMatchObject({ hidden: false });
  });

  it("refuses members", async () => {
    const member = await makeUser();
    const post = await makePost();
    await expect(hidePost(member.id, post.id)).rejects.toMatchObject({ code: "forbidden" });
    expect((await db.post.findUnique({ where: { id: post.id } }))!.hiddenAt).toBeNull();
  });

  it("is idempotent and reports missing posts", async () => {
    const admin = await makeUser({ role: "ADMIN" });
    const post = await makePost();
    await hidePost(admin.id, post.id);
    await hidePost(admin.id, post.id);
    expect(await db.auditEvent.count({ where: { action: "post.hidden" } })).toBe(1);
    await expect(hidePost(admin.id, "missing")).rejects.toMatchObject({ code: "not_found" });
  });

  it("stops new reactions and comments on hidden posts", async () => {
    const admin = await makeUser({ role: "ADMIN" });
    const member = await makeUser();
    const post = await makePost();
    await hidePost(admin.id, post.id);
    await expect(toggleReaction(member.id, post.id, DEFAULT_REACTIONS[0].emoji)).rejects.toMatchObject({ code: "not_found" });
    await expect(addComment(member.id, post.id, "hi")).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("unsharing your own post", () => {
  it("lets the author take their post out of the feed and share it again", async () => {
    const author = await makeUser();
    const member = await makeUser();
    const post = await makePost("Mine", author.id);

    await hidePost(author.id, post.id);
    expect((await listFeed(member.id)).posts).toEqual([]);
    expect(await getPost(member.id, post.id)).toBeNull();
    // The author still sees it, marked as unshared, with the way back.
    expect(await getPost(author.id, post.id)).toMatchObject({ hidden: true, unshared: true, canUnshare: true });
    expect(await db.auditEvent.count({ where: { action: "post.unshared", postId: post.id, actorId: author.id } })).toBe(1);

    await unhidePost(author.id, post.id);
    expect((await listFeed(member.id)).posts.map((p) => p.id)).toEqual([post.id]);
    expect(await db.auditEvent.count({ where: { action: "post.reshared", postId: post.id } })).toBe(1);
  });

  it("lets the reviewer of a post Flingi wrote unshare it", async () => {
    const reviewer = await makeUser();
    const s = await db.suggestion.create({
      data: { clusterKey: "k1", ownerId: reviewer.id, origin: "system", status: "PUBLISHED", headline: "Deploy", summary: "Shipped", body: "", sourceLabel: "GitHub", relevance: 1, grounding: 1, sensitivity: "LOW", basePolicy: "REVIEW_WINDOW", policy: "REVIEW_WINDOW" },
    });
    const post = await db.post.create({ data: { origin: "system", sourceLabel: "GitHub", headline: "Deploy", summary: "Shipped", body: "", suggestionId: s.id } });
    await hidePost(reviewer.id, post.id);
    expect((await db.post.findUniqueOrThrow({ where: { id: post.id } })).hiddenById).toBe(reviewer.id);
  });

  it("refuses other members, and keeps a post an administrator hid down", async () => {
    const admin = await makeUser({ role: "ADMIN" });
    const author = await makeUser();
    const member = await makeUser();
    const post = await makePost("Mine", author.id);

    await expect(hidePost(member.id, post.id)).rejects.toMatchObject({ code: "forbidden" });
    await hidePost(admin.id, post.id);
    expect(await getPost(author.id, post.id)).toMatchObject({ hidden: true, unshared: false });
    await expect(unhidePost(author.id, post.id)).rejects.toMatchObject({ code: "forbidden" });

    // And an administrator can bring back a post its author unshared.
    await unhidePost(admin.id, post.id);
    await hidePost(author.id, post.id);
    await unhidePost(admin.id, post.id);
    expect((await db.post.findUniqueOrThrow({ where: { id: post.id } })).hiddenAt).toBeNull();
  });
});

describe("unshared posts in the owner's digest", () => {
  it("tells a post they unshared from one an administrator hid", async () => {
    const admin = await makeUser({ role: "ADMIN" });
    const owner = await makeUser();
    const make = async (key: string) => {
      const s = await db.suggestion.create({
        data: { clusterKey: key, ownerId: owner.id, origin: "manual", status: "PUBLISHED", headline: key, summary: "s", body: "", sourceLabel: "Written by hand", relevance: 1, grounding: 1, sensitivity: "LOW", basePolicy: "MANUAL", policy: "MANUAL" },
      });
      return db.post.create({ data: { origin: "manual", sourceLabel: "Test", headline: key, summary: "s", body: "", authorId: owner.id, suggestionId: s.id } });
    };
    const [mine, theirs, live] = [await make("mine"), await make("theirs"), await make("live")];
    await hidePost(owner.id, mine.id);
    await hidePost(admin.id, theirs.id);
    const { recent } = await listDigest(owner.id);
    expect(Object.fromEntries(recent.map((s) => [s.postId, s.postOut]))).toEqual({ [mine.id]: "unshared", [theirs.id]: "hidden", [live.id]: null });
  });
});
