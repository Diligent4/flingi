import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { rank, score } from "@/lib/ranking";
import { listHome, markSeen } from "@/server/feed";
import { addComment, toggleReaction } from "@/server/social";
import { DEFAULT_REACTIONS } from "@/components/reactions/reaction-set";
import { makeUser, resetDb } from "./helpers";

const HOUR = 3600 * 1000;
const NOW = Date.UTC(2026, 10, 23, 12);
const ago = (h: number) => new Date(NOW - h * HOUR);
const post = (name: string, h: number, reactions = 0, replies = 0, views = 0) => ({ name, r: { reactions, replies, views, at: ago(h) } });
const order = (items: ReturnType<typeof post>[]) => rank(items, (x) => x.r, NOW).map((x) => x.name);

describe("ranking", () => {
  it("never buries a new post: anything from the last 6 hours beats any older post", () => {
    expect(order([post("viral, yesterday", 20, 40, 15, 60), post("quiet, 5h", 5)])).toEqual(["quiet, 5h", "viral, yesterday"]);
  });

  it("a busy post outranks a quiet one of about the same age", () => {
    expect(order([post("quiet", 10), post("busy", 11, 6, 3, 10)])).toEqual(["busy", "quiet"]);
  });

  it("busy posts fade: a day later, a fresher quiet post comes first", () => {
    expect(order([post("busy, 3 days", 72, 8, 4, 20), post("quiet, 12h", 12)])).toEqual(["quiet, 12h", "busy, 3 days"]);
  });

  it("replies weigh more than reactions, and reactions more than views", () => {
    const at = ago(10);
    expect(score({ reactions: 0, replies: 1, views: 0, at }, NOW)).toBeGreaterThan(score({ reactions: 1, replies: 0, views: 0, at }, NOW));
    expect(score({ reactions: 1, replies: 0, views: 0, at }, NOW)).toBeGreaterThan(score({ reactions: 0, replies: 0, views: 1, at }, NOW));
  });

  it("with nothing else to go on, newer first", () => {
    expect(order([post("a", 30), post("b", 8), post("c", 20)])).toEqual(["b", "c", "a"]);
  });
});

describe("ranking in the home feed", () => {
  beforeEach(resetDb);

  async function makePost(headline: string, hoursAgo: number) {
    return db.post.create({ data: { origin: "manual", sourceLabel: "T", headline, summary: "s", body: "", publishedAt: new Date(Date.now() - hoursAgo * HOUR) } });
  }

  it("ranks what's new and what's been read by engagement and age", async () => {
    const [me, a, b, c] = [await makeUser(), await makeUser(), await makeUser(), await makeUser()];
    const busy = await makePost("Busy", 30);
    await makePost("Quiet", 20);
    await makePost("Just now", 1);
    for (const u of [a, b, c]) await toggleReaction(u.id, busy.id, DEFAULT_REACTIONS[0].emoji);
    await addComment(a.id, busy.id, "Great");
    await addComment(b.id, busy.id, "Agreed");

    let home = await listHome(me.id);
    expect(home.fresh.map((p) => p.headline)).toEqual(["Just now", "Busy", "Quiet"]);

    await markSeen(me.id, home.fresh.map((p) => p.id));
    home = await listHome(me.id);
    expect(home.recent.map((p) => p.headline)).toEqual(["Just now", "Busy", "Quiet"]);
  });
});
