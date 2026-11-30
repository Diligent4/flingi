import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { ingestEvents } from "@/server/pipeline/ingest";
import { groupBySharedRefs, isObviousNoise, partitionKey, runPipeline, sanitizeClusters } from "@/server/pipeline/process";
import { RecordedStoryModel, storyKey } from "@/server/ai/recorded";
import { enrichEntityRefs } from "@/server/pipeline/enrich";
import type { ModelEvent, StoryModel } from "@/server/ai/model";
import type { NormalizedEvent } from "@/server/pipeline/types";
import { demoRecordings } from "@/demo/recordings";
import { listDigest, listFeed } from "@/server/feed";
import { makeSource, makeUser, resetDb } from "./helpers";

beforeEach(resetDb);

const pr = (n: number, over: Partial<NormalizedEvent> = {}): NormalizedEvent => ({
  provider: "GITHUB",
  externalId: `github:acme/app#pr/${n}`,
  kind: "github.pull_request",
  occurredAt: new Date(Date.now() - 2 * 3600_000),
  title: `PR #${n}: Improve things`,
  body: `Body ${n}`,
  url: `https://github.com/acme/app/pull/${n}`,
  actors: [{ provider: "GITHUB", externalId: "ana" }],
  entityRefs: [],
  payload: { repo: "acme/app", number: n, author: "ana" },
  ...over,
});

function storyFor(ids: string[]) {
  return {
    headline: "Things improved",
    summary: "A specific improvement shipped.",
    body: "Details.",
    whyItMatters: "It helps.",
    whatsNew: "New.",
    claims: [{ statement: "improved", evidenceIds: ids }],
    topics: ["App"],
    visual: { type: "none" as const },
    relevance: 0.9,
    grounding: 0.95,
    sensitivity: { level: "LOW" as const, reasons: [] },
  };
}

describe("ingestion", () => {
  it("is idempotent for repeated deliveries", async () => {
    const source = await makeSource({ provider: "GITHUB", policy: "IMMEDIATE" });
    expect(await ingestEvents(source, [pr(1), pr(2)])).toMatchObject({ created: 2 });
    expect(await ingestEvents(source, [pr(1), pr(2)])).toMatchObject({ created: 0, unchanged: 2 });
    expect(await db.sourceEvent.count()).toBe(2);
  });

  it("re-assesses a record whose content changed", async () => {
    const source = await makeSource({ provider: "SLACK" });
    await ingestEvents(source, [pr(5, { provider: "SLACK", body: "first version" })]);
    await db.sourceEvent.updateMany({ data: { relevance: 0.2, relevanceNote: "minor", status: "IGNORED" } });
    expect(await ingestEvents(source, [pr(5, { provider: "SLACK", body: "a reply added a decision" })])).toMatchObject({ updated: 1 });
    const ev = await db.sourceEvent.findFirstOrThrow();
    expect(ev).toMatchObject({ status: "PENDING", relevance: null, relevanceNote: null });
  });

  it("handles concurrent duplicate deliveries", async () => {
    const source = await makeSource({ provider: "GITHUB" });
    await Promise.all([ingestEvents(source, [pr(7)]), ingestEvents(source, [pr(7)]), ingestEvents(source, [pr(7)])]);
    expect(await db.sourceEvent.count()).toBe(1);
  });

  it("resolves provider identities to people", async () => {
    const ana = await makeUser({ name: "Ana" });
    await db.providerIdentity.create({ data: { provider: "GITHUB", externalId: "ana", userId: ana.id } });
    const source = await makeSource({ provider: "GITHUB" });
    await ingestEvents(source, [pr(3)]);
    expect((await db.sourceEvent.findFirstOrThrow()).actorIds).toEqual([ana.id]);
  });
});

describe("enrichment", () => {
  it("links issues and external customer domains, not free mail or company domains", () => {
    const refs = enrichEntityRefs(
      pr(1, {
        body: "Fixes #42 and relates to acme/other#7",
        actors: [
          { provider: "EMAIL", externalId: "jo@customer.example" },
          { provider: "EMAIL", externalId: "me@gmail.com" },
          { provider: "EMAIL", externalId: "colleague@pulse.test" },
        ],
      }),
      ["pulse.test"],
    );
    expect(refs).toEqual(["customer:domain:customer.example", "github:issue:acme/app#42", "github:issue:acme/other#7"]);
  });
});

describe("relevance and consolidation helpers", () => {
  it("filters obvious noise deterministically", () => {
    expect(isObviousNoise({ provider: "GITHUB", kind: "x", title: "PR #3: chore: bump eslint", body: "" })).toBeTruthy();
    expect(isObviousNoise({ provider: "GITHUB", kind: "x", title: "PR #4: Bump lodash", body: "", payload: { author: "dependabot[bot]" } })).toBeTruthy();
    expect(isObviousNoise({ provider: "SLACK", kind: "x", title: "#c", body: "thanks!" })).toBeTruthy();
    expect(isObviousNoise({ provider: "GITHUB", kind: "x", title: "PR #5: Resume failed runs from checkpoint", body: "Long description" })).toBeNull();
  });

  it("keeps cluster output to known ids, each exactly once", () => {
    expect(sanitizeClusters([["a", "b", "zzz"], ["b", "c"]], ["a", "b", "c", "d"])).toEqual([["a", "b"], ["c"], ["d"]]);
  });

  it("falls back to grouping by shared verified identifiers", () => {
    const t = new Date();
    const groups = groupBySharedRefs([
      { id: "1", entityRefs: ["x"], occurredAt: t },
      { id: "2", entityRefs: ["x", "y"], occurredAt: t },
      { id: "3", entityRefs: ["y"], occurredAt: t },
      { id: "4", entityRefs: ["z"], occurredAt: t },
    ]);
    expect(groups.map((g) => g.sort())).toEqual([["1", "2", "3"], ["4"]]);
  });

  it("never puts two employees' private records in the same partition", () => {
    expect(partitionKey({ id: "a", ownerId: "u1", accessDomain: "user:u1" })).not.toBe(partitionKey({ id: "b", ownerId: "u2", accessDomain: "user:u2" }));
    expect(partitionKey({ id: "a", ownerId: "u1", accessDomain: "crm" })).toBe("user:u1");
    expect(partitionKey({ id: "a", ownerId: null, accessDomain: "company" })).toBe("org");
    expect(partitionKey({ id: "a", ownerId: null, accessDomain: "public" })).toBe("org");
  });

  it("isolates restricted records whose owner is unknown", () => {
    const a = partitionKey({ id: "a", ownerId: null, accessDomain: "crm" });
    const b = partitionKey({ id: "b", ownerId: null, accessDomain: "crm" });
    expect(a).not.toBe("org");
    expect(a).not.toBe(b);
  });
});

describe("pipeline", () => {
  it("consolidates related records into one story and never duplicates on rerun", async () => {
    const steward = await makeUser();
    const source = await makeSource({ provider: "GITHUB", policy: "IMMEDIATE", stewardId: steward.id });
    await ingestEvents(source, [pr(1), pr(2), pr(3)]);
    const ids = ["github:acme/app#pr/1", "github:acme/app#pr/2", "github:acme/app#pr/3"];
    const model = new RecordedStoryModel({
      relevance: Object.fromEntries(ids.map((i) => [i, { score: 0.8, reason: "" }])),
      clusters: [ids.slice(0, 2)],
      stories: { [storyKey(ids.slice(0, 2))]: storyFor(ids.slice(0, 2)), [storyKey([ids[2]])]: storyFor([ids[2]]) },
    });
    const report = await runPipeline({ model, settleMinutes: 0 });
    expect(report).toMatchObject({ stories: 2, published: 2, failed: 0 });
    expect(await db.post.count()).toBe(2);

    // Re-delivering the same events and re-running produces nothing new.
    await ingestEvents(source, [pr(1), pr(2), pr(3)]);
    await db.sourceEvent.updateMany({ data: { status: "PENDING" } });
    await runPipeline({ model, settleMinutes: 0 });
    expect(await db.post.count()).toBe(2);
  });

  it("waits for the settle window before consolidating", async () => {
    const source = await makeSource({ provider: "GITHUB", policy: "IMMEDIATE" });
    await ingestEvents(source, [pr(1, { occurredAt: new Date() })]);
    const model = new RecordedStoryModel({ relevance: { "github:acme/app#pr/1": { score: 0.9, reason: "" } }, clusters: [], stories: {} });
    expect(await runPipeline({ model, settleMinutes: 30 })).toMatchObject({ stories: 0 });
    expect((await db.sourceEvent.findFirstOrThrow()).status).toBe("PENDING");
  });

  it("never sends one employee's private records to the model alongside another's", async () => {
    const a = await makeUser();
    const b = await makeUser();
    const srcA = await makeSource({ provider: "READAI", ownerId: a.id });
    const srcB = await makeSource({ provider: "READAI", ownerId: b.id });
    const mk = (id: string): NormalizedEvent => ({ ...pr(0), provider: "READAI", externalId: id, kind: "readai.meeting", title: id, entityRefs: ["customer:domain:same.example"] });
    await ingestEvents(srcA, [mk("ra1"), mk("ra2")]);
    await ingestEvents(srcB, [mk("rb1")]);

    const seen: string[][] = [];
    const model: StoryModel = {
      name: "spy",
      assessRelevance: async (evs) => ({ assessments: evs.map((e) => ({ eventId: e.id, score: 0.9, reason: "" })) }),
      clusterEvents: async (evs: ModelEvent[]) => {
        seen.push(evs.map((e) => e.externalId).sort());
        return { stories: [{ eventIds: evs.map((e) => e.id), rationale: "all" }] };
      },
      writeStory: async (req) => {
        seen.push(req.events.map((e) => e.externalId).sort());
        return storyFor(req.events.map((e) => e.id));
      },
      verifyStory: async () => ({ unsupported: [], grounding: 0.95 }),
    };
    await runPipeline({ model, settleMinutes: 0 });
    for (const group of seen) {
      const owners = new Set(group.map((x) => x[1]));
      expect(owners.size).toBe(1);
    }
    const suggestions = await db.suggestion.findMany();
    expect(suggestions.map((s) => s.ownerId).sort()).toEqual([a.id, b.id].sort());
  });

  it("routes demo stories to the right digests with the right status, and keeps private sources out of the feed", async () => {
    const maya = await makeUser({ name: "Maya" });
    const other = await makeUser({ name: "Other" });
    const read = await makeSource({ provider: "READAI", ownerId: maya.id });
    const gmail = await makeSource({ provider: "GMAIL", ownerId: maya.id });
    const crm = await db.source.create({
      data: { connectionId: (await db.connection.create({ data: { provider: "HUBSPOT", label: "x" } })).id, provider: "HUBSPOT", externalId: "p", name: "CRM", policy: "REVIEW_WINDOW", visibility: "RESTRICTED", accessDomain: "crm" },
    });
    const { demoWaves } = await import("@/demo/data");
    const wave = demoWaves(new Date())[3];
    const pick = (id: string) => wave.events.find((e) => e.event.externalId === id)!.event;
    const maryEmail = { provider: "EMAIL" as const, externalId: maya.email };
    await ingestEvents(read, [pick("readai:mtg_kestrel_discovery")]);
    await ingestEvents(gmail, [pick("gmail:thread_kestrel_pilot_plan")]);
    await ingestEvents(crm, [{ ...pick("hubspot:deal/90017:stage/pilot_agreed"), owner: maryEmail }]);

    const report = await runPipeline({ model: new RecordedStoryModel(demoRecordings), settleMinutes: 0 });
    expect(report).toMatchObject({ stories: 1, scheduled: 1 });

    const mine = await listDigest(maya.id);
    expect(mine.pending).toHaveLength(1);
    expect(mine.pending[0].status).toBe("SCHEDULED");
    expect((await listDigest(other.id)).pending).toHaveLength(0);
    expect((await listFeed(other.id)).posts).toHaveLength(0);
  });
});

describe("mail themes", () => {
  const mail = (id: string, daysAgo: number): NormalizedEvent => ({
    ...pr(0),
    provider: "GMAIL",
    externalId: `gmail:${id}`,
    kind: "gmail.thread",
    title: id,
    url: null,
    occurredAt: new Date(Date.now() - daysAgo * 24 * 3600_000),
    actors: [],
    payload: {},
  });

  function themeModel(ready: boolean, written: Array<{ theme?: string; ids: string[] }>): StoryModel {
    return {
      name: "themes",
      assessRelevance: async (evs) => ({ assessments: evs.map((e) => ({ eventId: e.id, score: 0.9, reason: "" })) }),
      clusterEvents: async (evs) => ({ stories: evs.map((e) => ({ eventIds: [e.id], rationale: "one each" })) }),
      groupThemes: async (evs) => ({ themes: [{ eventIds: evs.map((e) => e.id), theme: "US groundwork", ready, reason: "" }] }),
      writeStory: async (req) => {
        written.push({ theme: req.theme, ids: req.events.map((e) => e.externalId).sort() });
        return storyFor(req.events.map((e) => e.id));
      },
      verifyStory: async () => ({ unsupported: [], grounding: 0.95 }),
    };
  }

  it("writes several threads up as one theme instead of one story per email", async () => {
    const me = await makeUser();
    const gmail = await makeSource({ provider: "GMAIL", ownerId: me.id });
    await ingestEvents(gmail, [mail("intro", 1), mail("coffee", 1), mail("conference", 1)]);
    const written: Array<{ theme?: string; ids: string[] }> = [];
    await runPipeline({ model: themeModel(true, written), settleMinutes: 0 });
    expect(written).toEqual([{ theme: "US groundwork", ids: ["gmail:coffee", "gmail:conference", "gmail:intro"] }]);
    expect(await db.suggestion.count()).toBe(1);
  });

  it("lets a theme that's still building wait for more mail, but not forever", async () => {
    const me = await makeUser();
    const gmail = await makeSource({ provider: "GMAIL", ownerId: me.id });
    await ingestEvents(gmail, [mail("intro", 2), mail("coffee", 1)]);
    const written: Array<{ theme?: string; ids: string[] }> = [];

    const first = await runPipeline({ model: themeModel(false, written), settleMinutes: 0 });
    expect(first.waiting).toBe(2);
    expect(written).toEqual([]);
    expect(await db.sourceEvent.count({ where: { status: "PENDING" } })).toBe(2);

    // A week on, the theme is written up even though it never said it was ready.
    await runPipeline({ model: themeModel(false, written), settleMinutes: 0, now: new Date(Date.now() + 6 * 24 * 3600_000) });
    expect(written.map((w) => w.ids)).toEqual([["gmail:coffee", "gmail:intro"]]);
  });
});
