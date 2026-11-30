import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { ingestEvents } from "@/server/pipeline/ingest";
import { runPipeline } from "@/server/pipeline/process";
import { keepPrivate, shareNow } from "@/server/publishing";
import { hidePost } from "@/server/moderation";
import { normalizeMessageId, threadToEvent } from "@/server/connectors/gmail";
import type { StoryModel, StoryRequest } from "@/server/ai/model";
import type { NormalizedEvent } from "@/server/pipeline/types";
import { makeSource, makeUser, resetDb } from "./helpers";

beforeEach(resetDb);

/** One person's copy of a mail thread. Message ids are what make two copies the same conversation. */
const copy = (owner: string, thread: string, messageIds: string[], hoursAgo = 2, title = "Kestrel pilot plan"): NormalizedEvent => ({
  provider: "GMAIL",
  externalId: `gmail:${owner}:${thread}:${messageIds.length}`,
  kind: "gmail.thread",
  occurredAt: new Date(Date.now() - hoursAgo * 3600_000),
  title,
  body: messageIds.map((m) => `From: someone\n\nMessage ${m}`).join("\n\n---\n\n"),
  url: null,
  actors: [],
  entityRefs: [],
  messageIds,
  payload: {},
});

function model(written: StoryRequest[], headline = "Kestrel agrees to a December pilot"): StoryModel {
  return {
    name: "shared-mail",
    assessRelevance: async (evs) => ({ assessments: evs.map((e) => ({ eventId: e.id, score: 0.9, reason: "" })) }),
    clusterEvents: async (evs) => ({ stories: evs.map((e) => ({ eventIds: [e.id], rationale: "" })) }),
    groupThemes: async (evs) => ({ themes: evs.map((e) => ({ eventIds: [e.id], theme: e.title, ready: true, reason: "" })) }),
    writeStory: async (req) => {
      written.push(req);
      return {
        headline,
        summary: "The customer signed off on the pilot plan.",
        body: "Details.",
        whyItMatters: "First pilot.",
        whatsNew: "New.",
        claims: [{ statement: "agreed", evidenceIds: req.events.map((e) => e.id) }],
        topics: ["Kestrel"],
        visual: { type: "none" as const },
        relevance: 0.9,
        grounding: 0.95,
        sensitivity: { level: "LOW" as const, reasons: [] },
      };
    },
    verifyStory: async () => ({ unsupported: [], grounding: 0.95 }),
  };
}

async function twoPeople() {
  const alice = await makeUser({ name: "Alice" });
  const bob = await makeUser({ name: "Bob" });
  return {
    alice,
    bob,
    aliceMail: await makeSource({ provider: "GMAIL", ownerId: alice.id }),
    bobMail: await makeSource({ provider: "GMAIL", ownerId: bob.id }),
  };
}

const run = (written: StoryRequest[], headline?: string) => runPipeline({ model: model(written, headline), settleMinutes: 0 });

describe("the same email in two people's mailboxes", () => {
  it("becomes one story, and the second person is credited on it", async () => {
    const { alice, bob, aliceMail, bobMail } = await twoPeople();
    await ingestEvents(aliceMail, [copy("alice", "t1", ["m1@x", "m2@x"], 3)]);
    await ingestEvents(bobMail, [copy("bob", "t9", ["m1@x", "m2@x"], 2)]);

    const written: StoryRequest[] = [];
    const report = await run(written);

    expect(written).toHaveLength(1);
    expect(report).toMatchObject({ stories: 1, covered: 1 });
    const [story] = await db.suggestion.findMany();
    expect(story.ownerId).toBe(alice.id);
    expect(story.contributorIds).toContain(bob.id);
    const bobs = await db.sourceEvent.findFirstOrThrow({ where: { source: { id: bobMail.id } } });
    expect(bobs).toMatchObject({ status: "IGNORED", coveredBySuggestionId: story.id });
  });

  it("is also caught when the first story was written in an earlier run, and credits the published post", async () => {
    const { alice, bob, aliceMail, bobMail } = await twoPeople();
    await ingestEvents(aliceMail, [copy("alice", "t1", ["m1@x"], 3)]);
    await run([]);
    const story = await db.suggestion.findFirstOrThrow();
    const post = await shareNow(alice.id, story.id);

    await ingestEvents(bobMail, [copy("bob", "t9", ["m1@x"], 1)]);
    const written: StoryRequest[] = [];
    expect(await run(written)).toMatchObject({ covered: 1, stories: 0 });
    expect(written).toHaveLength(0);
    expect(await db.postContributor.findUnique({ where: { postId_userId: { postId: post.id, userId: bob.id } } })).not.toBeNull();
  });

  it("still writes a story when a copy has something new, telling the writer what's already known", async () => {
    const { aliceMail, bobMail } = await twoPeople();
    await ingestEvents(aliceMail, [copy("alice", "t1", ["m1@x", "m2@x"], 3)]);
    // Bob's copy has a reply Alice wasn't on.
    await ingestEvents(bobMail, [copy("bob", "t9", ["m1@x", "m2@x", "m3@x"], 2)]);

    const written: StoryRequest[] = [];
    expect(await run(written)).toMatchObject({ stories: 2, covered: 0 });
    expect(written[0].events[0].body).not.toContain("already covered");
    expect(written[1].events[0].body).toContain("2 of the 3 messages in this thread are already covered");
  });

  it("brings the second copy back if the first person keeps their story private", async () => {
    const { alice, bob, aliceMail, bobMail } = await twoPeople();
    await ingestEvents(aliceMail, [copy("alice", "t1", ["m1@x"], 3)]);
    await ingestEvents(bobMail, [copy("bob", "t9", ["m1@x"], 2)]);
    await run([]);
    const story = await db.suggestion.findFirstOrThrow();
    await keepPrivate(alice.id, story.id);

    const written: StoryRequest[] = [];
    expect(await run(written)).toMatchObject({ stories: 1, covered: 0 });
    expect(written).toHaveLength(1);
    expect(await db.suggestion.count({ where: { ownerId: bob.id, status: "SCHEDULED" } })).toBe(1);
  });

  it("ignores stories an administrator hid", async () => {
    const { alice, aliceMail, bobMail } = await twoPeople();
    const admin = await makeUser({ role: "ADMIN" });
    await ingestEvents(aliceMail, [copy("alice", "t1", ["m1@x"], 3)]);
    await run([]);
    const post = await shareNow(alice.id, (await db.suggestion.findFirstOrThrow()).id);
    await hidePost(admin.id, post.id);

    await ingestEvents(bobMail, [copy("bob", "t9", ["m1@x"], 1)]);
    const written: StoryRequest[] = [];
    expect(await run(written)).toMatchObject({ stories: 1, covered: 0 });
  });

  it("doesn't credit someone on a story that mentions what they asked never to be mentioned", async () => {
    const { bob, aliceMail, bobMail } = await twoPeople();
    await db.user.update({ where: { id: bob.id }, data: { storyRules: ["Never mention Kestrel"] } });
    await ingestEvents(aliceMail, [copy("alice", "t1", ["m1@x"], 3)]);
    await ingestEvents(bobMail, [copy("bob", "t9", ["m1@x"], 2)]);
    expect(await run([])).toMatchObject({ covered: 1 });
    expect((await db.suggestion.findFirstOrThrow()).contributorIds).not.toContain(bob.id);
  });

  it("keeps a theme that mixes covered mail with new mail", async () => {
    const { aliceMail, bobMail } = await twoPeople();
    await ingestEvents(aliceMail, [copy("alice", "t1", ["m1@x"], 3)]);
    await run([]);
    await ingestEvents(bobMail, [copy("bob", "t9", ["m1@x"], 2), copy("bob", "t10", ["n1@x"], 2, "Kestrel security review")]);
    const written: StoryRequest[] = [];
    const themed: StoryModel = { ...model(written), groupThemes: async (evs) => ({ themes: [{ eventIds: evs.map((e) => e.id), theme: "Kestrel", ready: true, reason: "" }] }) };
    expect(await runPipeline({ model: themed, settleMinutes: 0 })).toMatchObject({ stories: 1, covered: 0 });
    const bodies = written[0].events.map((e) => e.body);
    expect(bodies.some((b) => b.includes("every message in this thread is already covered"))).toBe(true);
    expect(bodies.some((b) => b.includes("security") || b.includes("n1@x"))).toBe(true);
  });
});

describe("one person's thread growing", () => {
  it("still writes up a new reply to a thread that was already a story", async () => {
    const me = await makeUser();
    const gmail = await makeSource({ provider: "GMAIL", ownerId: me.id });
    await ingestEvents(gmail, [copy("me", "t1", ["m1@x"], 5)]);
    await run([]);
    await ingestEvents(gmail, [copy("me", "t1", ["m1@x", "m2@x"], 1)]);
    const written: StoryRequest[] = [];
    expect(await run(written)).toMatchObject({ stories: 1, covered: 0 });
    expect(written[0].events[0].body).toContain("1 of the 2 messages");
  });
});

describe("reading message ids from Gmail", () => {
  it("normalises the Message-ID header the same way for every recipient", () => {
    expect(normalizeMessageId(" <CAF+abc=1@Mail.Gmail.com> ")).toBe("caf+abc=1@mail.gmail.com");
    expect(normalizeMessageId("")).toBeNull();
    expect(normalizeMessageId("garbage")).toBeNull();
  });

  it("puts every message's id on the thread record", () => {
    const msg = (id: string, mid: string) => ({
      id,
      internalDate: String(Date.now()),
      payload: { mimeType: "text/plain", body: { data: Buffer.from("hi").toString("base64url") }, headers: [{ name: "Message-ID", value: mid }, { name: "From", value: "a@b.example" }] },
    });
    const ev = threadToEvent("t", [msg("1", "<a@x>"), msg("2", "<B@x>"), msg("3", "<a@x>")], "me@co.example");
    expect(ev!.messageIds).toEqual(["a@x", "b@x"]);
  });
});
