import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import { decryptBytes, encryptSecret } from "@/lib/crypto";
import { ingestEvents } from "@/server/pipeline/ingest";
import { blackBoxAllowed, deliverToBlackBox, recipients, validateEndpoint } from "@/server/blackbox";
import type { NormalizedEvent } from "@/server/pipeline/types";
import type { Provider } from "@/generated/prisma/client";
import { makeSource, makeUser, makeWorkspace, resetDb } from "./helpers";
import { runInWorkspace } from "@/lib/tenant";
import { blackBoxRoster } from "@/server/blackbox-roster";
import { activeArchives, blackBoxAccessList } from "@/server/blackbox";

beforeEach(async () => {
  await resetDb();
  process.env.TOKEN_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
});
afterEach(() => vi.unstubAllGlobals());

const longBody = "x".repeat(50_000);

function event(over: Partial<NormalizedEvent> = {}): NormalizedEvent {
  return {
    provider: "SLACK",
    externalId: `slack:C1:${Math.random()}`,
    kind: "slack.thread",
    occurredAt: new Date("2026-11-22T08:00:00Z"),
    title: "#general: hello",
    body: "Ana: hello",
    url: null,
    actors: [],
    entityRefs: [],
    raw: { messages: [{ text: longBody }] },
    ...over,
  };
}

async function enableArchive(userId: string, over: { includeTeam?: boolean; excludedProviders?: Provider[] } = {}, allow = true) {
  if (allow) await db.user.update({ where: { id: userId }, data: { blackBoxGrantedAt: new Date() } });
  return db.blackBoxArchive.create({
    data: { userId, enabled: true, endpoint: "https://vault.example.com", tokenEnc: encryptSecret("t".repeat(32)), ...over },
  });
}

describe("who gets a record", () => {
  const archives = [
    { userId: "ana", includeTeam: true, excludedProviders: [] as Provider[] },
    { userId: "ben", includeTeam: false, excludedProviders: [] as Provider[] },
    { userId: "cy", includeTeam: true, excludedProviders: ["SLACK"] as Provider[] },
  ];

  it("a source with its Black Box switch off goes to no vault", () => {
    expect(recipients({ provider: "GMAIL", accessDomain: "user:ben", blackBox: false }, { ownerId: "ben", actorIds: ["ben"] }, archives)).toEqual([]);
    expect(recipients({ provider: "GITHUB", accessDomain: "company", blackBox: false }, { ownerId: "ben", actorIds: ["ana", "ben"] }, archives)).toEqual([]);
  });

  it("personal sources only ever go to their owner", () => {
    expect(recipients({ provider: "GMAIL", accessDomain: "user:ben" }, { ownerId: "ben", actorIds: ["ana", "ben"] }, archives)).toEqual(["ben"]);
  });

  it("company records go to the owner and, if they chose it, to participants", () => {
    expect(recipients({ provider: "GITHUB", accessDomain: "company" }, { ownerId: "ben", actorIds: ["ana", "ben", "cy"] }, archives).sort()).toEqual(["ana", "ben", "cy"]);
    expect(recipients({ provider: "GITHUB", accessDomain: "company" }, { ownerId: null, actorIds: ["ben"] }, archives)).toEqual([]);
  });

  it("excluded channels are skipped; any other channel is included", () => {
    expect(recipients({ provider: "SLACK", accessDomain: "company" }, { ownerId: null, actorIds: ["cy", "ana"] }, archives)).toEqual(["ana"]);
    expect(recipients({ provider: "SOME_FUTURE_CHANNEL" as Provider, accessDomain: "company" }, { ownerId: null, actorIds: ["cy"] }, archives)).toEqual(["cy"]);
  });
});

describe("queueing at ingest", () => {
  it("queues an untruncated raw copy for the owner of a personal source", async () => {
    const owner = await makeUser();
    const other = await makeUser();
    await enableArchive(owner.id);
    await enableArchive(other.id);
    const source = await makeSource({ provider: "GMAIL", ownerId: owner.id });

    await ingestEvents(source, [event({ provider: "GMAIL", externalId: "gmail:t1", body: "short normalized body" })]);

    const rows = await db.vaultDelivery.findMany();
    expect(rows.map((r) => r.userId)).toEqual([owner.id]);
    expect(Buffer.from(rows[0].payload!).toString("utf8")).not.toContain("xxxxxxxx"); // encrypted at rest
    const payload = decryptBytes(rows[0].payload!);
    expect(createHash("sha256").update(payload).digest("hex")).toBe(rows[0].payloadSha256);
    const body = JSON.parse(payload.toString("utf8"));
    expect(body.raw.messages[0].text).toHaveLength(50_000);
    const env = rows[0].envelope as Record<string, unknown>;
    expect(env).toMatchObject({ v: 0, producer: "flingi.gmail", source_ref: "flingi:gmail:gmail:t1", sensitivity: "confidential", payload_sha256: rows[0].payloadSha256 });
    expect(env.scope).toContain(`owner:flingi-user:${owner.id}`);
  });

  it("queues nothing when nobody opted in, and nothing twice for the same content", async () => {
    const owner = await makeUser();
    const source = await makeSource({ provider: "GMAIL", ownerId: owner.id });
    const ev = event({ provider: "GMAIL", externalId: "gmail:t2" });
    await ingestEvents(source, [ev]);
    expect(await db.vaultDelivery.count()).toBe(0);

    await enableArchive(owner.id);
    const changed = { ...ev, body: "edited" };
    await ingestEvents(source, [changed]);
    await ingestEvents(source, [changed]); // unchanged re-delivery
    expect(await db.vaultDelivery.count()).toBe(1);
  });

  it("archives a connector that sets no raw field, with the normalized record", async () => {
    const owner = await makeUser();
    await enableArchive(owner.id);
    const source = await makeSource({ provider: "HUBSPOT", ownerId: owner.id });
    await ingestEvents(source, [event({ provider: "HUBSPOT", externalId: "hubspot:x", raw: undefined })]);
    const row = await db.vaultDelivery.findFirstOrThrow();
    expect(JSON.parse(decryptBytes(row.payload!).toString()).raw).toBeNull();
  });
});

describe("changes the feed doesn't notice", () => {
  it("queues a new version when only the raw grew (the feed's text is unchanged)", async () => {
    const owner = await makeUser();
    await enableArchive(owner.id);
    const source = await makeSource({ provider: "SLACK", ownerId: owner.id });
    const ev = event({ externalId: "slack:C1:grow" });
    await ingestEvents(source, [ev]);
    await ingestEvents(source, [{ ...ev, raw: { messages: [{ text: longBody }, { text: "a late reply past the truncation" }] } }]);
    expect(await db.vaultDelivery.count()).toBe(2);
  });

  it("queues a record for someone linked to it after it was first read", async () => {
    const ana = await makeUser();
    await enableArchive(ana.id);
    const source = await makeSource({ provider: "GITHUB" });
    const ev = event({ provider: "GITHUB", externalId: "github:acme/x#pr/1", actors: [{ provider: "GITHUB", externalId: "ana-gh" }] });
    await ingestEvents(source, [ev]);
    expect(await db.vaultDelivery.count()).toBe(0);
    await db.providerIdentity.create({ data: { provider: "GITHUB", externalId: "ana-gh", userId: ana.id } });
    await ingestEvents(source, [ev]);
    expect((await db.vaultDelivery.findMany()).map((r) => r.userId)).toEqual([ana.id]);
  });
});

describe("delivery", () => {
  async function queued() {
    const owner = await makeUser();
    const archive = await enableArchive(owner.id);
    const source = await makeSource({ provider: "SLACK", ownerId: owner.id });
    await ingestEvents(source, [event({ externalId: "slack:C1:1" }), event({ externalId: "slack:C1:2" })]);
    return { owner, archive };
  }

  it("marks accepted envelopes sent and drops the payload; refused ones are rejected", async () => {
    const { archive } = await queued();
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      expect(init.headers).toMatchObject({ Authorization: `Bearer ${"t".repeat(32)}` });
      return new Response(JSON.stringify({ results: [{ evidence_id: "ev1", status: "new" }, { error: "bad" }].slice(0, body.items.length) }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const report = await deliverToBlackBox();
    expect(fetchMock).toHaveBeenCalledWith("https://vault.example.com/v1/envelopes", expect.anything());
    expect(report).toMatchObject({ sent: 1, rejected: 1 });
    const sent = await db.vaultDelivery.findFirstOrThrow({ where: { status: "SENT" } });
    expect(sent.payload).toBeNull();
    expect(sent.evidenceId).toBe("ev1");
    expect(await db.vaultDelivery.count({ where: { status: "REJECTED" } })).toBe(1);
    expect((await db.blackBoxArchive.findUniqueOrThrow({ where: { id: archive.id } })).deliveredCount).toBe(1);
  });

  it("splits large queues by size so a request never exceeds the vault's limit", async () => {
    const owner = await makeUser();
    await enableArchive(owner.id);
    const source = await makeSource({ provider: "SLACK", ownerId: owner.id });
    const big = "y".repeat(7 * 1024 * 1024);
    await ingestEvents(source, [1, 2, 3].map((n) => event({ externalId: `slack:C1:big${n}`, raw: { text: big } })));
    const sizes: number[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        sizes.push(String(init.body).length);
        return new Response(JSON.stringify({ results: body.items.map((_: unknown, i: number) => ({ evidence_id: `e${sizes.length}-${i}`, status: "new" })) }));
      }),
    );
    const report = await deliverToBlackBox();
    expect(report.sent).toBe(3);
    expect(sizes.length).toBeGreaterThan(1);
    expect(Math.max(...sizes)).toBeLessThan(32 * 1024 * 1024);
  });

  it("keeps the queue when the vault is down and records the problem", async () => {
    const { archive } = await queued();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("down", { status: 503 })));
    await deliverToBlackBox();
    expect(await db.vaultDelivery.count({ where: { status: "PENDING", attempts: 1 } })).toBe(2);
    expect((await db.blackBoxArchive.findUniqueOrThrow({ where: { id: archive.id } })).lastError).toContain("503");
  });
});

describe("who may keep a Black Box", () => {
  it("administrators always may; anyone else needs a grant", () => {
    expect(blackBoxAllowed({ role: "ADMIN", blackBoxGrantedAt: null })).toBe(true);
    expect(blackBoxAllowed({ role: "MEMBER", blackBoxGrantedAt: new Date() })).toBe(true);
    expect(blackBoxAllowed({ role: "MEMBER", blackBoxGrantedAt: null })).toBe(false);
  });

  it("a switched-on archive whose owner isn't on the list gets nothing queued or delivered", async () => {
    const owner = await makeUser();
    await enableArchive(owner.id, {}, false);
    const source = await makeSource({ provider: "GMAIL", ownerId: owner.id });
    await ingestEvents(source, [event({ provider: "GMAIL", externalId: "gmail:off-list" })]);
    expect(await db.vaultDelivery.count()).toBe(0);
  });

  it("taking access away stops delivery of what was already queued", async () => {
    const owner = await makeUser();
    await enableArchive(owner.id);
    const source = await makeSource({ provider: "GMAIL", ownerId: owner.id });
    await ingestEvents(source, [event({ provider: "GMAIL", externalId: "gmail:queued" })]);
    expect(await db.vaultDelivery.count({ where: { status: "PENDING" } })).toBe(1);
    await db.user.update({ where: { id: owner.id }, data: { blackBoxGrantedAt: null } });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect((await deliverToBlackBox()).sent).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("workspaces", () => {
  it("archives, the roster and the access list never reach another company's people", async () => {
    const mine = await makeUser({ name: "Mine" });
    await enableArchive(mine.id);
    const other = await makeWorkspace("othercorp");
    await runInWorkspace(other.id, async () => {
      const theirs = await makeUser({ name: "Theirs", email: "theirs@othercorp.test", role: "ADMIN" });
      await enableArchive(theirs.id);
    });
    expect((await activeArchives()).map((a) => a.userId)).toEqual([mine.id]);
    expect((await blackBoxRoster()).map((r) => r.name)).toEqual(["Mine"]);
    expect((await blackBoxAccessList()).map((r) => r.name)).toEqual(["Mine"]);
    await runInWorkspace(other.id, async () => {
      expect((await blackBoxRoster()).map((r) => r.name)).toEqual(["Theirs"]);
    });
  });

  it("delivery in one workspace leaves another company's queue alone", async () => {
    const other = await makeWorkspace("othercorp2");
    await runInWorkspace(other.id, async () => {
      const theirs = await makeUser({ name: "Theirs", email: "theirs@othercorp2.test" });
      await enableArchive(theirs.id);
      const source = await makeSource({ provider: "GMAIL", ownerId: theirs.id });
      await ingestEvents(source, [event({ provider: "GMAIL", externalId: "gmail:other-ws" })]);
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect((await deliverToBlackBox()).sent).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await db.vaultDelivery.count({ where: { status: "PENDING" } })).toBe(1);
  });
});

describe("vault address", () => {
  it("accepts https and normalizes", () => {
    expect(validateEndpoint(" https://vault.example.com/ ")).toBe("https://vault.example.com");
  });
  it.each(["ftp://x.com", "https://user:pw@x.com", "https://10.0.0.4", "https://169.254.169.254", "https://metadata.google.internal", "not a url"])("rejects %s", (u) => {
    expect(() => validateEndpoint(u)).toThrow();
  });
  it("allows http://localhost outside production", () => {
    expect(validateEndpoint("http://localhost:8787")).toBe("http://localhost:8787");
  });
});

describe("Black Box only sources", () => {
  it("still fill the owner's vault, but never become stories, and hold back what was already drafted", async () => {
    const { runPipeline } = await import("@/server/pipeline/process");
    const { reconcileSourceSuggestions } = await import("@/server/publishing");
    const { makeSuggestion } = await import("./helpers");
    const owner = await makeUser();
    await enableArchive(owner.id);
    const source = await makeSource({ provider: "GCAL", ownerId: owner.id });
    const drafted = await makeSuggestion({ sourceId: source.id, ownerId: owner.id, publishAt: new Date(Date.now() + 3600_000) });
    await db.source.update({ where: { id: source.id }, data: { archiveOnly: true } });
    await reconcileSourceSuggestions(source.id);
    expect((await db.suggestion.findUniqueOrThrow({ where: { id: drafted.id } })).status).toBe("REJECTED");

    const archiveOnly = await db.source.findUniqueOrThrow({ where: { id: source.id } });
    await ingestEvents(archiveOnly, [event({ provider: "GCAL", externalId: "gcal:u:1", occurredAt: new Date(Date.now() - 2 * 3600_000) })]);
    expect(await db.vaultDelivery.count()).toBe(1);
    const row = await db.sourceEvent.findFirstOrThrow({ where: { externalId: "gcal:u:1" } });
    expect(row.status).toBe("IGNORED");

    const asked: string[] = [];
    const model = {
      name: "spy",
      assessRelevance: async (evs: Array<{ id: string; externalId: string }>) => {
        asked.push(...evs.map((e) => e.externalId));
        return { assessments: evs.map((e) => ({ eventId: e.id, score: 0.9, reason: "" })) };
      },
      clusterEvents: async () => ({ stories: [] }),
      writeStory: async () => {
        throw new Error("should not write");
      },
      verifyStory: async () => ({ unsupported: [], grounding: 1 }),
    };
    await runPipeline({ model: model as never, settleMinutes: 0 });
    expect(asked).toEqual([]);
    expect(await db.suggestion.count({ where: { status: { in: ["SCHEDULED", "NEEDS_APPROVAL", "PUBLISHED"] } } })).toBe(0);
  });
});
