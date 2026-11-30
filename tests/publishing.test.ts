import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { editSuggestion, keepPrivate, reconcileOwnerSuggestions, reconcileSourceSuggestions, runDueJobs, shareNow, PublishError } from "@/server/publishing";
import { makeSource, makeSuggestion, makeUser, resetDb } from "./helpers";

const HOUR = 3600_000;
const later = (h: number) => new Date(Date.now() + h * HOUR);

beforeEach(resetDb);

describe("scheduled publication", () => {
  it("does not publish before the review window ends, then publishes exactly once", async () => {
    const owner = await makeUser();
    const source = await makeSource({ ownerId: owner.id });
    const s = await makeSuggestion({ sourceId: source.id, ownerId: owner.id, publishAt: later(3) });

    expect(await runDueJobs(later(2))).toEqual([]);
    expect(await db.post.count()).toBe(0);

    const first = await runDueJobs(later(3.1));
    expect(first.map((r) => r.outcome)).toEqual(["published"]);
    expect(await runDueJobs(later(4))).toEqual([]);

    const post = await db.post.findUniqueOrThrow({ where: { suggestionId: s.id } });
    expect(post.authorId).toBe(owner.id);
    expect((await db.suggestion.findUniqueOrThrow({ where: { id: s.id } })).status).toBe("PUBLISHED");
    expect(await db.auditEvent.count({ where: { action: "post.published", suggestionId: s.id } })).toBe(1);
  });

  it("concurrent workers never publish the same suggestion twice", async () => {
    const owner = await makeUser();
    const source = await makeSource({ ownerId: owner.id });
    for (let i = 0; i < 5; i++) await makeSuggestion({ sourceId: source.id, ownerId: owner.id, publishAt: later(1) });

    const results = await Promise.all([runDueJobs(later(2)), runDueJobs(later(2)), runDueJobs(later(2)), runDueJobs(later(2))]);
    const published = results.flat().filter((r) => r.outcome === "published");
    expect(published).toHaveLength(5);
    expect(await db.post.count()).toBe(5);
  });

  it("keep private cancels publication even if a stale job is still due", async () => {
    const owner = await makeUser();
    const source = await makeSource({ ownerId: owner.id });
    const s = await makeSuggestion({ sourceId: source.id, ownerId: owner.id, publishAt: later(1) });
    await keepPrivate(owner.id, s.id);
    // Simulate a delayed worker that still sees an old scheduled job.
    await db.publishJob.updateMany({ where: { suggestionId: s.id }, data: { status: "SCHEDULED" } });

    const results = await runDueJobs(later(5));
    expect(results.map((r) => r.outcome)).toEqual(["superseded"]);
    expect(await db.post.count()).toBe(0);
  });

  it("an edit supersedes the old job and keeps the schedule on the new revision", async () => {
    const owner = await makeUser();
    const source = await makeSource({ ownerId: owner.id });
    const s = await makeSuggestion({ sourceId: source.id, ownerId: owner.id, publishAt: later(1) });
    const edited = await editSuggestion(owner.id, s.id, { headline: "Edited headline", summary: "Edited summary text.", body: "", whyItMatters: null }, s.revision);
    expect(edited.revision).toBe(s.revision + 1);

    const jobs = await db.publishJob.findMany({ where: { suggestionId: s.id }, orderBy: { revision: "asc" } });
    expect(jobs.map((j) => [j.revision, j.status])).toEqual([
      [1, "CANCELED"],
      [2, "SCHEDULED"],
    ]);
    // Re-activating the stale job must not publish the old revision.
    await db.publishJob.update({ where: { id: jobs[0].id }, data: { status: "SCHEDULED" } });
    const outcomes = (await runDueJobs(later(2))).map((r) => r.outcome).sort();
    expect(outcomes).toEqual(["published", "superseded"]);
    expect((await db.post.findFirstOrThrow()).headline).toBe("Edited headline");
  });

  it("rejects edits made against an outdated revision", async () => {
    const owner = await makeUser();
    const source = await makeSource({ ownerId: owner.id });
    const s = await makeSuggestion({ sourceId: source.id, ownerId: owner.id });
    await editSuggestion(owner.id, s.id, { headline: "First edit", summary: "First edit summary.", body: "", whyItMatters: null }, 1);
    await expect(editSuggestion(owner.id, s.id, { headline: "Second", summary: "Second summary text.", body: "", whyItMatters: null }, 1)).rejects.toThrow(PublishError);
  });

  it("an edit that adds sensitive content moves the suggestion to manual approval", async () => {
    const owner = await makeUser();
    const source = await makeSource({ ownerId: owner.id });
    const s = await makeSuggestion({ sourceId: source.id, ownerId: owner.id, publishAt: later(1) });
    const edited = await editSuggestion(owner.id, s.id, { headline: "Renewal", summary: "They want a 20% discount on renewal.", body: "", whyItMatters: null }, 1);
    expect(edited.status).toBe("NEEDS_APPROVAL");
    expect(await runDueJobs(later(2))).toEqual([]);
  });

  it("editing never clears a sensitivity hold found in the private sources", async () => {
    const owner = await makeUser();
    const source = await makeSource({ ownerId: owner.id });
    const s = await makeSuggestion({ sourceId: source.id, ownerId: owner.id, status: "NEEDS_APPROVAL", basePolicy: "MANUAL" });
    await db.suggestion.update({ where: { id: s.id }, data: { ruleFlags: ["commercial terms"] } });

    await editSuggestion(owner.id, s.id, { headline: "Fixed a typo", summary: "Nothing sensitive in this text.", body: "", whyItMatters: null }, 1);
    let row = await db.suggestion.findUniqueOrThrow({ where: { id: s.id } });
    expect(row.ruleFlags).toEqual(["commercial terms"]);

    // A later reconcile (e.g. a preference change) must not schedule it for automatic sharing.
    await reconcileOwnerSuggestions(owner.id);
    row = await db.suggestion.findUniqueOrThrow({ where: { id: s.id } });
    expect(row.status).toBe("NEEDS_APPROVAL");
    expect(await runDueJobs(later(10))).toEqual([]);
  });

  it("turning off automatic sharing immediately stops pending publication, and turning it back on restores it", async () => {
    const owner = await makeUser();
    const source = await makeSource({ ownerId: owner.id });
    const s = await makeSuggestion({ sourceId: source.id, ownerId: owner.id, publishAt: later(1) });

    await db.user.update({ where: { id: owner.id }, data: { autoPublish: false } });
    await reconcileOwnerSuggestions(owner.id);
    let row = await db.suggestion.findUniqueOrThrow({ where: { id: s.id } });
    expect(row.status).toBe("NEEDS_APPROVAL");
    expect(await runDueJobs(later(5))).toEqual([]);

    await db.user.update({ where: { id: owner.id }, data: { autoPublish: true } });
    await reconcileOwnerSuggestions(owner.id);
    row = await db.suggestion.findUniqueOrThrow({ where: { id: s.id } });
    expect(row.status).toBe("SCHEDULED");
  });

  it("finishing the welcome after first sign-in returns held suggestions to automatic sharing", async () => {
    const owner = await makeUser({ activatedAt: null, welcomedAt: null });
    const source = await makeSource({ ownerId: owner.id, provider: "SLACK" });
    const s = await makeSuggestion({ sourceId: source.id, ownerId: owner.id, publishAt: later(1) });
    await reconcileOwnerSuggestions(owner.id);
    expect((await db.suggestion.findUniqueOrThrow({ where: { id: s.id } })).status).toBe("NEEDS_APPROVAL");
    expect(await runDueJobs(later(5))).toEqual([]);

    // Signed in, but hasn't been through the welcome yet: still held.
    await db.user.update({ where: { id: owner.id }, data: { activatedAt: new Date() } });
    await reconcileOwnerSuggestions(owner.id);
    expect((await db.suggestion.findUniqueOrThrow({ where: { id: s.id } })).status).toBe("NEEDS_APPROVAL");

    await db.user.update({ where: { id: owner.id }, data: { welcomedAt: new Date() } });
    await reconcileOwnerSuggestions(owner.id);
    expect((await db.suggestion.findUniqueOrThrow({ where: { id: s.id } })).status).toBe("SCHEDULED");
  });

  it("a preference changed after scheduling is rechecked at publication time", async () => {
    const owner = await makeUser();
    const source = await makeSource({ ownerId: owner.id, provider: "GMAIL" });
    const s = await makeSuggestion({ sourceId: source.id, ownerId: owner.id, publishAt: later(1) });
    // Preference changed without reconciliation (e.g. a crash in between): the worker still refuses.
    await db.user.update({ where: { id: owner.id }, data: { autoPublishDisabledOn: ["GMAIL"] } });
    expect((await runDueJobs(later(2))).map((r) => r.outcome)).toEqual(["policy_changed"]);
    expect(await db.post.count()).toBe(0);
    expect((await db.suggestion.findUniqueOrThrow({ where: { id: s.id } })).status).toBe("NEEDS_APPROVAL");
  });

  it("an administrator excluding a source withdraws its pending suggestions", async () => {
    const owner = await makeUser();
    const source = await makeSource({ ownerId: null, provider: "SLACK" });
    const s = await makeSuggestion({ sourceId: source.id, ownerId: owner.id, publishAt: later(1) });
    await db.source.update({ where: { id: source.id }, data: { policy: "EXCLUDED" } });
    await reconcileSourceSuggestions(source.id);
    expect((await db.suggestion.findUniqueOrThrow({ where: { id: s.id } })).status).toBe("REJECTED");
    await expect(shareNow(owner.id, s.id)).rejects.toThrow(PublishError);
  });
});

describe("employee actions", () => {
  it("only the owner can share, edit or hide a suggestion", async () => {
    const owner = await makeUser();
    const other = await makeUser();
    const source = await makeSource({ ownerId: owner.id });
    const s = await makeSuggestion({ sourceId: source.id, ownerId: owner.id });
    await expect(shareNow(other.id, s.id)).rejects.toMatchObject({ code: "forbidden" });
    await expect(keepPrivate(other.id, s.id)).rejects.toMatchObject({ code: "forbidden" });
    await expect(editSuggestion(other.id, s.id, { headline: "Hijack", summary: "Not mine to edit.", body: "", whyItMatters: null }, 1)).rejects.toMatchObject({ code: "forbidden" });
    expect(await db.post.count()).toBe(0);
  });

  it("approving a sensitive suggestion publishes it, once", async () => {
    const owner = await makeUser();
    const source = await makeSource({ ownerId: owner.id });
    const s = await makeSuggestion({ sourceId: source.id, ownerId: owner.id, status: "NEEDS_APPROVAL", sensitivity: "HIGH", basePolicy: "MANUAL" });
    expect(await runDueJobs(later(10))).toEqual([]);
    await shareNow(owner.id, s.id, s.revision);
    await expect(shareNow(owner.id, s.id)).rejects.toMatchObject({ code: "conflict" });
    expect(await db.post.count()).toBe(1);
  });

  it("share now cancels the scheduled job", async () => {
    const owner = await makeUser();
    const source = await makeSource({ ownerId: owner.id });
    const s = await makeSuggestion({ sourceId: source.id, ownerId: owner.id, publishAt: later(1) });
    await shareNow(owner.id, s.id);
    expect(await runDueJobs(later(2))).toEqual([]);
    expect(await db.post.count()).toBe(1);
  });

  it("published posts expose only display-safe evidence for private sources", async () => {
    const owner = await makeUser();
    const source = await makeSource({ ownerId: owner.id, provider: "READAI" });
    const s = await makeSuggestion({ sourceId: source.id, ownerId: owner.id });
    await db.sourceEvent.updateMany({ data: { kind: "readai.meeting", title: "Secret customer call", url: "https://read.ai/private" } });
    const post = await shareNow(owner.id, s.id);
    const ev = await db.postEvidence.findMany({ where: { postId: post.id } });
    expect(ev).toEqual([expect.objectContaining({ label: "Meeting notes (Read.ai)", url: null })]);
  });
});
