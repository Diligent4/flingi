import { beforeEach, describe, expect, it } from "vitest";
import { describeEmpty, parseComposeRequest, startOfDay } from "@/lib/compose-request";
import { retrieveForUser } from "@/server/manual";
import { makeEvent, makeSource, makeUser, resetDb } from "./helpers";

const TZ = "Asia/Jerusalem";
// 24 Nov 2026, 19:30 in Jerusalem (UTC+2).
const NOW = new Date("2026-11-24T17:30:00Z");

describe("reading a composer request", () => {
  it("turns a named source and a day into filters, not search words", () => {
    const req = parseComposeRequest("go over my read.ai calls from today", NOW, TZ);
    expect(req.providers).toEqual(["READAI"]);
    expect(req.since?.toISOString()).toBe("2026-11-23T22:00:00.000Z");
    expect(req.until).toBeNull();
    expect(req.keywords).toBe("");
    expect(describeEmpty(req)).toBe("Read.ai records from today");
  });

  it("keeps the subject as keywords", () => {
    const req = parseComposeRequest("Slack threads about the Allot workshop yesterday", NOW, TZ);
    expect(req.providers).toEqual(["SLACK"]);
    expect(req.since?.toISOString()).toBe("2026-11-22T22:00:00.000Z");
    expect(req.until?.toISOString()).toBe("2026-11-23T22:00:00.000Z");
    expect(req.keywords).toBe("threads Allot workshop");
  });

  it("reads meetings and calls as Read.ai or Calendar when no source is named", () => {
    expect(parseComposeRequest("summarize this week's meetings", NOW, TZ).providers).toEqual(["READAI", "GCAL"]);
    expect(parseComposeRequest("the new execution recovery improvement", NOW, TZ)).toMatchObject({ providers: [], since: null, keywords: "new execution recovery improvement" });
  });

  it("doesn't read Aircall as a call", () => {
    expect(parseComposeRequest("Aircall integration", NOW, TZ)).toMatchObject({ providers: [], keywords: "Aircall integration" });
  });

  it("parses the same request twice the same way", () => {
    parseComposeRequest("my github PRs", NOW, TZ);
    expect(parseComposeRequest("my github PRs", NOW, TZ).providers).toEqual(["GITHUB"]);
  });

  it("finds the team's midnight across a daylight saving change", () => {
    expect(startOfDay(new Date("2026-07-01T12:00:00Z"), TZ).toISOString()).toBe("2026-06-30T21:00:00.000Z");
    expect(startOfDay(new Date("2026-11-24T23:30:00Z"), TZ).toISOString()).toBe("2026-11-24T22:00:00.000Z");
  });
});

describe("retrieval for a composer request", () => {
  beforeEach(resetDb);

  it("returns only today's records from the named source, even when other records match the words", async () => {
    const me = await makeUser();
    const github = await makeSource({ provider: "GITHUB" });
    const readai = await makeSource({ provider: "READAI", ownerId: me.id });
    await makeEvent(github.id, { title: "Aircall calls integration", body: "Teaches scripts to make calls", occurredAt: new Date() });
    const today = await makeEvent(readai.id, { title: "Weekly sync", body: "Talked about hiring", occurredAt: new Date() });
    await makeEvent(readai.id, { title: "Old call", body: "Last month", occurredAt: new Date(Date.now() - 40 * 86_400_000) });

    const found = await retrieveForUser(me.id, parseComposeRequest("go over my read.ai calls from today", new Date(), "UTC"));
    expect(found.map((e) => e.id)).toEqual([today.id]);
  });

  it("comes back empty, rather than with something else, when the named source has nothing", async () => {
    const me = await makeUser();
    const github = await makeSource({ provider: "GITHUB" });
    await makeEvent(github.id, { title: "Aircall calls integration", body: "calls", occurredAt: new Date() });
    expect(await retrieveForUser(me.id, "my read.ai calls from today")).toEqual([]);
  });

  it("ranks by the remaining words within the filters", async () => {
    const me = await makeUser();
    const slack = await makeSource({ provider: "SLACK" });
    const other = await makeEvent(slack.id, { title: "Lunch plans", body: "pizza", occurredAt: new Date() });
    const hit = await makeEvent(slack.id, { title: "Allot workshop moved", body: "to December", occurredAt: new Date(Date.now() - 3600_000) });
    const found = await retrieveForUser(me.id, "slack messages about the allot workshop this week");
    expect(found.map((e) => e.id).sort()).toEqual([hit.id, other.id].sort());
    // Prisma returns rows in its own order; the ranking decides which make the cut, so check with a limit of one.
    expect((await retrieveForUser(me.id, "slack messages about the allot workshop this week", 1)).map((e) => e.id)).toEqual([hit.id]);
  });

  it("still needs the words to match when nothing is named", async () => {
    const me = await makeUser();
    const slack = await makeSource({ provider: "SLACK" });
    await makeEvent(slack.id, { title: "Lunch plans", body: "pizza" });
    expect(await retrieveForUser(me.id, "execution recovery")).toEqual([]);
  });
});
