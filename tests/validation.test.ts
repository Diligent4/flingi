import { describe, expect, it } from "vitest";
import { validateStory, generateStory, firstSentenceIfLong, toBullets } from "@/server/pipeline/generate";
import type { ModelEvent, StoryModel } from "@/server/ai/model";
import type { StoryOutput } from "@/server/ai/schemas";

const events: ModelEvent[] = [
  {
    id: "e1",
    externalId: "x1",
    provider: "GitHub",
    kind: "github.pull_request",
    occurredAt: "2026-11-10T10:00:00.000Z",
    title: "PR #9: Cache tenant settings",
    body: "Tenant settings are now cached for 60 seconds. Measured on staging: p95 page load went from 840ms to 610ms.",
    people: ["Ana"],
    entityRefs: [],
    url: null,
  },
];

const base: StoryOutput = {
  headline: "Settings pages load faster",
  summary: "Tenant settings are cached for 60 seconds.",
  body: "Details.",
  whyItMatters: "Pages feel quicker.",
  whatsNew: "New cache.",
  claims: [{ statement: "cached for 60 seconds", evidenceIds: ["e1"] }],
  topics: ["Performance"],
  visual: { type: "none" },
  relevance: 0.8,
  grounding: 0.9,
  sensitivity: { level: "LOW", reasons: [] },
};

describe("story validation", () => {
  it("keeps a metric visual whose numbers are stated in the evidence", () => {
    const v = validateStory(
      { ...base, visual: { type: "metric", metrics: [{ label: "p95 page load", before: "840ms", after: "610ms", quote: "p95 page load went from 840ms to 610ms" }] } },
      events,
      0.9,
      [],
    );
    expect(v.visual?.type).toBe("metric");
  });

  it("drops a metric visual with an invented number", () => {
    const v = validateStory(
      { ...base, visual: { type: "metric", metrics: [{ label: "p95 page load", before: "840ms", after: "400ms", quote: "p95 page load went from 840ms to 610ms" }] } },
      events,
      0.9,
      [],
    );
    expect(v.visual).toBeNull();
    expect(v.validationNotes.join(" ")).toContain("400");
  });

  it("drops a metric visual whose quote is not in the evidence", () => {
    const v = validateStory(
      { ...base, visual: { type: "metric", metrics: [{ label: "Faster", value: "2x", quote: "pages are 2x faster" }] } },
      events,
      0.9,
      [],
    );
    expect(v.visual).toBeNull();
  });

  it("drops a system diagram that references unknown components", () => {
    const v = validateStory(
      { ...base, visual: { type: "system", nodes: [{ id: "a", label: "App" }, { id: "b", label: "Cache" }], edges: [{ from: "a", to: "z" }] } },
      events,
      0.9,
      [],
    );
    expect(v.visual).toBeNull();
  });

  it("drops a timeline with dates not in the evidence", () => {
    const v = validateStory({ ...base, visual: { type: "timeline", events: [{ date: "2026-11-10", label: "Merged" }, { date: "2027-02-01", label: "GA" }] } }, events, 0.9, []);
    expect(v.visual).toBeNull();
  });

  it("lowers grounding when claims cite no valid evidence", () => {
    const v = validateStory({ ...base, claims: [{ statement: "Customers love it", evidenceIds: ["nope"] }] }, events, 0.95, []);
    expect(v.grounding).toBeLessThanOrEqual(0.6);
  });

  it("uses the lower of model and verifier grounding", () => {
    expect(validateStory(base, events, 0.4, []).grounding).toBe(0.4);
  });

  it("strips emoji from generated text", () => {
    const v = validateStory({ ...base, headline: "Faster settings \u{1F680}", topics: ["Perf \u{26A1}"] }, events, 0.9, []);
    expect(v.headline).toBe("Faster settings");
    expect(v.topics).toEqual(["Perf"]);
  });

  it("flags sensitive content in private source text even if the draft omits it", () => {
    const v = validateStory(base, events, 0.9, ["They asked for a 20% discount"]);
    expect(v.ruleFlags).toContain("commercial terms");
  });

  it("rewrites once when the fact-check finds unsupported statements", async () => {
    const calls: string[] = [];
    const model: StoryModel = {
      name: "fake",
      assessRelevance: async () => ({ assessments: [] }),
      clusterEvents: async () => ({ stories: [] }),
      writeStory: async (req) => {
        calls.push(req.feedback ? "rewrite" : "write");
        return req.feedback ? base : { ...base, summary: "Pages are now 3x faster in production." };
      },
      verifyStory: async (_e, story) =>
        story.summary.includes("3x") ? { unsupported: [{ statement: "3x faster in production", problem: "not stated" }], grounding: 0.3 } : { unsupported: [], grounding: 0.92 },
    };
    const v = await generateStory(model, events, [], []);
    expect(calls).toEqual(["write", "rewrite"]);
    expect(v.summary).toBe(base.summary);
    expect(v.grounding).toBeCloseTo(0.9);
  });
});

describe("brevity", () => {
  it("cuts an over-long summary to its first sentence", () => {
    const long = "Retries now resume where they stopped. " + "Extra detail that nobody skimming the feed needs to read right now. ".repeat(4);
    expect(firstSentenceIfLong(long, 180)).toBe("Retries now resume where they stopped.");
    expect(firstSentenceIfLong("Short one. Two.", 180)).toBe("Short one. Two.");
  });

  it("turns details into at most five bullets", () => {
    expect(toBullets("First paragraph.\n\nSecond paragraph.")).toBe("- First paragraph.\n- Second paragraph.");
    expect(toBullets("- a\n* b\n- c\n- d\n- e\n- f").split("\n")).toHaveLength(5);
  });
});
