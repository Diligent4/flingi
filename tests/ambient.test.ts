import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, rootDb } from "@/lib/db";
import { setWorkspaceResolver } from "@/lib/tenant";
import { ambientStatus } from "@/lib/ambient-status";
import { ambientConnection, createAmbientToken } from "@/server/ambient";
import { makeUser, makeWorkspace, resetDb } from "./helpers";
import { TEST_WORKSPACE } from "./setup";

const session = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/server/session", () => ({
  requireUserForAction: async () => {
    if (!session.user) throw new Error("Sign in required");
    return session.user;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const { POST } = await import("@/app/api/ambient/ping/route");
const { pairAmbientAction, unpairAmbientAction } = await import("@/app/(app)/settings/actions");

beforeEach(async () => {
  await resetDb();
  session.user = null;
  vi.stubEnv("FLINGI_AMBIENT", "true");
});
afterEach(() => {
  setWorkspaceResolver(async () => TEST_WORKSPACE);
  vi.unstubAllEnvs();
});

describe("when the server hasn't switched Ambient on", () => {
  it("refuses pairing and pings", async () => {
    vi.stubEnv("FLINGI_AMBIENT", "");
    session.user = await makeUser();
    expect(await pairAmbientAction()).toMatchObject({ ok: false });
    const { token } = await createAmbientToken((session.user as { id: string }).id);
    const res = await POST(new Request("http://x/api/ambient/ping", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: "{}" }));
    expect(res.status).toBe(404);
  });
});

function ping(over: Record<string, unknown> = {}) {
  return {
    device_id: "mac-1",
    device_name: "Dana's MacBook",
    agent_version: "0.4.2",
    sweep_at: "2026-11-23T09:00:00Z",
    last_bundle_at: "2026-11-20T08:56:00+00:00",
    bundles_sent: 3,
    bytes_sent: 120_000,
    outbox: 0,
    errors: 0,
    last_error: null,
    vault_host: "vault.example.com",
    ...over,
  };
}

function send(token: string | null, body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request("http://localhost/api/ambient/ping", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

/** Lets the next ping from this device through the once-a-minute limit. */
async function waitAMinute(userId: string, deviceId = "mac-1") {
  await db.ambientDevice.update({ where: { userId_deviceId: { userId, deviceId } }, data: { lastPingAt: new Date(Date.now() - 2 * 60_000) } });
}

describe("POST /api/ambient/ping", () => {
  it("refuses a missing or unknown token", async () => {
    expect((await send(null, ping())).status).toBe(401);
    expect((await send("not-a-token", ping())).status).toBe(401);
    expect(await db.ambientDevice.count()).toBe(0);
  });

  it("stores the computer's status and answers ok", async () => {
    const user = await makeUser();
    const { token } = await createAmbientToken(user.id);
    const res = await send(token, ping());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const d = await db.ambientDevice.findUniqueOrThrow({ where: { userId_deviceId: { userId: user.id, deviceId: "mac-1" } } });
    expect(d).toMatchObject({ name: "Dana's MacBook", agentVersion: "0.4.2", vaultHost: "vault.example.com", bundlesTotal: 3, outbox: 0, errors: 0 });
    expect(d.bytesTotal).toBe(120_000n);
    expect(d.lastBundleAt?.toISOString()).toBe("2026-11-20T08:56:00.000Z");
    expect(Date.now() - d.lastPingAt.getTime()).toBeLessThan(10_000);
    expect((await db.ambientToken.findFirstOrThrow({ where: { userId: user.id } })).lastUsedAt).not.toBeNull();
  });

  it("works without a signed-in session: the token decides the workspace", async () => {
    const other = await makeWorkspace("othercorp");
    const user = await rootDb.user.create({ data: { email: "o@othercorp.test", name: "O", workspaceId: other.id } });
    const { token } = await createAmbientToken(user.id);
    setWorkspaceResolver(async () => null);
    const res = await send(token, ping());
    expect(res.status).toBe(200);
    expect(await rootDb.ambientDevice.count({ where: { userId: user.id } })).toBe(1);
  });

  it("validates the body", async () => {
    const user = await makeUser();
    const { token } = await createAmbientToken(user.id);
    expect((await send(token, "{not json")).status).toBe(400);
    expect((await send(token, ping({ device_id: "" }))).status).toBe(400);
    expect((await send(token, ping({ device_id: "x".repeat(65) }))).status).toBe(400);
    expect((await send(token, ping({ sweep_at: "yesterday" }))).status).toBe(400);
    expect((await send(token, ping({ bundles_sent: -1 }))).status).toBe(400);
    expect((await send(token, ping({ bytes_sent: 1.5 }))).status).toBe(400);
    const missing: Record<string, unknown> = ping();
    delete missing.outbox;
    expect((await send(token, missing)).status).toBe(400);
    expect(await db.ambientDevice.count()).toBe(0);
    // Long names and errors are cut to size, not refused.
    expect((await send(token, ping({ device_name: "n".repeat(150), last_error: "e".repeat(500), errors: 1 }))).status).toBe(200);
    const d = await db.ambientDevice.findFirstOrThrow();
    expect(d.name).toHaveLength(100);
    expect(d.lastError).toHaveLength(300);
  });

  it("answers 413 for bodies over 8 KB, declared or not", async () => {
    const user = await makeUser();
    const { token } = await createAmbientToken(user.id);
    const big = JSON.stringify(ping({ padding: "x".repeat(9000) }));
    expect((await send(token, big)).status).toBe(413);
    const declared = await POST(
      new Request("http://localhost/api/ambient/ping", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Length": "9000" }, body: "{}" }),
    );
    expect(declared.status).toBe(413);
    expect(await db.ambientDevice.count()).toBe(0);
  });

  it("drops a second ping from the same computer within a minute", async () => {
    const user = await makeUser();
    const { token } = await createAmbientToken(user.id);
    await send(token, ping());
    const again = await send(token, ping({ bundles_sent: 50, errors: 2 }));
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ ok: true });
    const d = await db.ambientDevice.findFirstOrThrow();
    expect(d.bundlesTotal).toBe(3);
    expect(d.errors).toBe(0);
    // Another computer of the same person isn't held back.
    expect((await send(token, ping({ device_id: "mac-2" }))).status).toBe(200);
    expect(await db.ambientDevice.count({ where: { userId: user.id } })).toBe(2);
  });

  it("adds up bundles, keeps the newest capture, and takes errors from the latest ping", async () => {
    const user = await makeUser();
    const { token } = await createAmbientToken(user.id);
    await send(token, ping());
    await waitAMinute(user.id);
    await send(token, ping({ bundles_sent: 2, bytes_sent: 1000, last_bundle_at: "2026-11-20T07:00:00Z", errors: 1, last_error: "vault answered 503", outbox: 4 }));
    let d = await db.ambientDevice.findFirstOrThrow();
    expect(d).toMatchObject({ bundlesTotal: 5, errors: 1, lastError: "vault answered 503", outbox: 4 });
    expect(d.bytesTotal).toBe(121_000n);
    expect(d.lastBundleAt?.toISOString()).toBe("2026-11-20T08:56:00.000Z");

    await waitAMinute(user.id);
    await send(token, ping({ bundles_sent: 0, bytes_sent: 0, last_bundle_at: null, device_name: null, errors: 0, last_error: null }));
    d = await db.ambientDevice.findFirstOrThrow();
    expect(d).toMatchObject({ bundlesTotal: 5, errors: 0, lastError: null, name: "Dana's MacBook" });
    expect(d.lastBundleAt?.toISOString()).toBe("2026-11-20T08:56:00.000Z");

    // A capture time in the future is taken as now.
    await waitAMinute(user.id);
    await send(token, ping({ last_bundle_at: "2099-01-01T00:00:00Z" }));
    d = await db.ambientDevice.findFirstOrThrow();
    expect(d.lastBundleAt!.getTime()).toBeLessThanOrEqual(Date.now());
    expect(d.lastBundleAt!.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });
});

async function pair() {
  const res = await pairAmbientAction();
  if (!res.ok) throw new Error(res.error);
  return res.data!;
}

describe("pairing in Settings", () => {
  it("shows the token once and keeps only its hash; disconnecting revokes it", async () => {
    const user = await makeUser();
    session.user = user;
    const { token, appUrl } = await pair();
    expect(Buffer.from(token, "base64url").length).toBeGreaterThanOrEqual(32);
    expect(appUrl).toBeTruthy();
    const row = await db.ambientToken.findFirstOrThrow({ where: { userId: user.id } });
    expect(row.tokenHash).not.toContain(token);
    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(await db.auditEvent.count({ where: { actorId: user.id, action: "connection.ambient.paired" } })).toBe(1);

    expect((await send(token, ping())).status).toBe(200);
    expect(await ambientConnection(user.id)).toMatchObject({ devices: [{ name: "Dana's MacBook" }] });

    expect((await unpairAmbientAction()).ok).toBe(true);
    expect(await db.auditEvent.count({ where: { actorId: user.id, action: "connection.ambient.unpaired" } })).toBe(1);
    expect(await db.ambientDevice.count({ where: { userId: user.id } })).toBe(0);
    expect(await ambientConnection(user.id)).toBeNull();
    expect((await send(token, ping())).status).toBe(401);
  });

  it("a second computer gets its own token, and the first keeps working", async () => {
    const user = await makeUser();
    session.user = user;
    const first = (await pair()).token;
    const second = (await pair()).token;
    expect(first).not.toBe(second);
    expect((await send(first, ping())).status).toBe(200);
    expect((await send(second, ping({ device_id: "mac-2" }))).status).toBe(200);
  });

  it("demo people can't pair", async () => {
    session.user = await makeUser({ isDemo: true });
    const res = await pairAmbientAction();
    expect(res.ok).toBe(false);
  });

  it("paired but not heard from yet is a connection with no devices", async () => {
    const user = await makeUser();
    await createAmbientToken(user.id);
    expect(await ambientConnection(user.id)).toEqual({ devices: [], attention: false });
  });
});

describe("the status line", () => {
  const now = new Date("2026-11-23T12:00:00Z");
  const base = { name: "Dana's MacBook", lastPingAt: new Date("2026-11-23T11:50:00Z"), lastBundleAt: new Date("2026-11-23T11:56:00Z"), errors: 0, lastError: null };

  it("says it's sending, with the last capture", () => {
    expect(ambientStatus(base, now)).toEqual({ tone: "good", line: "Sending to your Black Box · last capture 4 min ago", problem: null });
    expect(ambientStatus({ ...base, lastBundleAt: new Date("2026-11-23T09:00:00Z") }, now).line).toBe("Sending to your Black Box · last capture 3 hours ago");
  });

  it("says when nothing has been captured yet", () => {
    expect(ambientStatus({ ...base, lastBundleAt: null }, now)).toEqual({ tone: "good", line: "No captures yet", problem: null });
  });

  it("asks for attention when the computer hasn't pinged for over an hour", () => {
    const s = ambientStatus({ ...base, lastPingAt: new Date("2026-11-23T10:30:00Z") }, now, "UTC");
    expect(s).toEqual({ tone: "attention", line: "Not heard from Dana's MacBook since 10:30", problem: null });
    const older = ambientStatus({ ...base, lastPingAt: new Date("2026-11-21T08:05:00Z") }, now, "UTC");
    expect(older.line).toBe("Not heard from Dana's MacBook since 21 Nov, 08:05");
    expect(ambientStatus({ ...base, name: null, lastPingAt: new Date("2026-11-23T10:00:00Z") }, now, "Asia/Jerusalem").line).toBe("Not heard from this computer since 12:00");
    // Exactly an hour is still fine.
    expect(ambientStatus({ ...base, lastPingAt: new Date("2026-11-23T11:00:00Z") }, now).tone).toBe("good");
  });

  it("asks for attention when the last sweep had errors, with the error in brief", () => {
    const s = ambientStatus({ ...base, errors: 2, lastError: "The vault answered\n503 Service Unavailable" }, now);
    expect(s.tone).toBe("attention");
    expect(s.line).toBe("Sending to your Black Box · last capture 4 min ago");
    expect(s.problem).toBe("2 errors on the last sweep: The vault answered 503 Service Unavailable");
    expect(ambientStatus({ ...base, errors: 1, lastError: null }, now).problem).toBe("1 error on the last sweep");
  });
});
