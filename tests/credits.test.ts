import { beforeEach, describe, expect, it } from "vitest";
import { db, rootDb } from "@/lib/db";
import { runInWorkspace } from "@/lib/tenant";
import { decideCredit, suggestCredit } from "@/server/credits";
import { getPost, listFeed } from "@/server/feed";
import { listNotifications, unreadNotificationCount } from "@/server/notifications";
import { makeSource, makeSuggestion, makeUser, makeWorkspace, resetDb } from "./helpers";

beforeEach(resetDb);

async function postBy(authorId: string | null, opts: { reviewerId?: string } = {}) {
  let suggestionId: string | undefined;
  if (opts.reviewerId) {
    const source = await makeSource({ provider: "GITHUB" });
    suggestionId = (await makeSuggestion({ sourceId: source.id, ownerId: opts.reviewerId, origin: "system", status: "NEEDS_APPROVAL" })).id;
  }
  return db.post.create({
    data: {
      origin: authorId ? "employee" : "system",
      sourceLabel: "acme/app",
      headline: "Builds are faster",
      summary: "s",
      body: "",
      authorId,
      suggestionId,
      contributors: { create: authorId ? [{ userId: authorId }] : [] },
    },
  });
}

describe("credit suggestions", () => {
  it("a reader suggests, the author confirms, and the person is credited and told", async () => {
    const [author, reader, dana] = [await makeUser({ name: "Author" }), await makeUser({ name: "Reader" }), await makeUser({ name: "Dana" })];
    const post = await postBy(author.id);

    expect(await suggestCredit(reader.id, post.id, dana.id)).toBe("suggested");
    // The reader sees their own suggestion waiting; the author sees it to confirm; others don't see it.
    expect((await getPost(reader.id, post.id))!.credits).toMatchObject([{ person: { id: dana.id }, suggestedBy: { id: reader.id } }]);
    const forAuthor = await getPost(author.id, post.id);
    expect(forAuthor!.canDecideCredit).toBe(true);
    expect(forAuthor!.credits).toHaveLength(1);
    expect((await getPost(dana.id, post.id))!.credits).toHaveLength(0);

    expect((await listNotifications(author.id)).items).toMatchObject([{ kind: "credit_request", actor: { id: reader.id }, person: { id: dana.id } }]);

    await decideCredit(author.id, forAuthor!.credits[0].id, true);
    expect((await getPost(dana.id, post.id))!.contributors.map((c) => c.id)).toContain(dana.id);
    expect((await listNotifications(dana.id)).items).toMatchObject([{ kind: "credited", actor: { id: author.id } }]);
    expect(await unreadNotificationCount(dana.id)).toBe(1);
    // The request is settled, so it leaves the author's list.
    expect((await listNotifications(author.id)).items.filter((n) => n.kind === "credit_request")).toHaveLength(0);
    // The post is Dana's now: it shows under her name.
    expect((await listFeed(dana.id, { personId: dana.id })).posts.map((p) => p.id)).toEqual([post.id]);
  });

  it("only the author confirms, and declining doesn't credit", async () => {
    const [author, reader, dana] = [await makeUser(), await makeUser(), await makeUser()];
    const post = await postBy(author.id);
    await suggestCredit(reader.id, post.id, dana.id);
    const credit = await db.creditSuggestion.findFirstOrThrow();
    await expect(decideCredit(reader.id, credit.id, true)).rejects.toMatchObject({ code: "forbidden" });
    await decideCredit(author.id, credit.id, false);
    expect(await db.postContributor.count({ where: { postId: post.id, userId: dana.id } })).toBe(0);
    await expect(suggestCredit(reader.id, post.id, dana.id)).rejects.toMatchObject({ code: "invalid" });
    expect((await listNotifications(dana.id)).items).toHaveLength(0);
  });

  it("the author credits people directly", async () => {
    const [author, dana] = [await makeUser(), await makeUser()];
    const post = await postBy(author.id);
    expect(await suggestCredit(author.id, post.id, dana.id)).toBe("credited");
    expect(await db.postContributor.count({ where: { postId: post.id, userId: dana.id } })).toBe(1);
    expect((await listNotifications(dana.id)).items).toMatchObject([{ kind: "credited", actor: { id: author.id } }]);
  });

  it("on a post Flingi wrote, its reviewer or an administrator confirms", async () => {
    const [reviewer, reader, dana, admin] = [await makeUser(), await makeUser(), await makeUser(), await makeUser({ role: "ADMIN" })];
    const post = await postBy(null, { reviewerId: reviewer.id });
    await suggestCredit(reader.id, post.id, dana.id);
    expect((await listNotifications(reviewer.id)).items).toMatchObject([{ kind: "credit_request" }]);
    expect((await getPost(admin.id, post.id))!.canDecideCredit).toBe(true);
    const credit = await db.creditSuggestion.findFirstOrThrow();
    await decideCredit(reviewer.id, credit.id, true);
    expect(await db.postContributor.count({ where: { postId: post.id, userId: dana.id } })).toBe(1);
  });

  it("a post with no author and no reviewer goes to administrators", async () => {
    const [reader, dana, admin] = [await makeUser(), await makeUser(), await makeUser({ role: "ADMIN" })];
    const post = await postBy(null);
    await suggestCredit(reader.id, post.id, dana.id);
    expect((await listNotifications(admin.id)).items).toMatchObject([{ kind: "credit_request", person: { id: dana.id } }]);
    expect(await unreadNotificationCount(admin.id)).toBe(1);
    // An administrator isn't asked about posts that have an author.
    const authored = await postBy((await makeUser()).id);
    await suggestCredit(reader.id, authored.id, dana.id);
    expect((await listNotifications(admin.id)).items).toHaveLength(1);
  });

  it("refuses people already credited, and people from another workspace", async () => {
    const [author, reader] = [await makeUser(), await makeUser()];
    const post = await postBy(author.id);
    await expect(suggestCredit(reader.id, post.id, author.id)).rejects.toMatchObject({ code: "invalid" });
    const other = await makeWorkspace("othercorp");
    const outsider = await runInWorkspace(other.id, () => rootDb.user.create({ data: { email: "o@othercorp.test", name: "O", workspaceId: other.id } }));
    await expect(suggestCredit(reader.id, post.id, outsider.id)).rejects.toMatchObject({ code: "not_found" });
  });
});
