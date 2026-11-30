import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { ingestEvents } from "@/server/pipeline/ingest";
import { runPipeline } from "@/server/pipeline/process";
import { AnthropicStoryModel } from "@/server/ai/anthropic";
import type { ModelEvent, StoryModel } from "@/server/ai/model";
import type { NormalizedEvent } from "@/server/pipeline/types";
import { makeSource, resetDb } from "./helpers";

beforeEach(resetDb);
afterEach(() => vi.unstubAllGlobals());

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

/** A model that counts what it's asked to do. */
function countingModel() {
  const calls = { relevance: 0, write: 0 };
  const model: StoryModel = {
    name: "counting",
    assessRelevance: async (evs) => {
      calls.relevance += evs.length;
      return { assessments: evs.map((e) => ({ eventId: e.id, score: 0.9, reason: "" })) };
    },
    clusterEvents: async (evs) => ({ stories: [{ eventIds: evs.map((e) => e.id), rationale: "" }] }),
    writeStory: async () => {
      calls.write++;
      throw new Error("not expected in this test");
    },
    verifyStory: async () => ({ unsupported: [], grounding: 0.9 }),
  };
  return { model, calls };
}

describe("records from switched-off sources", () => {
  it("are never sent to the model, and wait until the source is back on", async () => {
    const off = await makeSource({ provider: "GITHUB" });
    const excluded = await makeSource({ provider: "GITHUB", policy: "EXCLUDED" });
    await ingestEvents(off, [pr(1)]);
    await ingestEvents(excluded, [pr(2)]);
    await db.source.update({ where: { id: off.id }, data: { enabled: false } });

    const { model, calls } = countingModel();
    await runPipeline({ model, settleMinutes: 0 });
    expect(calls).toEqual({ relevance: 0, write: 0 });
    expect((await db.sourceEvent.findMany()).map((e) => e.status)).toEqual(["PENDING", "PENDING"]);

    // Turned back on: picked up again.
    await db.source.update({ where: { id: off.id }, data: { enabled: true } });
    await runPipeline({ model, settleMinutes: 0 }).catch(() => undefined);
    expect(calls.relevance).toBe(1);
  });
});

describe("prompt caching of the source records", () => {
  /** Captures each request body sent to the Claude API, then fails it so no real call is made. */
  function captureRequests() {
    const bodies: Array<{ messages: Array<{ content: Array<{ text: string; cache_control?: unknown }> }> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "captured" } }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
    return bodies;
  }
  const model = () => new AnthropicStoryModel({ apiKey: "test", model: { write: "claude-opus-5-5", check: "claude-sonnet-5-5", read: "claude-haiku-5-5" } });
  const events: ModelEvent[] = [
    { id: "e1", externalId: "x", provider: "GitHub", kind: "github.pull_request", occurredAt: new Date().toISOString(), title: "PR #1", body: "A long diff…", people: [], entityRefs: [], url: null },
  ];

  it("lets the rewrite reuse the first draft's prompt, with only the feedback added after it", async () => {
    const bodies = captureRequests();
    const m = model();
    await m.writeStory({ events, relatedPosts: [] }).catch(() => undefined);
    await m.writeStory({ events, relatedPosts: [], feedback: ["The launch date isn't in the records"] }).catch(() => undefined);

    const [first, rewrite] = bodies.map((b) => b.messages[0].content);
    expect(first).toHaveLength(1); // no empty feedback block
    expect(first[0].cache_control).toEqual({ type: "ephemeral" });
    expect(rewrite[0]).toEqual(first[0]); // byte-identical cached prefix
    expect(rewrite[1].cache_control).toBeUndefined();
    expect(rewrite[1].text).toContain("launch date");
  });

  it("puts the records before the draft in the fact-check, so the second check reuses them", async () => {
    const bodies = captureRequests();
    const m = model();
    const draft = (headline: string) => ({
      headline,
      summary: "s",
      body: "- b",
      whyItMatters: "w",
      whatsNew: "n",
      claims: [],
      topics: [],
      visual: { type: "none" as const },
      relevance: 0.9,
      grounding: 0.9,
      sensitivity: { level: "LOW" as const, reasons: [] },
    });
    await m.verifyStory(events, draft("First draft")).catch(() => undefined);
    await m.verifyStory(events, draft("Second draft")).catch(() => undefined);

    const [a, b] = bodies.map((x) => x.messages[0].content);
    expect(a[0].text).toContain("<source_record");
    expect(a[0].text).not.toContain("<draft>");
    expect(a[0].cache_control).toEqual({ type: "ephemeral" });
    expect(b[0]).toEqual(a[0]);
    expect(b[1].text).toContain("Second draft");
  });
});

describe("mail themes that are still building", () => {
  const mail = (id: string): NormalizedEvent => ({
    ...pr(0),
    provider: "GMAIL",
    externalId: `gmail:${id}`,
    kind: "gmail.thread",
    title: id,
    occurredAt: new Date(Date.now() - 3600_000),
    payload: {},
  });

  function waitingModel() {
    const calls = { themes: 0 };
    const model: StoryModel = {
      ...countingModel().model,
      groupThemes: async (evs) => {
        calls.themes++;
        return { themes: [{ eventIds: evs.map((e) => e.id), theme: "US groundwork", ready: false, reason: "" }] };
      },
    };
    return { model, calls };
  }

  it("aren't sent to the model again until the mail or the day changes", async () => {
    const { makeUser } = await import("./helpers");
    const me = await makeUser();
    const gmail = await makeSource({ provider: "GMAIL", ownerId: me.id });
    await ingestEvents(gmail, [mail("intro"), mail("coffee")]);
    const { model, calls } = waitingModel();
    const now = new Date();

    expect((await runPipeline({ model, settleMinutes: 0, now })).waiting).toBe(2);
    expect((await runPipeline({ model, settleMinutes: 0, now: new Date(now.getTime() + 60_000) })).waiting).toBe(2);
    expect(calls.themes).toBe(1);

    // New mail: asked again.
    await ingestEvents(gmail, [mail("conference")]);
    await runPipeline({ model, settleMinutes: 0, now: new Date(now.getTime() + 120_000) });
    expect(calls.themes).toBe(2);

    // The next day: asked again, since a theme can turn ready as time passes.
    await runPipeline({ model, settleMinutes: 0, now: new Date(now.getTime() + 24 * 3600_000) });
    expect(calls.themes).toBe(3);
  });
});
