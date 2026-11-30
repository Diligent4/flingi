import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { blockedTerms, mentionsBlocked, parseRules, setCompanyRules } from "@/server/rules";
import { generateStory } from "@/server/pipeline/generate";
import { ingestEvents } from "@/server/pipeline/ingest";
import { runPipeline } from "@/server/pipeline/process";
import type { StoryModel, StoryRequest } from "@/server/ai/model";
import { makeSource, makeUser, resetDb } from "./helpers";
import { beforeEach } from "vitest";

beforeEach(resetDb);

describe("rules that name something never to mention", () => {
  it("finds the name in the ways people write it", () => {
    expect(blockedTerms(["investor Northwind Capital should not be mentioned anywhere"])).toEqual(["Northwind Capital"]);
    expect(blockedTerms(["Never mention Acme Ventures."])).toEqual(["Acme Ventures"]);
    expect(blockedTerms(["Don't mention our seed round"])).toEqual(["our seed round"]);
    expect(blockedTerms(['Keep "Project Falcon" out of posts'])).toEqual(["Project Falcon"]);
    expect(blockedTerms(["Write in British English", "Keep it short"])).toEqual([]);
  });

  it("matches whole words, ignoring case", () => {
    expect(mentionsBlocked(["We met northwind capital on Monday"], ["Northwind Capital"])).toEqual(["Northwind Capital"]);
    expect(mentionsBlocked(["Northwind Capitals are different"], ["Northwind Capital"])).toEqual([]);
    expect(mentionsBlocked(["Nothing to see"], ["Northwind Capital"])).toEqual([]);
  });

  it("reads one rule per line", () => {
    expect(parseRules(" Never mention X \n\nNever mention X\nKeep it short")).toEqual(["Never mention X", "Keep it short"]);
  });
});

const base = {
  headline: "Fundraising talks continue",
  summary: "Yael met Northwind Capital to talk about the next round.",
  body: "Details.",
  whyItMatters: "Runway.",
  whatsNew: "New.",
  topics: ["Company"],
  visual: { type: "none" as const },
  relevance: 0.9,
  grounding: 0.95,
  sensitivity: { level: "LOW" as const, reasons: [] },
};

function spyModel(seen: StoryRequest[], story = base): StoryModel {
  return {
    name: "spy",
    assessRelevance: async (evs) => ({ assessments: evs.map((e) => ({ eventId: e.id, score: 0.9, reason: "" })) }),
    clusterEvents: async (evs) => ({ stories: [{ eventIds: evs.map((e) => e.id), rationale: "" }] }),
    writeStory: async (req) => {
      seen.push(req);
      return { ...story, claims: [{ statement: "met", evidenceIds: req.events.map((e) => e.id) }] };
    },
    verifyStory: async () => ({ unsupported: [], grounding: 0.95 }),
  };
}

describe("stories follow the rules", () => {
  const events = [{ id: "e1", externalId: "x", provider: "Gmail", kind: "gmail.thread", occurredAt: new Date().toISOString(), title: "t", body: "b", people: [], entityRefs: [], url: null }];

  it("holds a story that still mentions a name a rule rules out", async () => {
    const v = await generateStory(spyModel([]), events, [], [], undefined, undefined, { rules: ["Northwind Capital should not be mentioned anywhere"] });
    expect(v.ruleFlags).toContain("breaks a rule");
  });

  it("gives the writer the rules and the private-source detail level", async () => {
    const me = await makeUser();
    await db.user.update({ where: { id: me.id }, data: { privateDetail: "light", storyRules: ["Never mention Northwind Capital"] } });
    await setCompanyRules(["Call the product Flingi"], null);
    const gmail = await makeSource({ provider: "GMAIL", ownerId: me.id });
    await ingestEvents(gmail, [
      { provider: "GMAIL", externalId: "gmail:1", kind: "gmail.thread", occurredAt: new Date(Date.now() - 3600_000), title: "Intro", body: "b", url: null, actors: [], entityRefs: [] },
    ]);
    const seen: StoryRequest[] = [];
    await runPipeline({ model: spyModel(seen), settleMinutes: 0 });
    expect(seen[0].rules).toEqual(["Call the product Flingi", "Never mention Northwind Capital"]);
    expect(seen[0].detail).toMatch(/big picture/i);
    const s = await db.suggestion.findFirstOrThrow();
    expect(s.ruleFlags).toContain("breaks a rule");
    expect(s.status).toBe("NEEDS_APPROVAL");
  });
});
