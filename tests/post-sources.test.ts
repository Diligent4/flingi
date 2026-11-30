import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { sha256 } from "@/lib/crypto";
import { shareNow } from "@/server/publishing";
import { getPost } from "@/server/feed";
import { makeEvent, makeSource, makeUser, resetDb } from "./helpers";

beforeEach(resetDb);

async function publishFrom(ownerId: string, eventIds: string[]) {
  const s = await db.suggestion.create({
    data: {
      clusterKey: sha256(eventIds.join()),
      ownerId,
      origin: "employee",
      status: "NEEDS_APPROVAL",
      headline: "Kestrel pilot agreed",
      summary: "Something meaningful changed for the team.",
      body: "",
      sourceLabel: "Test",
      relevance: 0.9,
      grounding: 0.95,
      sensitivity: "LOW",
      basePolicy: "MANUAL",
      policy: "MANUAL",
      evidence: { create: eventIds.map((sourceEventId) => ({ sourceEventId })) },
    },
  });
  return shareNow(ownerId, s.id, s.revision);
}

describe("post sources", () => {
  it("folds identical hidden sources into one line, and shows people their own records", async () => {
    const [maya, tom] = [await makeUser({ name: "Maya" }), await makeUser({ name: "Tom" })];
    const cal = await makeSource({ provider: "GCAL", ownerId: maya.id });
    const slack = await makeSource({ provider: "SLACK", visibility: "COMPANY" });
    const meetings = [];
    for (const [i, title] of ["Kestrel kickoff", "Kestrel pricing", "Kestrel legal"].entries()) {
      meetings.push(await makeEvent(cal.id, { kind: "gcal.meeting", title, url: `https://calendar.google.com/e/${i}`, occurredAt: new Date(Date.now() - (5 - i) * 3600_000) }));
    }
    const thread = await makeEvent(slack.id, { kind: "slack.thread", title: "#sales: Kestrel says yes", url: "https://slack.example/t", occurredAt: new Date(Date.now() - 3600_000) });
    const post = await publishFrom(maya.id, [...meetings.map((m) => m.id), thread.id]);

    // Tom sees one generic calendar line for Maya's three meetings, and the company thread in full.
    const forTom = (await getPost(tom.id, post.id))!.evidence;
    expect(forTom.map((e) => [e.label, e.url, e.count, e.mine])).toEqual([
      ["Meeting (Google Calendar)", null, 3, false],
      ["#sales: Kestrel says yes", "https://slack.example/t", 1, false],
    ]);

    // Maya sees her own meetings by name, with links.
    const forMaya = (await getPost(maya.id, post.id))!.evidence;
    expect(forMaya.map((e) => [e.label, e.url, e.count, e.mine])).toEqual([
      ["Kestrel kickoff", "https://calendar.google.com/e/0", 1, true],
      ["Kestrel pricing", "https://calendar.google.com/e/1", 1, true],
      ["Kestrel legal", "https://calendar.google.com/e/2", 1, true],
      ["#sales: Kestrel says yes", "https://slack.example/t", 1, false],
    ]);
  });

  it("only the owner sees a personal record, even when the post is someone else's", async () => {
    const [maya, tom] = [await makeUser(), await makeUser()];
    const tomsMail = await makeSource({ provider: "GMAIL", ownerId: tom.id });
    const mail = await makeEvent(tomsMail.id, { kind: "gmail.thread", title: "Re: Kestrel contract", url: "https://mail.google.com/x" });
    const post = await publishFrom(maya.id, [mail.id]);
    expect((await getPost(maya.id, post.id))!.evidence).toMatchObject([{ label: "Email thread (Gmail)", url: null, mine: false }]);
    expect((await getPost(tom.id, post.id))!.evidence).toMatchObject([{ label: "Re: Kestrel contract", url: "https://mail.google.com/x", mine: true }]);
  });

  it("falls back to the generic line once retention deletes the record", async () => {
    const maya = await makeUser();
    const cal = await makeSource({ provider: "GCAL", ownerId: maya.id });
    const ev = await makeEvent(cal.id, { kind: "gcal.meeting", title: "Kestrel kickoff" });
    const post = await publishFrom(maya.id, [ev.id]);
    await db.sourceEvent.delete({ where: { id: ev.id } });
    expect((await getPost(maya.id, post.id))!.evidence).toMatchObject([{ label: "Meeting (Google Calendar)", url: null, mine: false }]);
  });
});
