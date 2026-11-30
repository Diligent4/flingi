import { beforeEach, describe, expect, it } from "vitest";
import { db, rootDb } from "@/lib/db";
import { runInWorkspace } from "@/lib/tenant";
import { generateStory } from "@/server/pipeline/generate";
import { plainMentions, settleMentions } from "@/lib/mentions";
import { applyMentionRules } from "@/server/pipeline/generate";
import { ingestEvents } from "@/server/pipeline/ingest";
import { runPipeline } from "@/server/pipeline/process";
import { shareNow } from "@/server/publishing";
import { getPost, listDigest } from "@/server/feed";
import { listNotifications, unreadNotificationCount } from "@/server/notifications";
import type { StoryModel } from "@/server/ai/model";
import type { NormalizedEvent } from "@/server/pipeline/types";
import { makeSource, makeSuggestion, makeUser, makeWorkspace, resetDb } from "./helpers";

beforeEach(resetDb);

const known = new Map([
  ["ana", { name: "Ana Ruiz" }],
  ["bob", { name: "Bob Stone" }],
]);

describe("mention rules for generated text", () => {
  it("keeps mentions of people in the records, names anyone else, and leaves other @words alone", () => {
    expect(settleMentions("@ana paired with @bob on @vercel/queue, thanks @ghost.", new Set(["ana"]), known)).toBe(
      "@ana paired with Bob Stone on @vercel/queue, thanks @ghost.",
    );
  });

  it("plain text shows names", () => {
    expect(plainMentions("@ana shipped it", known)).toBe("Ana Ruiz shipped it");
  });

  it("visuals never carry mentions", () => {
    const story = {
      headline: "@ana ships",
      summary: "s",
      body: "- @bob reviewed",
      whyItMatters: null,
      visual: { type: "flow" as const, steps: [{ label: "@ana writes", isNew: false }, { label: "@bob ships", isNew: true }] },
    };
    applyMentionRules(story, { allowed: new Set(["ana"]), known });
    expect(story.headline).toBe("@ana ships");
    expect(story.body).toBe("- Bob Stone reviewed");
    expect(story.visual).toEqual({ type: "flow", steps: [{ label: "Ana Ruiz writes", isNew: false }, { label: "Bob Stone ships", isNew: true }] });
  });
});

describe("story rules and @handles", () => {
  it('"never mention Bob Stone" catches "@bob" in generated text', async () => {
    const event = { id: "e1", externalId: "x", provider: "Slack", kind: "k", occurredAt: new Date().toISOString(), title: "t", body: "b", people: [], entityRefs: [], url: null };
    const model: StoryModel = {
      name: "fixed",
      assessRelevance: async () => ({ assessments: [] }),
      clusterEvents: async () => ({ stories: [] }),
      writeStory: async () => ({
        headline: "@bob ships it",
        summary: "Done.",
        body: "",
        whyItMatters: "",
        whatsNew: "",
        claims: [{ statement: "s", evidenceIds: ["e1"] }],
        topics: [],
        visual: { type: "none" as const },
        relevance: 0.9,
        grounding: 0.9,
        sensitivity: { level: "LOW" as const, reasons: [] },
      }),
      verifyStory: async () => ({ unsupported: [], grounding: 0.9 }),
    };
    const story = await generateStory(model, [event], [], [], undefined, undefined, { rules: ["Never mention Bob Stone"], people: { allowed: new Set(["bob"]), known } });
    expect(story.headline).toBe("@bob ships it");
    expect(story.ruleFlags).toContain("breaks a rule");
  });
});

describe("the writer and @handles", () => {
  it("sees colleagues with their handles, and may only @mention the people in the records", async () => {
    const ana = await makeUser({ email: "ana@pulse.test", name: "Ana Ruiz" });
    await makeUser({ email: "bob@pulse.test", name: "Bob Stone" });
    await db.providerIdentity.create({ data: { provider: "GITHUB", externalId: "ana-gh", userId: ana.id } });
    const source = await makeSource({ provider: "GITHUB", policy: "MANUAL" });
    const event: NormalizedEvent = {
      provider: "GITHUB",
      externalId: "github:acme/app#pr/7",
      kind: "github.pull_request",
      occurredAt: new Date(Date.now() - 2 * 3600_000),
      title: "PR #7: Faster builds",
      body: "Caches dependencies",
      url: "https://github.com/acme/app/pull/7",
      actors: [{ provider: "GITHUB", externalId: "ana-gh" }],
      entityRefs: [],
      payload: { repo: "acme/app", number: 7, author: "ana-gh" },
    };
    await ingestEvents(source, [event]);

    const people: string[][] = [];
    const model: StoryModel = {
      name: "spy",
      assessRelevance: async (evs) => ({ assessments: evs.map((e) => ({ eventId: e.id, score: 0.9, reason: "" })) }),
      clusterEvents: async (evs) => ({ stories: [{ eventIds: evs.map((e) => e.id), rationale: "one" }] }),
      writeStory: async (req) => {
        people.push(req.events[0].people);
        return {
          headline: "@ana makes builds faster",
          summary: "@ana cached dependencies, as @bob suggested to @nobody.",
          body: "- Cached",
          whyItMatters: "Less waiting.",
          whatsNew: "New.",
          claims: [{ statement: "cached", evidenceIds: req.events.map((e) => e.id) }],
          topics: [],
          visual: { type: "none" as const },
          relevance: 0.9,
          grounding: 0.95,
          sensitivity: { level: "LOW" as const, reasons: [] },
        };
      },
      verifyStory: async () => ({ unsupported: [], grounding: 0.95 }),
    };
    await runPipeline({ model, settleMinutes: 0 });

    expect(people[0]).toEqual(["Ana Ruiz (@ana)"]);
    const s = await db.suggestion.findFirstOrThrow();
    expect(s.headline).toBe("@ana makes builds faster");
    expect(s.summary).toBe("@ana cached dependencies, as Bob Stone suggested to @nobody.");
    const digest = await listDigest(ana.id);
    expect(digest.pending[0].mentions.map((m) => m.id)).toEqual([ana.id]);
  });
});

describe("mentions in published posts", () => {
  async function publishWith(ownerId: string, headline: string, summary = "Something meaningful changed for the team.") {
    const source = await makeSource({ provider: "SLACK" });
    const s = await makeSuggestion({ sourceId: source.id, ownerId, status: "NEEDS_APPROVAL" });
    await db.suggestion.update({ where: { id: s.id }, data: { headline, summary } });
    return shareNow(ownerId, s.id, s.revision);
  }

  it("records who a post mentions and tells them, but not the author", async () => {
    const author = await makeUser({ email: "maya@pulse.test", name: "Maya" });
    const carol = await makeUser({ email: "carol@pulse.test", name: "Carol" });
    const post = await publishWith(author.id, "Thanks @carol for the launch", "@maya and @carol shipped it");

    expect((await db.postMention.findMany({ where: { postId: post.id } })).map((m) => m.userId).sort()).toEqual([author.id, carol.id].sort());
    const dto = await getPost(carol.id, post.id);
    expect(dto!.mentions.map((m) => m.handle).sort()).toEqual(["carol", "maya"]);

    const { items } = await listNotifications(carol.id);
    expect(items).toMatchObject([{ kind: "post_mention", actor: { id: author.id }, post: { id: post.id, headline: "Thanks Carol for the launch" }, unread: true }]);
    expect(await unreadNotificationCount(carol.id)).toBe(1);
    expect((await listNotifications(author.id)).items.filter((n) => n.kind === "post_mention")).toHaveLength(0);
  });

  it("never mentions someone from another workspace", async () => {
    const author = await makeUser({ email: "maya@pulse.test" });
    const other = await makeWorkspace("othercorp");
    await runInWorkspace(other.id, () => rootDb.user.create({ data: { email: "carol@othercorp.test", name: "Carol", workspaceId: other.id } }));
    const post = await publishWith(author.id, "Thanks @carol for the launch");
    expect(await db.postMention.count({ where: { postId: post.id } })).toBe(0);
  });

  it("a hidden post stops notifying", async () => {
    const author = await makeUser({ email: "maya@pulse.test" });
    const carol = await makeUser({ email: "carol@pulse.test" });
    const post = await publishWith(author.id, "Thanks @carol for the launch");
    await db.post.update({ where: { id: post.id }, data: { hiddenAt: new Date() } });
    expect((await listNotifications(carol.id)).items).toHaveLength(0);
    expect(await unreadNotificationCount(carol.id)).toBe(0);
  });
});
