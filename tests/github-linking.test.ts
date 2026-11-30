import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { sha256 } from "@/lib/crypto";
import { githubDirectory, linkGithubLogin, unlinkGithubLogin } from "@/server/github-people";
import { makeEvent, makeSource, makeUser, resetDb } from "./helpers";

beforeEach(resetDb);

/** A merged PR that went out as a "system" story because nobody was linked to its author. */
async function systemStory(sourceId: string, stewardId: string, author: string, opts: { published?: boolean } = {}) {
  const ev = await makeEvent(sourceId, { payload: { repo: "Acme/app", author }, kind: "github.pull_request" });
  const s = await db.suggestion.create({
    data: {
      clusterKey: sha256(ev.id),
      ownerId: stewardId,
      origin: "system",
      status: opts.published ? "PUBLISHED" : "NEEDS_APPROVAL",
      headline: "Faster sign-in",
      summary: "s",
      body: "b",
      sourceLabel: "Acme/app",
      relevance: 0.9,
      grounding: 0.9,
      sensitivity: "LOW",
      basePolicy: "MANUAL",
      policy: "MANUAL",
      evidence: { create: [{ sourceEventId: ev.id }] },
    },
  });
  const post = opts.published
    ? await db.post.create({ data: { suggestionId: s.id, origin: "system", sourceLabel: "Acme/app", headline: "Faster sign-in", summary: "s", body: "b" } })
    : null;
  return { ev, s, post };
}

describe("linking GitHub usernames by hand", () => {
  it("lists people who have joined, and authors nobody is linked to", async () => {
    const admin = await makeUser({ role: "ADMIN", name: "Admin" });
    await makeUser({ name: "Not joined", activatedAt: null });
    const source = await makeSource({ provider: "GITHUB" });
    await makeEvent(source.id, { payload: { author: "octo" } });
    await makeEvent(source.id, { payload: { author: "octo" } });
    await makeEvent(source.id, { payload: { author: "dependabot[bot]" } });
    await linkGithubLogin("admin-gh", admin.id, admin.id);

    const dir = await githubDirectory();
    expect(dir.people.map((p) => [p.name, p.logins])).toEqual([["Admin", ["admin-gh"]]]);
    expect(dir.unlinked).toEqual([{ login: "octo", count: 2 }]);
  });

  it("credits the person with stories already written about their work", async () => {
    const admin = await makeUser({ role: "ADMIN" });
    const yael = await makeUser({ name: "Yael" });
    const source = await makeSource({ provider: "GITHUB", stewardId: admin.id });
    const published = await systemStory(source.id, admin.id, "Yaelgh", { published: true });
    const pending = await systemStory(source.id, admin.id, "Yaelgh");
    const someoneElse = await systemStory(source.id, admin.id, "octo");

    // Typed in lower case: stored as GitHub spells it.
    const res = await linkGithubLogin("@yaelgh", yael.id, admin.id);
    expect(res).toMatchObject({ login: "Yaelgh", events: 2, stories: 2 });

    const post = await db.post.findUniqueOrThrow({ where: { id: published.post!.id }, include: { contributors: true } });
    expect(post).toMatchObject({ authorId: yael.id, origin: "employee", sourceLabel: "GitHub" });
    expect(post.contributors.map((c) => c.userId)).toContain(yael.id);
    expect(await db.suggestion.findUniqueOrThrow({ where: { id: pending.s.id } })).toMatchObject({ ownerId: yael.id, origin: "employee" });
    expect(await db.suggestion.findUniqueOrThrow({ where: { id: someoneElse.s.id } })).toMatchObject({ ownerId: admin.id, origin: "system" });
    expect((await db.sourceEvent.findUniqueOrThrow({ where: { id: pending.ev.id } })).actorIds).toEqual([yael.id]);
  });

  it("only links people who have joined, and moves a username between people", async () => {
    const admin = await makeUser({ role: "ADMIN" });
    const ghost = await makeUser({ activatedAt: null });
    const [a, b] = [await makeUser(), await makeUser()];
    await expect(linkGithubLogin("octo", ghost.id, admin.id)).rejects.toThrow(/joined/);
    await expect(linkGithubLogin("not a login!", a.id, admin.id)).rejects.toThrow(/username/);

    await linkGithubLogin("octo", a.id, admin.id);
    await linkGithubLogin("octo", b.id, admin.id);
    expect(await db.providerIdentity.findMany({ where: { provider: "GITHUB" }, select: { userId: true } })).toEqual([{ userId: b.id }]);

    await unlinkGithubLogin("octo", admin.id);
    expect(await db.providerIdentity.count({ where: { provider: "GITHUB" } })).toBe(0);
  });
});
