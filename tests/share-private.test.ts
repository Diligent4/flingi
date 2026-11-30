import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { keepPrivate, shareNow } from "@/server/publishing";
import { listFeed, openPrivateSuggestion } from "@/server/feed";
import { makeEvent, makeSource, makeSuggestion, makeUser, resetDb } from "./helpers";

beforeEach(resetDb);

describe("sharing something kept private", () => {
  it("opens it again from the digest and shares it", async () => {
    const owner = await makeUser();
    const source = await makeSource({ ownerId: owner.id });
    const s = await makeSuggestion({ sourceId: source.id, ownerId: owner.id, status: "NEEDS_APPROVAL" });
    await keepPrivate(owner.id, s.id);

    const found = await openPrivateSuggestion(owner.id, s.id);
    expect(found).toMatchObject({ suggestion: { id: s.id, status: "PRIVATE" }, alreadyCovered: null });

    const post = await shareNow(owner.id, s.id, found!.suggestion.revision);
    expect((await listFeed(owner.id)).posts.map((p) => p.id)).toEqual([post.id]);
    expect(await openPrivateSuggestion(owner.id, s.id)).toBeNull();
  });

  it("is only for the owner, and only for the last week", async () => {
    const owner = await makeUser();
    const other = await makeUser();
    const source = await makeSource({ ownerId: owner.id });
    const s = await makeSuggestion({ sourceId: source.id, ownerId: owner.id, status: "NEEDS_APPROVAL" });
    await keepPrivate(owner.id, s.id);
    expect(await openPrivateSuggestion(other.id, s.id)).toBeNull();

    await db.$executeRaw`UPDATE "Suggestion" SET "updatedAt" = now() - interval '8 days' WHERE id = ${s.id}`;
    expect(await openPrivateSuggestion(owner.id, s.id)).toBeNull();
  });

  it("warns when a teammate's story on the same thread already went out", async () => {
    const [me, teammate] = [await makeUser(), await makeUser()];
    const mine = await makeSource({ provider: "GMAIL", ownerId: me.id });
    const theirs = await makeSource({ provider: "GMAIL", ownerId: teammate.id });
    const myCopy = await makeEvent(mine.id, { messageIds: ["<m1@x>", "<m2@x>"] });
    const theirCopy = await makeEvent(theirs.id, { messageIds: ["<m1@x>", "<m2@x>"] });

    const base = { relevance: 1, grounding: 1, sensitivity: "LOW" as const, basePolicy: "REVIEW_WINDOW" as const, policy: "REVIEW_WINDOW" as const, sourceLabel: "Gmail", body: "", summary: "Pilot agreed with Kestrel" };
    const s = await db.suggestion.create({ data: { ...base, clusterKey: "a", ownerId: me.id, origin: "employee", status: "PRIVATE", headline: "Kestrel pilot", evidence: { create: [{ sourceEventId: myCopy.id }] } } });
    const t = await db.suggestion.create({ data: { ...base, clusterKey: "b", ownerId: teammate.id, origin: "employee", status: "PUBLISHED", headline: "Kestrel signs a pilot", contributorIds: [me.id, teammate.id], evidence: { create: [{ sourceEventId: theirCopy.id }] } } });
    const post = await db.post.create({ data: { origin: "employee", sourceLabel: "Gmail", headline: "Kestrel signs a pilot", summary: "s", body: "", authorId: teammate.id, suggestionId: t.id } });

    expect((await openPrivateSuggestion(me.id, s.id))?.alreadyCovered).toEqual({ headline: "Kestrel signs a pilot", postId: post.id, mine: false });
  });

  it("never shows a teammate's unpublished headline, and says when the other story is the viewer's own", async () => {
    const [me, teammate] = [await makeUser(), await makeUser()];
    const mine = await makeSource({ provider: "GMAIL", ownerId: me.id });
    const theirs = await makeSource({ provider: "GMAIL", ownerId: teammate.id });
    const ids = ["<m1@x>"];
    const [kept, later, theirCopy] = [await makeEvent(mine.id, { messageIds: ids }), await makeEvent(mine.id, { messageIds: ids }), await makeEvent(theirs.id, { messageIds: ids })];
    const base = { relevance: 1, grounding: 1, sensitivity: "LOW" as const, basePolicy: "REVIEW_WINDOW" as const, policy: "REVIEW_WINDOW" as const, sourceLabel: "Gmail", body: "", summary: "s", origin: "employee" };
    const s = await db.suggestion.create({ data: { ...base, clusterKey: "a", ownerId: me.id, status: "PRIVATE", headline: "Mine, kept private", evidence: { create: [{ sourceEventId: kept.id }] } } });
    await db.suggestion.create({ data: { ...base, clusterKey: "b", ownerId: teammate.id, status: "NEEDS_APPROVAL", headline: "Their secret draft", evidence: { create: [{ sourceEventId: theirCopy.id }] } } });

    expect((await openPrivateSuggestion(me.id, s.id))?.alreadyCovered).toBeNull();

    await db.suggestion.create({ data: { ...base, clusterKey: "c", ownerId: me.id, status: "NEEDS_APPROVAL", headline: "My newer update", evidence: { create: [{ sourceEventId: later.id }] } } });
    expect((await openPrivateSuggestion(me.id, s.id))?.alreadyCovered).toEqual({ headline: "My newer update", postId: null, mine: true });
  });
});
