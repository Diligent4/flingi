import { beforeEach, describe, expect, it } from "vitest";
import { db, rootDb } from "@/lib/db";
import { currentWorkspaceId, runInWorkspace, setWorkspaceResolver } from "@/lib/tenant";
import { getPost, listComments, listFeed, listHome } from "@/server/feed";
import { addComment, toggleReaction } from "@/server/social";
import { ingestEvents } from "@/server/pipeline/ingest";
import { runPipeline } from "@/server/pipeline/process";
import { runDueJobs } from "@/server/publishing";
import { retrieveForUser } from "@/server/manual";
import { getVoice, setVoice } from "@/server/voice";
import { forEachWorkspace, workspaceForEmail } from "@/server/workspaces";
import { DEFAULT_REACTIONS } from "@/components/reactions/reaction-set";
import type { StoryModel } from "@/server/ai/model";
import type { NormalizedEvent } from "@/server/pipeline/types";
import { makeSource, makeUser, makeWorkspace, resetDb } from "./helpers";
import { TEST_WORKSPACE } from "./setup";

beforeEach(resetDb);

const post = (headline: string) => db.post.create({ data: { origin: "manual", sourceLabel: "Test", headline, summary: "s", body: "" } });

describe("workspace isolation", () => {
  it("keeps each company's feed, posts and comments to itself", async () => {
    const other = await makeWorkspace("acme");
    const me = await makeUser();
    const mine = await post("Ours");
    const theirs = await runInWorkspace(other.id, async () => {
      const them = await makeUser({ email: "a@acme.test" });
      const p = await post("Theirs");
      await addComment(them.id, p.id, "Private to Acme");
      return p;
    });

    expect((await listFeed(me.id)).posts.map((p) => p.headline)).toEqual(["Ours"]);
    expect((await listHome(me.id)).fresh.map((p) => p.headline)).toEqual(["Ours"]);
    expect(await getPost(me.id, theirs.id)).toBeNull();
    expect(await listComments(me.id, theirs.id)).toEqual([]);
    await expect(addComment(me.id, theirs.id, "hi")).rejects.toMatchObject({ code: "not_found" });
    await expect(toggleReaction(me.id, theirs.id, DEFAULT_REACTIONS[0].emoji)).rejects.toMatchObject({ code: "not_found" });

    await runInWorkspace(other.id, async () => {
      expect((await db.post.findMany()).map((p) => p.headline)).toEqual(["Theirs"]);
      expect(await db.post.findUnique({ where: { id: mine.id } })).toBeNull();
    });
  });

  it("can't update, delete or count across companies", async () => {
    const other = await makeWorkspace("acme");
    const theirs = await runInWorkspace(other.id, () => post("Theirs"));
    await expect(db.post.update({ where: { id: theirs.id }, data: { headline: "Changed" } })).rejects.toThrow();
    expect((await db.post.deleteMany({ where: { id: theirs.id } })).count).toBe(0);
    expect(await db.post.count()).toBe(0);
    expect((await rootDb.post.findUniqueOrThrow({ where: { id: theirs.id } })).headline).toBe("Theirs");
  });

  it("refuses to write a row into another company", async () => {
    const other = await makeWorkspace("acme");
    await expect(db.post.create({ data: { workspaceId: other.id, origin: "manual", sourceLabel: "x", headline: "x", summary: "x", body: "" } })).rejects.toThrow(
      /another workspace/,
    );
    const p = await post("Ours");
    await expect(db.post.update({ where: { id: p.id }, data: { workspaceId: other.id } })).rejects.toThrow(/another workspace/);
  });

  it("refuses company data when it can't tell which company is asking", async () => {
    setWorkspaceResolver(async () => null);
    try {
      expect(await currentWorkspaceId()).toBeNull();
      await expect(db.post.findMany()).rejects.toThrow(/No workspace/);
      await expect(db.user.create({ data: { email: "x@pulse.test", name: "X" } })).rejects.toThrow(/No workspace/);
    } finally {
      setWorkspaceResolver(async () => TEST_WORKSPACE);
    }
  });

  it("never saves a row without a workspace, even through the unscoped client", async () => {
    await expect(rootDb.post.create({ data: { origin: "manual", sourceLabel: "x", headline: "x", summary: "x", body: "" } })).rejects.toThrow();
  });

  it("lets two companies follow the same public repository independently", async () => {
    const other = await makeWorkspace("acme");
    const ev: NormalizedEvent = {
      provider: "GITHUB",
      externalId: "github:octo/lib#pr/1",
      kind: "github.pull_request",
      occurredAt: new Date(Date.now() - 3600_000),
      title: "PR #1",
      body: "b",
      url: null,
      actors: [],
      entityRefs: [],
    };
    const ours = await makeSource({ provider: "GITHUB", visibility: "PUBLIC" });
    await ingestEvents(ours, [ev]);
    await runInWorkspace(other.id, async () => {
      const theirs = await makeSource({ provider: "GITHUB", visibility: "PUBLIC" });
      expect(await ingestEvents(theirs, [ev])).toMatchObject({ created: 1 });
    });
    expect(await rootDb.sourceEvent.count({ where: { externalId: ev.externalId } })).toBe(2);
    expect(await db.sourceEvent.count()).toBe(1);
  });

  it("runs the story pipeline and publishing for one company at a time", async () => {
    const other = await makeWorkspace("acme");
    const written: string[] = [];
    const model: StoryModel = {
      name: "iso",
      assessRelevance: async (evs) => ({ assessments: evs.map((e) => ({ eventId: e.id, score: 0.9, reason: "" })) }),
      clusterEvents: async (evs) => ({ stories: evs.map((e) => ({ eventIds: [e.id], rationale: "" })) }),
      groupThemes: async (evs) => ({ themes: evs.map((e) => ({ eventIds: [e.id], theme: "t", ready: true, reason: "" })) }),
      writeStory: async (req) => {
        written.push(...req.events.map((e) => e.title));
        return {
          headline: "Shipped",
          summary: "A thing shipped.",
          body: "",
          whyItMatters: "",
          whatsNew: "",
          claims: [{ statement: "s", evidenceIds: req.events.map((e) => e.id) }],
          topics: [],
          visual: { type: "none" as const },
          relevance: 0.9,
          grounding: 0.95,
          sensitivity: { level: "LOW" as const, reasons: [] },
        };
      },
      verifyStory: async () => ({ unsupported: [], grounding: 0.95 }),
    };
    const event = (title: string): NormalizedEvent => ({
      provider: "SLACK", externalId: `slack:${title}`, kind: "slack.thread", occurredAt: new Date(Date.now() - 3600_000),
      title, body: "A long enough discussion about shipping the new onboarding flow to customers.", url: null, actors: [], entityRefs: [],
    });
    const steward = await makeUser({ role: "ADMIN" });
    await ingestEvents(await makeSource({ provider: "SLACK", stewardId: steward.id }), [event("ours")]);
    await runInWorkspace(other.id, async () => {
      const s = await makeUser({ email: "s@acme.test", role: "ADMIN" });
      await ingestEvents(await makeSource({ provider: "SLACK", stewardId: s.id }), [event("theirs")]);
    });

    await runPipeline({ model, settleMinutes: 0 });
    expect(written).toEqual(["ours"]);
    expect(await rootDb.sourceEvent.count({ where: { workspaceId: other.id, status: "PENDING" } })).toBe(1);

    await runDueJobs(new Date(Date.now() + 24 * 3600_000));
    expect(await rootDb.post.count({ where: { workspaceId: other.id } })).toBe(0);
  });

  it("scopes search for manual posts", async () => {
    const other = await makeWorkspace("acme");
    const me = await makeUser();
    await runInWorkspace(other.id, async () => {
      const src = await makeSource({ provider: "SLACK" });
      await ingestEvents(src, [{ provider: "SLACK", externalId: "slack:x", kind: "slack.thread", occurredAt: new Date(), title: "Kestrel pricing", body: "Kestrel pricing details", url: null, actors: [], entityRefs: [] }]);
    });
    expect(await retrieveForUser(me.id, "Kestrel pricing")).toEqual([]);
  });

  it("keeps settings per company", async () => {
    const other = await makeWorkspace("acme");
    await setVoice({ tone: "playful", lore: ["the blue mug"] }, null);
    expect((await getVoice()).tone).toBe("playful");
    expect((await runInWorkspace(other.id, () => getVoice())).tone).toBe("light");
  });
});

describe("finding a person's company", () => {
  it("goes by email domain", async () => {
    const other = await makeWorkspace("acme", "acme.example");
    expect(await workspaceForEmail("dana@pulse.test")).toBe("ws_test");
    expect(await workspaceForEmail("Dana@ACME.example")).toBe(other.id);
    expect(await workspaceForEmail("someone@gmail.com")).toBeNull();
    expect(await workspaceForEmail(null)).toBeNull();
  });

  it("runs background work once per company, each in its own scope", async () => {
    await makeWorkspace("acme");
    const seen = await forEachWorkspace(async () => currentWorkspaceId());
    expect(seen.map((s) => s.result).sort()).toEqual((await rootDb.workspace.findMany({ select: { id: true } })).map((w) => w.id).sort());
  });
});
