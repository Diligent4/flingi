import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { encryptSecret } from "@/lib/crypto";
import { blackBoxRoster } from "@/server/blackbox-roster";
import type { Provider } from "@/generated/prisma/client";
import { makeUser, resetDb } from "./helpers";

beforeEach(async () => {
  await resetDb();
  process.env.TOKEN_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
});
afterEach(() => vi.unstubAllEnvs());

async function enableArchive(userId: string, over: { includeTeam?: boolean; excludedProviders?: Provider[] } = {}) {
  await db.user.update({ where: { id: userId }, data: { blackBoxGrantedAt: new Date() } });
  return db.blackBoxArchive.create({
    data: { userId, enabled: true, endpoint: "https://vault.example.com", tokenEnc: encryptSecret("t".repeat(32)), ...over },
  });
}

describe("blackBoxRoster", () => {
  it("lists only people whose Black Box is on, with each connected channel marked sending or held", async () => {
    const ana = await makeUser({ name: "Ana" });
    const ben = await makeUser({ name: "Ben" });
    const cy = await makeUser({ name: "Cy" });
    await enableArchive(ana.id, { excludedProviders: ["GMAIL"], includeTeam: false });
    await db.blackBoxArchive.create({ data: { userId: ben.id, enabled: false } });
    await db.connection.createMany({
      data: [
        { provider: "SLACK", userId: ana.id, label: "s" },
        { provider: "GMAIL", userId: ana.id, label: "g" },
        { provider: "HUBSPOT", userId: ana.id, label: "h", status: "REVOKED" },
        { provider: "GITHUB", userId: null, label: "org" },
        { provider: "SLACK", userId: cy.id, label: "s" },
      ],
    });

    const roster = await blackBoxRoster();
    expect(roster).toHaveLength(1);
    expect(roster[0]).toEqual({
      id: ana.id,
      name: "Ana",
      avatarUrl: null,
      avatarHue: ana.avatarHue,
      includeTeam: false,
      sources: [
        { provider: "GMAIL", state: "held" },
        { provider: "SLACK", state: "sending" },
      ],
    });
    // Nothing about the vault itself reaches other people.
    expect(JSON.stringify(roster)).not.toMatch(/vault\.example|endpoint|token/i);
  });

  it("leaves out people whose access was taken away, even if theirs is still switched on; administrators always count", async () => {
    const ana = await makeUser({ name: "Ana" });
    const ben = await makeUser({ name: "Ben" });
    const boss = await makeUser({ name: "Boss", role: "ADMIN" });
    await enableArchive(ana.id);
    await enableArchive(ben.id);
    await enableArchive(boss.id);
    await db.user.update({ where: { id: ben.id }, data: { blackBoxGrantedAt: null } });
    await db.user.update({ where: { id: boss.id }, data: { blackBoxGrantedAt: null } });
    expect((await blackBoxRoster()).map((r) => r.name).sort()).toEqual(["Ana", "Boss"]);
  });
});
