import { beforeEach, describe, expect, it } from "vitest";
import { db, rootDb } from "@/lib/db";
import { runInWorkspace } from "@/lib/tenant";
import { getPost, listHome, markSeen, viewCounts } from "@/server/feed";
import { makeUser, makeWorkspace, resetDb } from "./helpers";

beforeEach(resetDb);

describe("view counts", () => {
  it("counts people who saw a post, not its author", async () => {
    const [author, a, b] = [await makeUser(), await makeUser(), await makeUser()];
    const post = await db.post.create({ data: { origin: "employee", sourceLabel: "T", headline: "H", summary: "s", body: "", authorId: author.id } });
    await markSeen(author.id, [post.id]);
    expect((await getPost(a.id, post.id))!.viewCount).toBe(0);

    await markSeen(a.id, [post.id]);
    await markSeen(b.id, [post.id]);
    await markSeen(a.id, [post.id]); // seeing it again doesn't count twice
    expect((await getPost(author.id, post.id))!.viewCount).toBe(2);
    expect((await listHome(a.id)).recent[0].viewCount).toBe(2);
  });

  it("counts every viewer of a post with no author", async () => {
    const a = await makeUser();
    const post = await db.post.create({ data: { origin: "system", sourceLabel: "T", headline: "H", summary: "s", body: "" } });
    await markSeen(a.id, [post.id]);
    expect((await viewCounts([post.id])).get(post.id)).toBe(1);
  });

  it("never counts another workspace's posts", async () => {
    const other = await makeWorkspace("othercorp");
    const theirs = await runInWorkspace(other.id, async () => {
      const u = await rootDb.user.create({ data: { email: "o@othercorp.test", name: "O", workspaceId: other.id } });
      const p = await db.post.create({ data: { origin: "system", sourceLabel: "T", headline: "H", summary: "s", body: "" } });
      await markSeen(u.id, [p.id]);
      return p;
    });
    expect((await viewCounts([theirs.id])).size).toBe(0);
  });
});
