import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { encryptSecret } from "@/lib/crypto";
import { runInWorkspace } from "@/lib/tenant";
import { ingestEvents } from "@/server/pipeline/ingest";
import { activeArchives, blackBoxStatus, defaultVault, deliverToBlackBox, resolveVault } from "@/server/blackbox";
import { blackBoxRoster } from "@/server/blackbox-roster";
import type { NormalizedEvent } from "@/server/pipeline/types";
import { makeSource, makeUser, makeWorkspace, resetDb } from "./helpers";

// The settings actions act for whoever is signed in; here that's whoever the test says.
const session = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/server/session", () => ({
  requireUserForAction: async () => {
    if (!session.user) throw new Error("Sign in required");
    return session.user;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const { saveBlackBoxAction, testBlackBoxAction } = await import("@/app/(app)/settings/actions");

const COMPANY = "https://company-vault.example.com";
const COMPANY_TOKEN = "c".repeat(40);
const OWN = "https://my-vault.example.com";
const OWN_TOKEN = "o".repeat(40);

beforeEach(async () => {
  await resetDb();
  process.env.TOKEN_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
  session.user = null;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function withCompanyVault(endpoint = COMPANY, token = COMPANY_TOKEN) {
  vi.stubEnv("BLACKBOX_DEFAULT_ENDPOINT", endpoint);
  vi.stubEnv("BLACKBOX_DEFAULT_TOKEN", token);
}

function event(over: Partial<NormalizedEvent> = {}): NormalizedEvent {
  return {
    provider: "GMAIL",
    externalId: `gmail:${Math.random()}`,
    kind: "gmail.thread",
    occurredAt: new Date("2026-11-22T08:00:00Z"),
    title: "Hello",
    body: "hello",
    url: null,
    actors: [],
    entityRefs: [],
    ...over,
  };
}

/** Answers every POST with one accepted result per item, and records where it went and with which token. */
function vaultStub() {
  const calls: Array<{ url: string; auth: string }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, auth: (init.headers as Record<string, string>).Authorization });
      const body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ results: body.items.map((_: unknown, i: number) => ({ evidence_id: `ev-${calls.length}-${i}`, status: "new" })) }));
    }),
  );
  return calls;
}

async function allowedUser() {
  return makeUser({ blackBoxGrantedAt: new Date() });
}

const base = { includeTeam: true, excludedProviders: [] as never[] };

describe("which vault an archive uses", () => {
  const dflt = { endpoint: COMPANY, token: COMPANY_TOKEN };

  it("an archive with its own address and token uses them, company vault or not", () => {
    const own = { endpoint: OWN, tokenEnc: encryptSecret(OWN_TOKEN) };
    expect(resolveVault(own, dflt)).toEqual({ endpoint: OWN, token: OWN_TOKEN, isDefault: false });
    expect(resolveVault(own, null)).toEqual({ endpoint: OWN, token: OWN_TOKEN, isDefault: false });
  });

  it("an archive with neither uses the company vault, when there is one", () => {
    expect(resolveVault({ endpoint: null, tokenEnc: null }, dflt)).toEqual({ endpoint: COMPANY, token: COMPANY_TOKEN, isDefault: true });
    expect(resolveVault({ endpoint: null, tokenEnc: null }, null)).toBeNull();
  });

  it("half an archive (an address without a token, or a token without an address) never borrows from the company vault", () => {
    expect(resolveVault({ endpoint: OWN, tokenEnc: null }, dflt)).toBeNull();
    expect(resolveVault({ endpoint: null, tokenEnc: encryptSecret(OWN_TOKEN) }, dflt)).toBeNull();
  });

  it("the company vault needs both settings, a valid address, and the environment's workspace", async () => {
    expect(await defaultVault()).toBeNull();
    vi.stubEnv("BLACKBOX_DEFAULT_ENDPOINT", COMPANY);
    expect(await defaultVault()).toBeNull();
    vi.stubEnv("BLACKBOX_DEFAULT_TOKEN", COMPANY_TOKEN);
    expect(await defaultVault()).toEqual({ endpoint: COMPANY, token: COMPANY_TOKEN });

    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    withCompanyVault("https://10.0.0.4");
    expect(await defaultVault()).toBeNull();
    error.mockRestore();

    withCompanyVault(`${COMPANY}/`);
    expect((await defaultVault())?.endpoint).toBe(COMPANY);
    const other = await makeWorkspace("othercorp");
    await runInWorkspace(other.id, async () => {
      expect(await defaultVault()).toBeNull();
    });
  });
});

describe("delivery with the company vault", () => {
  it("an archive with no vault of its own counts as active only while there is a company vault", async () => {
    const ana = await allowedUser();
    await db.blackBoxArchive.create({ data: { userId: ana.id, enabled: true } });
    expect(await activeArchives()).toEqual([]);
    expect(await blackBoxRoster()).toEqual([]);
    withCompanyVault();
    expect((await activeArchives()).map((a) => a.userId)).toEqual([ana.id]);
    expect((await blackBoxRoster()).map((r) => r.id)).toEqual([ana.id]);
  });

  it("sends each person's records to their own vault, or the company vault, with the matching token", async () => {
    withCompanyVault();
    const ana = await allowedUser();
    const ben = await allowedUser();
    await db.blackBoxArchive.create({ data: { userId: ana.id, enabled: true } });
    await db.blackBoxArchive.create({ data: { userId: ben.id, enabled: true, endpoint: OWN, tokenEnc: encryptSecret(OWN_TOKEN) } });
    await ingestEvents(await makeSource({ provider: "GMAIL", ownerId: ana.id }), [event()]);
    await ingestEvents(await makeSource({ provider: "GMAIL", ownerId: ben.id }), [event()]);
    expect(await db.vaultDelivery.count()).toBe(2);

    const calls = vaultStub();
    expect((await deliverToBlackBox()).sent).toBe(2);
    expect(calls).toHaveLength(2);
    expect(calls).toContainEqual({ url: `${COMPANY}/v1/envelopes`, auth: `Bearer ${COMPANY_TOKEN}` });
    expect(calls).toContainEqual({ url: `${OWN}/v1/envelopes`, auth: `Bearer ${OWN_TOKEN}` });
    // The company token is never stored.
    expect((await db.blackBoxArchive.findUniqueOrThrow({ where: { userId: ana.id } })).tokenEnc).toBeNull();
  });

  it("another company's people never get the company vault", async () => {
    withCompanyVault();
    const other = await makeWorkspace("othercorp");
    await runInWorkspace(other.id, async () => {
      const theirs = await makeUser({ email: "theirs@othercorp.test", role: "ADMIN" });
      await db.blackBoxArchive.create({ data: { userId: theirs.id, enabled: true } });
      await ingestEvents(await makeSource({ provider: "GMAIL", ownerId: theirs.id }), [event()]);
      expect(await activeArchives()).toEqual([]);
      expect(await db.vaultDelivery.count()).toBe(0);
      const calls = vaultStub();
      expect((await deliverToBlackBox()).sent).toBe(0);
      expect(calls).toHaveLength(0);
    });
  });

  it("an archive switched on for the company vault shows no vault once the company vault is gone", async () => {
    const ana = await allowedUser();
    await db.blackBoxArchive.create({ data: { userId: ana.id, enabled: true } });
    withCompanyVault();
    expect(await blackBoxStatus(ana.id)).toMatchObject({ vault: { host: "company-vault.example.com", isDefault: true }, companyVault: "company-vault.example.com" });
    vi.unstubAllEnvs();
    expect(await blackBoxStatus(ana.id)).toMatchObject({ vault: null, companyVault: null });
  });
});

describe("saving the Black Box", () => {
  it("switches on with nothing entered when there is a company vault", async () => {
    withCompanyVault();
    const ana = await allowedUser();
    session.user = ana;
    const res = await saveBlackBoxAction({ enabled: true, endpoint: "", token: "", ...base });
    expect(res).toEqual({ ok: true, data: { withdrawn: 0 } });
    expect(await db.blackBoxArchive.findUniqueOrThrow({ where: { userId: ana.id } })).toMatchObject({ enabled: true, endpoint: null, tokenEnc: null });
    expect((await activeArchives()).map((a) => a.userId)).toEqual([ana.id]);
    const audit = await db.auditEvent.findFirstOrThrow({ where: { action: "blackbox.updated" } });
    expect(audit.data).toMatchObject({ enabled: true, vault: "company" });
  });

  it("still needs an address and token without a company vault, or when asked for their own", async () => {
    const ana = await allowedUser();
    session.user = ana;
    const needs = { ok: false, error: "Add your vault's address and ingest token to turn the Black Box on" };
    expect(await saveBlackBoxAction({ enabled: true, endpoint: "", token: "", ...base })).toEqual(needs);
    expect(await saveBlackBoxAction({ enabled: true, vault: "company", endpoint: "", token: "", ...base })).toMatchObject({ ok: false });
    withCompanyVault();
    expect(await saveBlackBoxAction({ enabled: true, vault: "own", endpoint: "", token: "", ...base })).toEqual(needs);
    expect(await saveBlackBoxAction({ enabled: true, vault: "own", endpoint: OWN, token: "", ...base })).toEqual(needs);
    expect(await db.blackBoxArchive.count()).toBe(0);
  });

  it("uses their own vault instead, and goes back to the company vault", async () => {
    withCompanyVault();
    const ana = await allowedUser();
    session.user = ana;
    await saveBlackBoxAction({ enabled: true, vault: "company", endpoint: "", token: "", ...base });

    expect(await saveBlackBoxAction({ enabled: true, vault: "own", endpoint: OWN, token: OWN_TOKEN, ...base })).toMatchObject({ ok: true });
    let archive = await db.blackBoxArchive.findUniqueOrThrow({ where: { userId: ana.id } });
    expect(resolveVault(archive, await defaultVault())).toEqual({ endpoint: OWN, token: OWN_TOKEN, isDefault: false });

    // Saving again with the address and an empty token keeps their token.
    await saveBlackBoxAction({ enabled: true, vault: "own", endpoint: OWN, token: "", ...base });
    archive = await db.blackBoxArchive.findUniqueOrThrow({ where: { userId: ana.id } });
    expect(resolveVault(archive, await defaultVault())?.isDefault).toBe(false);

    // Back to the company vault: the address entered with it is ignored, and their own is cleared.
    expect(await saveBlackBoxAction({ enabled: true, vault: "company", endpoint: OWN, token: "ignored", ...base })).toMatchObject({ ok: true });
    archive = await db.blackBoxArchive.findUniqueOrThrow({ where: { userId: ana.id } });
    expect(archive).toMatchObject({ enabled: true, endpoint: null, tokenEnc: null });
    expect(resolveVault(archive, await defaultVault())).toMatchObject({ endpoint: COMPANY, isDefault: true });
  });

  it("switching off without an address keeps their own vault", async () => {
    withCompanyVault();
    const ana = await allowedUser();
    session.user = ana;
    await saveBlackBoxAction({ enabled: true, vault: "own", endpoint: OWN, token: OWN_TOKEN, ...base });
    expect(await saveBlackBoxAction({ enabled: false, endpoint: "", token: "", ...base })).toMatchObject({ ok: true });
    const archive = await db.blackBoxArchive.findUniqueOrThrow({ where: { userId: ana.id } });
    expect(archive.enabled).toBe(false);
    expect(archive.endpoint).toBe(OWN);
    expect(archive.tokenEnc).not.toBeNull();
  });

  it("people not on the list can't pick the company vault", async () => {
    withCompanyVault();
    session.user = await makeUser();
    expect(await saveBlackBoxAction({ enabled: false, vault: "company", endpoint: "", token: "", ...base })).toMatchObject({ ok: false, error: expect.stringContaining("administrator") });
    expect(await saveBlackBoxAction({ enabled: false, endpoint: "", token: "", ...base })).toMatchObject({ ok: true });
  });
});

describe("testing the vault", () => {
  it("with no address, tests the company vault", async () => {
    withCompanyVault();
    session.user = await allowedUser();
    const calls = vaultStub();
    expect(await testBlackBoxAction("", "")).toMatchObject({ ok: true, data: { evidenceId: "ev-1-0" } });
    expect(calls).toEqual([{ url: `${COMPANY}/v1/envelopes`, auth: `Bearer ${COMPANY_TOKEN}` }]);
  });

  it("never sends the company token anywhere else", async () => {
    withCompanyVault();
    const ana = await allowedUser();
    session.user = ana;
    await saveBlackBoxAction({ enabled: true, endpoint: "", token: "", ...base });
    const calls = vaultStub();
    expect(await testBlackBoxAction("https://elsewhere.example.com", "")).toEqual({ ok: false, error: "Enter the ingest token first" });
    expect(await testBlackBoxAction("", OWN_TOKEN)).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
  });

  it("with no address and no company vault, asks for one", async () => {
    session.user = await allowedUser();
    const calls = vaultStub();
    expect(await testBlackBoxAction("", "")).toEqual({ ok: false, error: "Enter your vault's address first" });
    expect(calls).toEqual([]);
  });
});
