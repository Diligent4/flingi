import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { completeWelcome, welcomeData } from "@/server/welcome";
import { reconcileOwnerSuggestions } from "@/server/publishing";
import { makeSource, makeSuggestion, makeUser, resetDb } from "./helpers";

beforeEach(resetDb);

/** Someone who has just signed in for the first time, with a story about their Slack work already waiting. */
async function newcomer() {
  const user = await makeUser({ name: "Noa Levi", welcomedAt: null });
  const source = await makeSource({ provider: "SLACK" });
  const s = await makeSuggestion({ sourceId: source.id, ownerId: user.id });
  await reconcileOwnerSuggestions(user.id);
  return { user, s };
}

describe("first-login welcome", () => {
  it("holds stories about a newcomer until they finish, and says so", async () => {
    const { user, s } = await newcomer();
    expect(await db.suggestion.findUniqueOrThrow({ where: { id: s.id } })).toMatchObject({ status: "NEEDS_APPROVAL" });
    const data = await welcomeData(user);
    expect(data).toMatchObject({ firstName: "Noa", replay: false, digest: { pending: 1, heldForWelcome: 1 } });
    expect(data.companySources).toEqual([{ provider: "SLACK", count: 1 }]);
  });

  it("finishing with automatic sharing on starts a fresh review window", async () => {
    const { user, s } = await newcomer();
    const before = Date.now();
    expect(await completeWelcome(user.id, { autoPublish: true, privateDetail: "light" })).toEqual({ scheduled: 1, waiting: 0 });
    const row = await db.suggestion.findUniqueOrThrow({ where: { id: s.id } });
    expect(row.status).toBe("SCHEDULED");
    expect(row.publishAt!.getTime()).toBeGreaterThanOrEqual(before + 3 * 3600_000 - 1000);
    expect(await db.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({ privateDetail: "light", autoPublish: true });
  });

  it("finishing with automatic sharing off keeps everything waiting", async () => {
    const { user, s } = await newcomer();
    expect(await completeWelcome(user.id, { autoPublish: false, privateDetail: "balanced" })).toEqual({ scheduled: 0, waiting: 1 });
    expect((await db.suggestion.findUniqueOrThrow({ where: { id: s.id } })).status).toBe("NEEDS_APPROVAL");
  });

  it("a replay keeps the first completion date and reports itself as a replay", async () => {
    const { user } = await newcomer();
    await completeWelcome(user.id, { autoPublish: true, privateDetail: "balanced" });
    const first = (await db.user.findUniqueOrThrow({ where: { id: user.id } })).welcomedAt;
    await completeWelcome(user.id, { autoPublish: false, privateDetail: "full" });
    const again = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(again.welcomedAt).toEqual(first);
    expect((await welcomeData(again)).replay).toBe(true);
    expect(await db.auditEvent.count({ where: { action: "welcome.replayed" } })).toBe(1);
  });
});
