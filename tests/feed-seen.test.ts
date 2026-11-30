import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { freshCount, listEarlier, listHome, markSeen } from "@/server/feed";
import { addComment, toggleReaction } from "@/server/social";
import { hidePost } from "@/server/moderation";
import { DEFAULT_REACTIONS } from "@/components/reactions/reaction-set";
import { makeUser, resetDb } from "./helpers";

beforeEach(resetDb);

const DAY = 24 * 3600 * 1000;
async function makePost(headline: string, opts: { daysAgo?: number; authorId?: string } = {}) {
  return db.post.create({
    data: { origin: "manual", sourceLabel: "Test", headline, summary: "s", body: "", authorId: opts.authorId, publishedAt: new Date(Date.now() - (opts.daysAgo ?? 0) * DAY) },
  });
}
const ids = (posts: { headline: string }[]) => posts.map((p) => p.headline);

describe("what's new in the feed", () => {
  it("shows unseen posts as new, and moves them to the archive once seen", async () => {
    const me = await makeUser();
    const a = await makePost("A", { daysAgo: 2 });
    await makePost("B", { daysAgo: 1 });

    let home = await listHome(me.id);
    expect(ids(home.fresh)).toEqual(["B", "A"]);
    expect(home.fresh.every((p) => !p.seen)).toBe(true);
    expect(home.earlier).toEqual([]);
    expect(await freshCount(me.id)).toBe(2);

    await markSeen(me.id, [a.id]);
    home = await listHome(me.id);
    expect(ids(home.fresh)).toEqual(["B"]);
    // Read, but from the last few days: still shown in full, marked as read.
    expect(ids(home.recent)).toEqual(["A"]);
    expect(home.recent[0].seen).toBe(true);
    expect(home.earlier).toEqual([]);
  });

  it("folds posts older than three days into the archive, read or not", async () => {
    const me = await makeUser();
    const read = await makePost("Read recent", { daysAgo: 1 });
    await makePost("Unread recent", { daysAgo: 2 });
    await makePost("Unread older", { daysAgo: 4 });
    const readOld = await makePost("Read older", { daysAgo: 5 });
    await markSeen(me.id, [read.id, readOld.id]);

    const home = await listHome(me.id);
    expect(ids(home.fresh)).toEqual(["Unread recent"]);
    expect(ids(home.recent)).toEqual(["Read recent"]);
    expect(ids(home.earlier)).toEqual(["Unread older", "Read older"]);
    expect(await freshCount(me.id)).toBe(1);
  });

  it("brings an older read post back in full when someone replies", async () => {
    const [me, you] = [await makeUser(), await makeUser()];
    const old = await makePost("Older", { daysAgo: 6 });
    await markSeen(me.id, [old.id], new Date(Date.now() - 5 * DAY));
    await addComment(you.id, old.id, "Still relevant");
    const home = await listHome(me.id);
    expect(ids(home.fresh)).toEqual(["Older"]);
    expect(home.earlier).toEqual([]);
  });

  it("is per person", async () => {
    const [me, you] = [await makeUser(), await makeUser()];
    const a = await makePost("A");
    await markSeen(me.id, [a.id]);
    expect(await freshCount(me.id)).toBe(0);
    expect(await freshCount(you.id)).toBe(1);
  });

  it("brings a seen post back when someone else replies, and counts the new replies", async () => {
    const [me, you] = [await makeUser(), await makeUser()];
    const a = await makePost("A", { daysAgo: 3 });
    await makePost("B", { daysAgo: 1 });
    await markSeen(me.id, [a.id], new Date(Date.now() - 2 * DAY));
    await addComment(you.id, a.id, "First");
    await addComment(you.id, a.id, "Second");

    const home = await listHome(me.id);
    // A's latest activity (the replies) is newer than B, so it leads.
    expect(ids(home.fresh)).toEqual(["A", "B"]);
    expect(home.fresh[0]).toMatchObject({ seen: true, newReplies: 2 });

    await markSeen(me.id, [a.id]);
    expect(ids((await listHome(me.id)).fresh)).toEqual(["B"]);
  });

  it("doesn't count the viewer's own replies, and replying or reacting marks the post seen", async () => {
    const me = await makeUser();
    const a = await makePost("A");
    const b = await makePost("B");
    await addComment(me.id, a.id, "Mine");
    await toggleReaction(me.id, b.id, DEFAULT_REACTIONS[0].emoji);
    expect(await freshCount(me.id)).toBe(0);
  });

  it("treats your own posts as seen, but brings them back for replies", async () => {
    const [me, you] = [await makeUser(), await makeUser()];
    const mine = await makePost("Mine", { authorId: me.id });
    expect(await freshCount(me.id)).toBe(0);
    await addComment(you.id, mine.id, "Nice");
    expect((await listHome(me.id)).fresh[0]).toMatchObject({ headline: "Mine", newReplies: 1 });
  });

  it("files old unopened posts straight into the archive", async () => {
    const me = await makeUser();
    await makePost("Old", { daysAgo: 30 });
    const home = await listHome(me.id);
    expect(home.fresh).toEqual([]);
    expect(ids(home.earlier)).toEqual(["Old"]);
  });

  it("leaves hidden posts out of both parts", async () => {
    const admin = await makeUser({ role: "ADMIN" });
    const me = await makeUser();
    const a = await makePost("A");
    const b = await makePost("B", { daysAgo: 30 });
    await hidePost(admin.id, a.id);
    await hidePost(admin.id, b.id);
    const home = await listHome(me.id);
    expect(home.fresh).toEqual([]);
    expect(home.recent).toEqual([]);
    expect(home.earlier).toEqual([]);
    expect(await markSeen(me.id, [a.id])).toBe(0);
  });

  it("pages through the archive without repeating new posts", async () => {
    const me = await makeUser();
    for (let i = 0; i < 5; i++) await makePost(`Old ${i}`, { daysAgo: 20 + i });
    await makePost("New");
    const home = await listHome(me.id, { limit: 2 });
    expect(ids(home.fresh)).toEqual(["New"]);
    expect(ids(home.earlier)).toEqual(["Old 0", "Old 1"]);
    const next = await listEarlier(me.id, { cursor: home.nextCursor!, limit: 10 });
    expect(ids(next.posts)).toEqual(["Old 2", "Old 3", "Old 4"]);
  });
});
