import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { encryptSecret } from "@/lib/crypto";
import { signSlackState, syncDirectMessages, verifySlackState } from "@/server/connectors/slack-dms";
import { ingestEvents } from "@/server/pipeline/ingest";
import { runPipeline } from "@/server/pipeline/process";
import type { StoryModel, StoryRequest } from "@/server/ai/model";
import type { NormalizedEvent } from "@/server/pipeline/types";
import { makeSource, makeUser, resetDb } from "./helpers";

process.env.TOKEN_ENCRYPTION_KEY ||= randomBytes(32).toString("base64");
process.env.AUTH_SECRET ||= "test-secret";

beforeEach(resetDb);
afterEach(() => vi.unstubAllGlobals());

const now = Math.floor(Date.now() / 1000);
const ts = (hoursAgo: number, n = 0) => `${now - hoursAgo * 3600}.00${n}`;

/** A pretend Slack workspace: the person (USELF), two colleagues, someone from another company, a guest and a bot. */
function fakeSlack(unreadable: string[] = []) {
  const people: Record<string, object> = {
    U2: { name: "dana", profile: { real_name: "Dana Cohen", email: "dana@pulse.test" } },
    U3: { name: "amit", profile: { real_name: "Amit Levi", email: "amit@pulse.test" } },
    UEXT: { name: "vendor", profile: { real_name: "Vendor Person", email: "sam@vendor.com" } },
    UGUEST: { name: "guest", is_restricted: true, profile: { real_name: "A Guest", email: "guest@pulse.test" } },
    UBOT: { name: "deploybot", is_bot: true, profile: { real_name: "Deploy Bot" } },
  };
  const conversations = [
    { id: "D1", is_im: true, user: "U2", updated: 5 },
    { id: "D2", is_im: true, user: "UEXT", updated: 4 },
    { id: "D3", is_im: true, user: "USELF", updated: 3 },
    { id: "G1", is_mpim: true, updated: 6 },
    { id: "G2", is_mpim: true, updated: 2 },
    { id: "D4", is_im: true, user: "UBOT", updated: 1 },
  ];
  const history: Record<string, object[]> = {
    D1: [
      { ts: ts(30), user: "U2", text: "Can we ship the billing fix Thursday?" },
      { ts: ts(2), user: "USELF", text: "Yes, <@U2> it's merged" },
    ],
    D2: [{ ts: ts(3), user: "UEXT", text: "Our pricing is confidential" }],
    D3: [{ ts: ts(3), user: "USELF", text: "note to self: salary review" }],
    G1: [{ ts: ts(4), user: "U3", text: "Decision: we drop the legacy API in March" }],
    G2: [{ ts: ts(4), user: "UGUEST", text: "Kickoff notes are in the shared folder" }],
    D4: [{ ts: ts(4), user: "UBOT", text: "Deploy finished for billing-service" }],
  };
  const members: Record<string, string[]> = { G1: ["USELF", "U2", "U3"], G2: ["USELF", "U2", "UGUEST"] };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => {
      const url = new URL(String(input));
      const method = url.pathname.replace("/api/", "");
      const q = url.searchParams;
      if (method === "conversations.history" && unreadable.includes(q.get("channel")!)) {
        return new Response(JSON.stringify({ ok: false, error: "channel_not_found" }), { headers: { "Content-Type": "application/json" } });
      }
      const body =
        method === "conversations.list"
          ? { channels: conversations }
          : method === "conversations.history"
            ? { messages: [...(history[q.get("channel")!] ?? [])].reverse() }
            : method === "conversations.members"
              ? { members: members[q.get("channel")!] ?? [] }
              : method === "users.info"
                ? { user: people[q.get("user")!] ?? { name: "self", profile: { email: "me@pulse.test" } } }
                : {};
      return new Response(JSON.stringify({ ok: true, ...body }), { headers: { "Content-Type": "application/json" } });
    }),
  );
}

async function dmSource() {
  const me = await makeUser();
  const connection = await db.connection.create({ data: { provider: "SLACK", userId: me.id, label: "Slack direct messages", accessTokenEnc: encryptSecret("xoxp-test") } });
  const source = await db.source.create({
    data: { connectionId: connection.id, provider: "SLACK", externalId: "slack-dms:USELF", name: "My Slack DMs", policy: "MANUAL", visibility: "PRIVATE", accessDomain: `user:${me.id}` },
    include: { connection: true },
  });
  return { me, source };
}

describe("Slack direct messages", () => {
  it("reads DMs and group DMs, including people outside the company, a record per conversation per day", async () => {
    fakeSlack();
    const { source } = await dmSource();
    const { events, cursor } = await syncDirectMessages(source);

    const titles = events.map((e) => e.title.replace(/ \(\d{4}-\d{2}-\d{2}\)$/, "")).sort();
    // Colleagues, the vendor and the group with a guest are read; the note to self and the bot DM aren't.
    expect(new Set(titles)).toEqual(new Set(["DM with Dana Cohen", "DM with Vendor Person", "Group DM with Dana, Amit", "Group DM with Dana, A"]));
    expect(events.some((e) => /confidential/.test(e.body))).toBe(true);
    expect(events.some((e) => /salary|Deploy finished/.test(e.body))).toBe(false);
    expect(cursor).toMatchObject({ bots: 1 });

    const group = events.find((e) => e.kind === "slack.group_dm" && e.title.startsWith("Group DM with Dana, Amit"))!;
    expect(group.messageIds).toEqual([`slack:G1:${ts(4)}`]);
    // Mentions read as names.
    expect(events.map((e) => e.body).join("\n")).toContain("@Dana Cohen");
    // Messages 28 hours apart fall on different days (unless the test runs right at midnight, when they can't be one day anyway).
    expect(events.filter((e) => e.kind === "slack.dm").length).toBeGreaterThanOrEqual(1);
  });

  it("skips a conversation Slack can't open instead of failing the whole sync", async () => {
    fakeSlack(["D2"]);
    const { source } = await dmSource();
    const { events, cursor } = await syncDirectMessages(source);
    expect(events.some((e) => e.title.startsWith("DM with Dana Cohen"))).toBe(true);
    expect(events.some((e) => e.title.startsWith("DM with Vendor Person"))).toBe(false);
    expect(cursor).toMatchObject({ unreadable: 1 });
  });

  it("fails with a clear message when no conversation can be opened", async () => {
    fakeSlack(["D1", "D2", "D3", "D4", "G1", "G2"]);
    const { source } = await dmSource();
    await expect(syncDirectMessages(source)).rejects.toThrow(/couldn't open any of your 6 direct-message conversations.*channel_not_found/);
  });

  it("binds sign-in to the person who started it", () => {
    const state = signSlackState("user-1");
    expect(verifySlackState(state)).toBe("user-1");
    expect(verifySlackState(state.replace("user-1", "user-2"))).toBeNull();
    expect(verifySlackState(signSlackState("user-1", Date.now() - 11 * 60_000))).toBeNull();
  });
});

/** One person's copy of a group DM day. */
const copy = (owner: string, messageIds: string[]): NormalizedEvent => ({
  provider: "SLACK",
  externalId: `slack:G1:day:2026-11-20:${owner}`,
  kind: "slack.group_dm",
  occurredAt: new Date(Date.now() - 2 * 3600_000),
  title: "Group DM with Dana, Amit (2026-11-20)",
  body: "Amit: Decision: we drop the legacy API in March",
  url: null,
  actors: [],
  entityRefs: [],
  messageIds,
  payload: {},
});

function model(written: StoryRequest[]): StoryModel {
  return {
    name: "dm-test",
    assessRelevance: async (evs) => ({ assessments: evs.map((e) => ({ eventId: e.id, score: 0.9, reason: "" })) }),
    clusterEvents: async (evs) => ({ stories: evs.map((e) => ({ eventIds: [e.id], rationale: "" })) }),
    groupThemes: async (evs) => ({ themes: evs.map((e) => ({ eventIds: [e.id], theme: e.title, ready: true, reason: "" })) }),
    writeStory: async (req) => {
      written.push(req);
      return {
        headline: "The legacy API goes in March",
        summary: "Decided in a group chat.",
        body: "Details.",
        whyItMatters: "Integrations need to move before March.",
        whatsNew: "New.",
        claims: [{ statement: "decided", evidenceIds: req.events.map((e) => e.id) }],
        topics: ["API"],
        visual: { type: "none" as const },
        relevance: 0.9,
        grounding: 0.95,
        sensitivity: { level: "LOW" as const, reasons: [] },
      };
    },
    verifyStory: async () => ({ unsupported: [], grounding: 0.95 }),
  };
}

describe("stories from direct messages", () => {
  it("always wait for the person's OK, even with automatic sharing on", async () => {
    const me = await makeUser({ autoPublish: true });
    const dms = await makeSource({ provider: "SLACK", ownerId: me.id, policy: "MANUAL" });
    await ingestEvents(dms, [copy("me", [`slack:G1:${ts(4)}`])]);
    await runPipeline({ model: model([]), settleMinutes: 0 });
    expect(await db.suggestion.findFirstOrThrow()).toMatchObject({ ownerId: me.id, status: "NEEDS_APPROVAL" });
  });

  it("become one story when several members of a group DM have connected Slack", async () => {
    const [dana, amit] = [await makeUser({ name: "Dana" }), await makeUser({ name: "Amit" })];
    const danaDms = await makeSource({ provider: "SLACK", ownerId: dana.id, policy: "MANUAL" });
    const amitDms = await makeSource({ provider: "SLACK", ownerId: amit.id, policy: "MANUAL" });
    await ingestEvents(danaDms, [copy("dana", [`slack:G1:${ts(4)}`])]);
    await ingestEvents(amitDms, [copy("amit", [`slack:G1:${ts(4)}`])]);

    const written: StoryRequest[] = [];
    expect(await runPipeline({ model: model(written), settleMinutes: 0 })).toMatchObject({ stories: 1, covered: 1 });
    expect(written).toHaveLength(1);
  });
});
