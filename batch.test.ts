import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { ingestEvents } from "@/server/pipeline/ingest";
import { runPipeline } from "@/server/pipeline/process";
import { advanceStoryJobs } from "@/server/pipeline/batch";
import { AnthropicStoryModel } from "@/server/ai/anthropic";
import { recordUsage } from "@/server/ai-costs";
import type { BatchStep, BatchStepResult, BatchStoryModel, ModelEvent, StoryRequest } from "@/server/ai/model";
import type { StoryOutput, VerificationOutput } from "@/server/ai/schemas";
import type { NormalizedEvent } from "@/server/pipeline/types";
import { makeSource, makeUser, resetDb } from "./helpers";

beforeEach(resetDb);
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.FLINGI_BATCH;
});

const pr = (n: number): NormalizedEvent => ({
  provider: "GITHUB",
  externalId: `github:acme/app#pr/${n}`,
  kind: "github.pull_request",
  occurredAt: new Date(Date.now() - 3 * 3600_000),
  title: `PR #${n}: Faster checkout for returning customers`,
  body: "Caches the saved cart so returning customers skip two steps at checkout.",
  url: null,
  actors: [],
  entityRefs: [],
  payload: { repo: "acme/app", number: n, merged: true },
});

function storyFor(ids: string[], headline = "Checkout got faster"): StoryOutput {
  return {
    headline,
    summary: "Returning customers skip two steps at checkout.",
    body: "Details.",
    whyItMatters: "It helps.",
    whatsNew: "New.",
    claims: [{ statement: "faster", evidenceIds: ids }],
    topics: ["App"],
    visual: { type: "none" },
    relevance: 0.9,
    grounding: 0.95,
    sensitivity: { level: "LOW", reasons: [] },
  };
}

/**
 * A model that answers batches only once they're released, and counts what it did directly
 * (at full price) and through a batch.
 */
function batchingModel(opts: { unsupportedFirst?: boolean; failWrites?: boolean; failSubmit?: boolean } = {}) {
  const calls = { directWrite: 0, directVerify: 0, batchWrite: 0, batchVerify: 0, submitted: 0 };
  const batches = new Map<string, { steps: BatchStep[]; released: boolean }>();
  let checks = 0;
  const write = (req: StoryRequest) => storyFor(req.events.map((e) => e.id), req.feedback ? "Rewritten" : "Checkout got faster");
  const verify = (): VerificationOutput =>
    opts.unsupportedFirst && checks++ === 0 ? { unsupported: [{ statement: "two steps", problem: "not in the records" }], grounding: 0.5 } : { unsupported: [], grounding: 0.95 };
  const model: BatchStoryModel = {
    name: "batching",
    assessRelevance: async (evs: ModelEvent[]) => ({ assessments: evs.map((e) => ({ eventId: e.id, score: 0.9, reason: "" })) }),
    clusterEvents: async (evs: ModelEvent[]) => ({ stories: evs.map((e) => ({ eventIds: [e.id], rationale: "one each" })) }),
    writeStory: async (req) => {
      calls.directWrite++;
      return write(req);
    },
    verifyStory: async () => {
      calls.directVerify++;
      return verify();
    },
    submitBatch: async (steps) => {
      if (opts.failSubmit) throw new Error("batches unavailable");
      const id = `batch_${batches.size + 1}`;
      batches.set(id, { steps, released: false });
      calls.submitted += steps.length;
      return id;
    },
    batchResults: async (id) => {
      const b = batches.get(id)!;
      if (!b.released) return null;
      const out = new Map<string, BatchStepResult>();
      for (const s of b.steps) {
        if (s.kind === "write") {
          calls.batchWrite++;
          out.set(s.customId, opts.failWrites ? { ok: false, error: "Batch request expired" } : { ok: true, kind: "write", output: write(s.req) });
        } else {
          calls.batchVerify++;
          out.set(s.customId, { ok: true, kind: "verify", output: verify() });
        }
      }
      return out;
    },
  };
  const release = () => batches.forEach((b) => (b.released = true));
  return { model, calls, release };
}

const statuses = async () => (await db.sourceEvent.findMany({ orderBy: { externalId: "asc" } })).map((e) => e.status);
const advance = (model: BatchStoryModel) => advanceStoryJobs({ model, deadline: Date.now() + 60_000 });

describe("writing stories through the Batch API", () => {
  it("sends drafts off, then fact-checks and finishes them in later runs, without writing anything directly", async () => {
    const steward = await makeUser();
    const source = await makeSource({ provider: "GITHUB", policy: "REVIEW_WINDOW", stewardId: steward.id });
    await ingestEvents(source, [pr(1), pr(2)]);
    const { model, calls, release } = batchingModel();

    const report = await runPipeline({ model, settleMinutes: 0, batch: true });
    expect(report.queued).toBe(2);
    expect(await statuses()).toEqual(["WRITING", "WRITING"]);
    expect(await db.storyJob.count({ where: { stage: "write" } })).toBe(2);

    // A later run leaves records that are out alone, and nothing is back yet.
    expect((await runPipeline({ model, settleMinutes: 0, batch: true })).queued).toBeUndefined();
    expect(await advance(model)).toMatchObject({ waiting: 2, finished: 0 });

    release();
    expect(await advance(model)).toMatchObject({ sent: 2, finished: 0 });
    expect(await db.storyJob.count({ where: { stage: "check" } })).toBe(2);

    release();
    expect(await advance(model)).toMatchObject({ finished: 2, scheduled: 2 });
    expect(await statuses()).toEqual(["CLUSTERED", "CLUSTERED"]);
    expect(await db.storyJob.count()).toBe(0);
    expect(await db.suggestion.count({ where: { status: "SCHEDULED" } })).toBe(2);
    expect(calls).toMatchObject({ directWrite: 0, directVerify: 0, batchWrite: 2, batchVerify: 2 });
  });

  it("rewrites directly when the batched fact-check finds unsupported statements", async () => {
    const source = await makeSource({ provider: "GITHUB" });
    await ingestEvents(source, [pr(1)]);
    const { model, calls, release } = batchingModel({ unsupportedFirst: true });
    await runPipeline({ model, settleMinutes: 0, batch: true });
    release();
    await advance(model);
    release();
    expect(await advance(model)).toMatchObject({ finished: 1 });
    expect(calls).toMatchObject({ directWrite: 1, directVerify: 1, batchWrite: 1, batchVerify: 1 });
    expect((await db.suggestion.findFirstOrThrow()).headline).toBe("Rewritten");
  });

  it("writes a story directly when its batch couldn't", async () => {
    const source = await makeSource({ provider: "GITHUB" });
    await ingestEvents(source, [pr(1)]);
    const { model, calls, release } = batchingModel({ failWrites: true });
    await runPipeline({ model, settleMinutes: 0, batch: true });
    release();
    expect(await advance(model)).toMatchObject({ finished: 1 });
    expect(calls).toMatchObject({ directWrite: 1, directVerify: 1 });
    expect(await db.suggestion.count()).toBe(1);
  });

  it("writes directly in the same run when the batch can't be sent", async () => {
    const source = await makeSource({ provider: "GITHUB" });
    await ingestEvents(source, [pr(1)]);
    const { model, calls } = batchingModel({ failSubmit: true });
    const report = await runPipeline({ model, settleMinutes: 0, batch: true });
    expect(report).toMatchObject({ stories: 1 });
    expect(calls.directWrite).toBe(1);
    expect(await db.storyJob.count()).toBe(0);
    expect(await statuses()).toEqual(["CLUSTERED"]);
  });

  it("gives the records back if their source is switched off while the story is out", async () => {
    const source = await makeSource({ provider: "GITHUB" });
    await ingestEvents(source, [pr(1)]);
    const { model, release } = batchingModel();
    await runPipeline({ model, settleMinutes: 0, batch: true });
    await db.source.update({ where: { id: source.id }, data: { enabled: false } });
    release();
    await advance(model);
    expect(await statuses()).toEqual(["PENDING"]);
    expect(await db.storyJob.count()).toBe(0);
    expect(await db.suggestion.count()).toBe(0);
  });

  it("writes directly for an update someone is waiting on, or when FLINGI_BATCH is false", async () => {
    const source = await makeSource({ provider: "GITHUB" });
    await ingestEvents(source, [pr(1), pr(2)]);
    const { model, calls } = batchingModel();
    process.env.FLINGI_BATCH = "false";
    await runPipeline({ model, settleMinutes: 0, batch: true, limit: 1 });
    delete process.env.FLINGI_BATCH;
    await runPipeline({ model, settleMinutes: 0 });
    expect(calls).toMatchObject({ directWrite: 2, submitted: 0 });
  });
});

describe("collecting batches when things go wrong", () => {
  async function queuedStories(n: number, opts: Parameters<typeof batchingModel>[0] = {}) {
    const steward = await makeUser();
    const source = await makeSource({ provider: "GITHUB", stewardId: steward.id });
    await ingestEvents(source, Array.from({ length: n }, (_, i) => pr(i + 1)));
    const m = batchingModel(opts);
    await runPipeline({ model: m.model, settleMinutes: 0, batch: true });
    return m;
  }

  it("leaves a story that's only just been queued to the run sending it, then sends it if that run didn't", async () => {
    const { model, calls } = await queuedStories(1);
    await db.storyJob.updateMany({ data: { batchId: null } }); // as if the run were still sending it
    expect(await advance(model)).toMatchObject({ waiting: 1, sent: 0 });
    expect(await statuses()).toEqual(["WRITING"]);

    await db.$executeRaw`UPDATE "StoryJob" SET "updatedAt" = ${new Date(Date.now() - 10 * 60_000)}`;
    expect(await advance(model)).toMatchObject({ sent: 1 });
    expect(calls.submitted).toBe(2);
  });

  it("keeps a record that changes while its story is out with that story", async () => {
    const { model, release } = await queuedStories(1);
    const source = await db.source.findFirstOrThrow();
    await ingestEvents(source, [{ ...pr(1), body: "Caches the saved cart. Now also remembers the delivery address." }]);
    expect(await statuses()).toEqual(["WRITING"]);
    expect(await db.storyJob.count()).toBe(1);

    release();
    await advance(model);
    release();
    expect(await advance(model)).toMatchObject({ finished: 1 });
    expect(await statuses()).toEqual(["CLUSTERED"]);
  });

  it("puts records marked WRITING with no story back in the queue", async () => {
    await queuedStories(1);
    await db.storyJob.deleteMany();
    const { model } = batchingModel();
    await advance(model);
    expect(await statuses()).toEqual(["PENDING"]);
  });

  it("fails one broken story without holding up the others", async () => {
    const { model, release } = await queuedStories(2);
    release();
    await advance(model);
    const [broken] = await db.storyJob.findMany({ orderBy: { createdAt: "asc" } });
    await db.storyJob.update({ where: { id: broken.id }, data: { draft: { not: "a story" } } });
    release();
    expect(await advance(model)).toMatchObject({ finished: 1, failed: 1 });
    expect(await db.storyJob.count()).toBe(0);
    expect((await statuses()).sort()).toEqual(["CLUSTERED", "PENDING"]);
  });

  it("waits when a batch can't be read, rather than redoing paid work at full price", async () => {
    const { model, calls, release } = await queuedStories(1);
    release();
    const flaky: BatchStoryModel = {
      ...model,
      batchResults: async () => {
        throw new Error("503 overloaded");
      },
    };
    expect(await advance(flaky)).toMatchObject({ waiting: 1, finished: 0 });
    expect(calls).toMatchObject({ directWrite: 0, directVerify: 0 });
    expect(await statuses()).toEqual(["WRITING"]);
  });

  it("counts a batch result's usage once, when it's used", async () => {
    const { model, release } = await queuedStories(2);
    release();
    let charged = 0;
    const counted: BatchStoryModel = { ...model, chargeBatch: () => void charged++ };
    // Out of time after reading the batch: nothing used, nothing counted.
    await advanceStoryJobs({ model: counted, deadline: Date.now() - 1 });
    expect(charged).toBe(0);
    await advanceStoryJobs({ model: counted, deadline: Date.now() + 60_000 });
    expect(charged).toBe(2);
  });
});

describe("the same email in two mailboxes, written through the Batch API", () => {
  const copy = (owner: string, messageIds: string[], hoursAgo: number): NormalizedEvent => ({
    provider: "GMAIL",
    externalId: `gmail:${owner}:t:${messageIds.length}`,
    kind: "gmail.thread",
    occurredAt: new Date(Date.now() - hoursAgo * 3600_000),
    title: "Kestrel pilot plan",
    body: messageIds.map((m) => `Message ${m}`).join("\n\n"),
    url: null,
    actors: [],
    entityRefs: [],
    messageIds,
    payload: {},
  });

  it("is written once: the second copy waits for the first story, then counts as covered", async () => {
    const alice = await makeUser({ name: "Alice" });
    const bob = await makeUser({ name: "Bob" });
    await ingestEvents(await makeSource({ provider: "GMAIL", ownerId: alice.id }), [copy("alice", ["m1@x", "m2@x"], 3)]);
    await ingestEvents(await makeSource({ provider: "GMAIL", ownerId: bob.id }), [copy("bob", ["m1@x", "m2@x"], 2)]);
    const { model, calls, release } = batchingModel();
    const themed: BatchStoryModel = {
      ...model,
      groupThemes: async (evs) => ({ themes: evs.map((e) => ({ eventIds: [e.id], theme: e.title, ready: true, reason: "" })) }),
    };

    expect(await runPipeline({ model: themed, settleMinutes: 0, batch: true })).toMatchObject({ queued: 1, waiting: 1 });
    release();
    await advance(themed);
    release();
    await advance(themed);
    expect(await db.suggestion.count()).toBe(1);

    expect(await runPipeline({ model: themed, settleMinutes: 0, batch: true })).toMatchObject({ covered: 1 });
    expect(calls.batchWrite + calls.directWrite).toBe(1);
  });

  it("is written once in the same run when the batch can't be sent", async () => {
    const alice = await makeUser({ name: "Alice" });
    const bob = await makeUser({ name: "Bob" });
    await ingestEvents(await makeSource({ provider: "GMAIL", ownerId: alice.id }), [copy("alice", ["m1@x", "m2@x"], 3)]);
    await ingestEvents(await makeSource({ provider: "GMAIL", ownerId: bob.id }), [copy("bob", ["m1@x", "m2@x"], 2)]);
    const { model, calls } = batchingModel({ failSubmit: true });
    const themed: BatchStoryModel = {
      ...model,
      groupThemes: async (evs) => ({ themes: evs.map((e) => ({ eventIds: [e.id], theme: e.title, ready: true, reason: "" })) }),
    };

    const report = await runPipeline({ model: themed, settleMinutes: 0, batch: true });
    expect(report).toMatchObject({ stories: 1, covered: 1 });
    expect(report.waiting).toBeUndefined();
    expect(calls.directWrite).toBe(1);
    expect(await db.sourceEvent.count({ where: { status: "PENDING" } })).toBe(0);
  });
});

describe("mail that shares threads with stories from two batches", () => {
  const thread = (owner: string, id: string, hoursAgo: number): NormalizedEvent => ({
    provider: "GMAIL",
    externalId: `gmail:${owner}:${id}`,
    kind: "gmail.thread",
    occurredAt: new Date(Date.now() - hoursAgo * 3600_000),
    title: `Thread ${id}`,
    body: `Message ${id}`,
    url: null,
    actors: [],
    entityRefs: [],
    messageIds: [`${id}@x`],
    payload: {},
  });

  it("keeps waiting for the earlier story when this batch can't be sent", async () => {
    const alice = await makeUser({ name: "Alice" });
    const bob = await makeUser({ name: "Bob" });
    const aliceMail = await makeSource({ provider: "GMAIL", ownerId: alice.id });
    const bobMail = await makeSource({ provider: "GMAIL", ownerId: bob.id });
    const opts: { failSubmit?: boolean } = {};
    const { model, calls } = batchingModel(opts);
    // Each person's mail is one theme.
    const themed: BatchStoryModel = {
      ...model,
      groupThemes: async (evs) => ({ themes: [{ eventIds: evs.map((e) => e.id), theme: "Kestrel", ready: true, reason: "" }] }),
    };

    // Alice's thread A goes out in a first batch.
    await ingestEvents(aliceMail, [thread("alice", "A", 5)]);
    expect(await runPipeline({ model: themed, settleMinutes: 0, batch: true })).toMatchObject({ queued: 1 });

    // Next run: Alice's thread B, and Bob's theme with his copies of both A and B. The batch fails.
    // Alice's is older, so it's queued first and Bob's theme overlaps this batch as well as the first.
    await ingestEvents(aliceMail, [thread("alice", "B", 4.5)]);
    await ingestEvents(bobMail, [thread("bob", "A", 4), thread("bob", "B", 2)]);
    opts.failSubmit = true;
    await runPipeline({ model: themed, settleMinutes: 0, batch: true });

    // Alice's B is written directly; Bob's theme still waits for the story about A.
    expect(calls.directWrite).toBe(1);
    const bobs = await db.sourceEvent.findMany({ where: { externalId: { startsWith: "gmail:bob:" } } });
    expect(bobs.map((e) => e.status)).toEqual(["PENDING", "PENDING"]);
  });
});

describe("the Claude batch requests", () => {
  const events: ModelEvent[] = [
    { id: "e1", externalId: "x", provider: "GitHub", kind: "github.pull_request", occurredAt: new Date().toISOString(), title: "PR #1", body: "A long diff…", people: [], entityRefs: [], url: null },
  ];
  const model = () => new AnthropicStoryModel({ apiKey: "test", model: { write: "claude-opus-5-5", check: "claude-sonnet-5-5", read: "claude-haiku-5-5" } });
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

  it("leave out fallbacks and the records' cache marker, and ask for structured output", async () => {
    const sent: Array<{ url: string; body: { requests: Array<{ custom_id: string; params: Record<string, unknown> }> } }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        sent.push({ url: String(url), body: JSON.parse(String(init.body)) });
        return json({ id: "msgbatch_1", type: "message_batch", processing_status: "in_progress" });
      }),
    );
    const id = await model().submitBatch([
      { customId: "job1-write", kind: "write", req: { events, relatedPosts: [], rules: ["Never name customers"] } },
      { customId: "job2-verify", kind: "verify", events, story: storyFor(["e1"]) },
    ]);
    expect(id).toBe("msgbatch_1");
    expect(sent[0].url).toContain("/v1/messages/batches");
    const [w, v] = sent[0].body.requests;
    expect(w.custom_id).toBe("job1-write");
    expect(w.params.model).toBe("claude-opus-5-5");
    expect(v.params.model).toBe("claude-sonnet-5-5");
    for (const r of [w, v]) {
      expect(r.params.fallbacks).toBeUndefined();
      expect(r.params.betas).toBeUndefined();
      expect(r.params.output_config).toMatchObject({ effort: "medium", format: { type: "json_schema" } });
      const content = (r.params.messages as Array<{ content: Array<{ cache_control?: unknown }> }>)[0].content;
      expect(content.every((b) => b.cache_control === undefined)).toBe(true);
    }
  });

  it("are read back from the text block, priced at half, with refusals failing the step", async () => {
    const message = (stop: string, text: string) => ({
      id: "msg",
      type: "message",
      role: "assistant",
      model: "claude-opus-5-5",
      stop_reason: stop,
      content: [
        { type: "thinking", thinking: "", signature: "s" },
        { type: "text", text },
      ],
      usage: { input_tokens: 1_000_000, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    });
    const lines = [
      { custom_id: "a-write", result: { type: "succeeded", message: message("end_turn", JSON.stringify(storyFor(["e1"]))) } },
      { custom_id: "b-write", result: { type: "succeeded", message: message("refusal", "") } },
      { custom_id: "c-verify", result: { type: "expired" } },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).endsWith("/results"))
          return new Response(lines.map((l) => JSON.stringify(l)).join("\n"), { status: 200, headers: { "Content-Type": "application/binary" } });
        return json({ id: "msgbatch_1", type: "message_batch", processing_status: "ended", results_url: "https://api.anthropic.com/v1/messages/batches/msgbatch_1/results" });
      }),
    );
    const m = model();
    const results = await m.batchResults("msgbatch_1");
    expect(results!.get("a-write")).toMatchObject({ ok: true, kind: "write", output: { headline: "Checkout got faster" } });
    expect(results!.get("b-write")).toMatchObject({ ok: false });
    expect(results!.get("c-verify")).toMatchObject({ ok: false });

    // Counted when used. Two million Opus input tokens through a batch: $8 at full price, $4 at the batch discount.
    for (const r of results!.values()) m.chargeBatch(r);
    expect(m.batchUsage["claude-opus-5-5"]).toMatchObject({ calls: 2, input: 2_000_000 });
    await recordUsage("update", m.usage, null, m.batchUsage);
    expect((await db.aiUsage.findFirstOrThrow()).estimatedUsd).toBeCloseTo(4);
  });
});
