import { z } from "zod";
import { db, rootDb } from "@/lib/db";
import { randomToken, sha256 } from "@/lib/crypto";
import { ambientStatus, type AmbientStatus } from "@/lib/ambient-status";
import { setting } from "@/lib/setting";

/**
 * Diligent4 Ambient is Diligent4's own desktop agent, so pairing is off unless a deployment
 * switches it on with FLINGI_AMBIENT="true". Off, Settings doesn't offer it and pings are refused.
 */
export function ambientEnabled(): boolean {
  return setting("AMBIENT") === "true";
}

/**
 * Diligent4 Ambient status. The desktop agent captures on the person's computer, and a local job
 * (`bb ambient sweep`, every 15 minutes) sends its bundles straight to their Black Box. Flingi is
 * never in that path and never calls the vault: the sweep pings Flingi with metadata about what it
 * sent (POST /api/ambient/ping), and Settings shows it.
 *
 * Pairing gives the person a token, shown once; only its sha256 is stored.
 */

export const MAX_PING_BYTES = 8 * 1024;
/** One ping per computer per minute is plenty for a 15-minute sweep; more are answered and dropped. */
export const PING_INTERVAL_MS = 60_000;
/** A person can't make Flingi keep more than this many computers. */
export const MAX_DEVICES = 20;

const hashToken = (token: string) => sha256(`ambient:${token}`);

/** A new pairing token for this person. Returns the token itself; it can't be shown again. */
export async function createAmbientToken(userId: string) {
  const token = randomToken(32);
  const row = await db.ambientToken.create({ data: { userId, tokenHash: hashToken(token) } });
  return { token, id: row.id };
}

/** Unpairs every computer: tokens stop working and the devices are forgotten. */
export async function revokeAmbient(userId: string) {
  const [tokens, devices] = await Promise.all([db.ambientToken.deleteMany({ where: { userId } }), db.ambientDevice.deleteMany({ where: { userId } })]);
  return { tokens: tokens.count, devices: devices.count };
}

/** Whose token this is, across workspaces (the ping carries no session). */
export async function ownerOfAmbientToken(token: string) {
  if (!token || token.length > 200) return null;
  const row = await rootDb.ambientToken.findUnique({
    where: { tokenHash: hashToken(token) },
    select: { id: true, user: { select: { id: true, workspaceId: true } } },
  });
  return row ? { tokenId: row.id, userId: row.user.id, workspaceId: row.user.workspaceId } : null;
}

/** Timestamps with a Z or an offset ("+00:00"), with or without fractions of a second. */
const Instant = z.iso.datetime({ offset: true });
const clip = (max: number) => (s: string | null | undefined) => (s == null ? null : s.slice(0, max));
const count = z.number().int().nonnegative();

export const AmbientPing = z.object({
  device_id: z.string().trim().min(1).max(64),
  device_name: z.string().nullish().transform(clip(100)),
  agent_version: z.string().nullish().transform(clip(64)),
  sweep_at: Instant,
  last_bundle_at: Instant.nullish(),
  bundles_sent: count.max(1_000_000),
  bytes_sent: count.max(Number.MAX_SAFE_INTEGER),
  outbox: count.max(10_000_000),
  errors: count.max(1_000_000),
  last_error: z.string().nullish().transform(clip(300)),
  vault_host: z.string().nullish().transform(clip(255)),
});
export type AmbientPingInput = z.infer<typeof AmbientPing>;

export type PingOutcome = "stored" | "rate_limited" | "too_many_devices";

/**
 * Records one ping for (person, computer). A computer's second ping within a minute is dropped,
 * counts included. lastBundleAt only moves forwards, and never past now.
 */
export async function recordAmbientPing(userId: string, tokenId: string, p: AmbientPingInput, now = new Date()): Promise<PingOutcome> {
  const incoming = p.last_bundle_at ? new Date(Math.min(Date.parse(p.last_bundle_at), now.getTime())) : null;
  const cutoff = new Date(now.getTime() - PING_INTERVAL_MS);
  const name = p.device_name?.trim() || null;
  // Timestamps go in as UTC text: the columns are timestamp without time zone, holding UTC like Prisma's own writes.
  const at = (d: Date | null) => (d ? d.toISOString() : null);
  const updated = await db.$queryRaw<{ id: string }[]>`
    UPDATE "AmbientDevice" SET
      "name" = COALESCE(${name}, "name"),
      "agentVersion" = COALESCE(${p.agent_version}, "agentVersion"),
      "vaultHost" = COALESCE(${p.vault_host}, "vaultHost"),
      "lastPingAt" = ${at(now)}::timestamp(3),
      "lastBundleAt" = GREATEST("lastBundleAt", ${at(incoming)}::timestamp(3)),
      "bundlesTotal" = "bundlesTotal" + ${p.bundles_sent},
      "bytesTotal" = "bytesTotal" + ${BigInt(p.bytes_sent)},
      "outbox" = ${p.outbox},
      "errors" = ${p.errors},
      "lastError" = ${p.last_error}
    WHERE "userId" = ${userId} AND "deviceId" = ${p.device_id} AND "lastPingAt" < ${at(cutoff)}::timestamp(3)
    RETURNING id`;
  if (updated.length === 0) {
    const exists = await db.ambientDevice.findUnique({ where: { userId_deviceId: { userId, deviceId: p.device_id } }, select: { id: true } });
    if (exists) return "rate_limited";
    if ((await db.ambientDevice.count({ where: { userId } })) >= MAX_DEVICES) return "too_many_devices";
    try {
      await db.ambientDevice.create({
        data: {
          userId,
          deviceId: p.device_id,
          name,
          agentVersion: p.agent_version,
          vaultHost: p.vault_host,
          firstSeenAt: now,
          lastPingAt: now,
          lastBundleAt: incoming,
          bundlesTotal: p.bundles_sent,
          bytesTotal: BigInt(p.bytes_sent),
          outbox: p.outbox,
          errors: p.errors,
          lastError: p.last_error,
        },
      });
    } catch (err) {
      // The same computer's other ping got there first.
      if ((err as { code?: string }).code === "P2002") return "rate_limited";
      throw err;
    }
  }
  await db.ambientToken.update({ where: { id: tokenId }, data: { lastUsedAt: now } }).catch(() => undefined);
  return "stored";
}

export interface AmbientDeviceView {
  id: string;
  name: string;
  agentVersion: string | null;
  status: AmbientStatus;
}

/** What Settings shows for this person's Ambient connection, or null when nothing is paired. */
export async function ambientConnection(userId: string, now = new Date()) {
  const [tokens, devices] = await Promise.all([
    db.ambientToken.count({ where: { userId } }),
    db.ambientDevice.findMany({ where: { userId }, orderBy: { lastPingAt: "desc" } }),
  ]);
  if (tokens === 0 && devices.length === 0) return null;
  const timeZone = setting("TIMEZONE") || "Asia/Jerusalem";
  const views: AmbientDeviceView[] = devices.map((d) => ({
    id: d.id,
    name: d.name || "Your computer",
    agentVersion: d.agentVersion,
    status: ambientStatus(d, now, timeZone),
  }));
  return { devices: views, attention: views.some((v) => v.status.tone === "attention") };
}
