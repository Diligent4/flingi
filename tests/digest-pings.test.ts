import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { digestLink, pingText, sendDigestPings } from "@/server/digest-pings";
import { makeSource, makeSuggestion, makeUser, resetDb } from "./helpers";

beforeEach(async () => {
  await resetDb();
  vi.stubEnv("SLACK_BOT_TOKEN", "xoxb-test");
  vi.stubEnv("APP_URL", "https://flingi.example");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type Sent = { channel: string; text: string };

/** Stubs Slack: records each message, answering with `reply` (ok by default). */
function stubSlack(reply: (body: Sent) => { ok: boolean; error?: string } = () => ({ ok: true })) {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe("https://slack.com/api/chat.postMessage");
      const body = JSON.parse(String(init.body)) as Sent;
      sent.push(body);
      return new Response(JSON.stringify(reply(body)), { status: 200, headers: { "Content-Type": "application/json" } });
    }),
  );
  return sent;
}

async function slackPerson(slackId: string, overrides: Parameters<typeof makeUser>[0] = {}) {
  const user = await makeUser(overrides);
  await db.providerIdentity.create({ data: { provider: "SLACK", externalId: slackId, userId: user.id } });
  return user;
}

const later = () => Date.now() + 60_000;

describe("digest pings", () => {
  it("sends one message per person with a count, the share time and a link, never the text", async () => {
    const sent = stubSlack();
    const maya = await slackPerson("U_MAYA");
    const source = await makeSource({ provider: "SLACK" });
    const s1 = await makeSuggestion({ sourceId: source.id, ownerId: maya.id, status: "SCHEDULED" });
    await makeSuggestion({ sourceId: source.id, ownerId: maya.id, status: "NEEDS_APPROVAL" });

    const report = await sendDigestPings({ deadline: later() });

    expect(report).toEqual({ sent: 1, failed: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0].channel).toBe("U_MAYA");
    expect(sent[0].text).toContain("2 new updates");
    expect(sent[0].text).toContain("One shares on its own at <!date^");
    expect(sent[0].text).toContain("<https://flingi.example/digest|Open your digest>");
    expect(sent[0].text).not.toContain(s1.headline);
  });

  it("doesn't ping again for the same suggestions, and does for new ones", async () => {
    const sent = stubSlack();
    const maya = await slackPerson("U_MAYA");
    const source = await makeSource({ provider: "SLACK" });
    await makeSuggestion({ sourceId: source.id, ownerId: maya.id, status: "NEEDS_APPROVAL" });

    await sendDigestPings({ deadline: later() });
    await sendDigestPings({ deadline: later() });
    expect(sent).toHaveLength(1);

    await makeSuggestion({ sourceId: source.id, ownerId: maya.id, status: "NEEDS_APPROVAL" });
    await sendDigestPings({ deadline: later() });
    expect(sent).toHaveLength(2);
    expect(sent[1].text).toContain("A new update");
    expect(sent[1].text).toContain("It waits for your OK.");
  });

  it("skips people who switched pings off, never signed in, have no Slack account, or are demo people", async () => {
    const sent = stubSlack();
    const source = await makeSource({ provider: "SLACK" });
    const off = await slackPerson("U_OFF", { digestPings: false });
    const inactive = await slackPerson("U_NEW", { activatedAt: null });
    const demo = await slackPerson("U_DEMO", { isDemo: true });
    const noSlack = await makeUser();
    for (const u of [off, inactive, demo, noSlack]) await makeSuggestion({ sourceId: source.id, ownerId: u.id, status: "NEEDS_APPROVAL" });

    expect(await sendDigestPings({ deadline: later() })).toEqual({ sent: 0, failed: 0 });
    expect(sent).toHaveLength(0);
  });

  it("only counts suggestions still waiting, and only the last day on a first ping", async () => {
    const sent = stubSlack();
    const maya = await slackPerson("U_MAYA");
    const source = await makeSource({ provider: "SLACK" });
    await makeSuggestion({ sourceId: source.id, ownerId: maya.id, status: "PRIVATE" });
    const old = await makeSuggestion({ sourceId: source.id, ownerId: maya.id, status: "NEEDS_APPROVAL" });
    await db.suggestion.update({ where: { id: old.id }, data: { createdAt: new Date(Date.now() - 2 * 24 * 3600_000) } });

    await sendDigestPings({ deadline: later() });
    expect(sent).toHaveLength(0);
  });

  it("stops at missing_scope without moving anyone's watermark", async () => {
    const sent = stubSlack(() => ({ ok: false, error: "missing_scope" }));
    const source = await makeSource({ provider: "SLACK" });
    const a = await slackPerson("U_A");
    const b = await slackPerson("U_B");
    for (const u of [a, b]) await makeSuggestion({ sourceId: source.id, ownerId: u.id, status: "NEEDS_APPROVAL" });

    const report = await sendDigestPings({ deadline: later() });
    expect(report.error).toMatch(/chat:write/);
    expect(sent).toHaveLength(1);
    const users = await db.user.findMany({ where: { id: { in: [a.id, b.id] } }, select: { digestPingedAt: true } });
    expect(users.every((u) => u.digestPingedAt === null)).toBe(true);
  });

  it("carries on past one person's error and pings them next time", async () => {
    const sent = stubSlack((b) => (b.channel === "U_GONE" ? { ok: false, error: "channel_not_found" } : { ok: true }));
    const source = await makeSource({ provider: "SLACK" });
    const gone = await slackPerson("U_GONE");
    const fine = await slackPerson("U_FINE");
    for (const u of [gone, fine]) await makeSuggestion({ sourceId: source.id, ownerId: u.id, status: "NEEDS_APPROVAL" });

    expect(await sendDigestPings({ deadline: later() })).toEqual({ sent: 1, failed: 1 });
    expect(sent.map((s) => s.channel).sort()).toEqual(["U_FINE", "U_GONE"]);
    expect((await db.user.findUniqueOrThrow({ where: { id: gone.id } })).digestPingedAt).toBeNull();
  });

  it("never sends from a local app address", async () => {
    const sent = stubSlack();
    vi.stubEnv("APP_URL", "http://localhost:3000");
    const maya = await slackPerson("U_MAYA");
    const source = await makeSource({ provider: "SLACK" });
    await makeSuggestion({ sourceId: source.id, ownerId: maya.id, status: "NEEDS_APPROVAL" });

    const report = await sendDigestPings({ deadline: later() });
    expect(report.skipped).toMatch(/local/);
    expect(sent).toHaveLength(0);
    expect(digestLink()).toBeNull();
  });
});

describe("ping wording", () => {
  const link = "https://x.test/digest";
  it("reads naturally for each mix", () => {
    expect(pingText({ count: 1, scheduled: 1, firstShareAt: null, link })).toBe(
      "A new update from your work is waiting in your Flingi digest. It shares on its own unless you step in. <https://x.test/digest|Open your digest>",
    );
    expect(pingText({ count: 3, scheduled: 3, firstShareAt: null, link })).toContain("They share on their own unless you step in.");
    expect(pingText({ count: 3, scheduled: 2, firstShareAt: null, link })).toContain("2 share on their own unless you step in.");
    expect(pingText({ count: 2, scheduled: 0, firstShareAt: null, link })).toContain("They wait for your OK.");
  });
});
