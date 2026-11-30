import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { db } from "@/lib/db";
import { decryptBytes, decryptSecret, encryptBytes } from "@/lib/crypto";
import { requireWorkspaceId } from "@/lib/tenant";
import { usesEnvCredentials } from "./workspaces";
import type { BlackBoxArchive, Source, SourceEvent } from "@/generated/prisma/client";
import type { NormalizedEvent } from "./pipeline/types";

/**
 * Black Box: each person's own sealed evidence vault, separate from the feed.
 *
 * When someone opts in (Settings -> Black Box), every record Flingi reads from
 * their sources is also sent, raw and untruncated, to their vault as a v0
 * envelope (see blackbox/docs/ingest_contract_v0.md). This file knows nothing
 * about individual channels: any connector, including ones added later, is
 * archived through the same path. Flingi only ever writes to a vault; it never
 * reads one back, and nothing in the feed depends on it.
 */

const CONTENT_TYPE = "application/vnd.flingi.event+json";
const BATCH = 50;
/** Keep each request well under the vault's 32 MiB body limit (base64 adds a third). */
const MAX_BATCH_BYTES = 16 * 1024 * 1024;
const MAX_ITEM_BYTES = 22 * 1024 * 1024;
const MAX_ATTEMPTS = 50;
const TIMEOUT_MS = 20_000;

type ArchiveRow = Pick<BlackBoxArchive, "userId" | "includeTeam" | "excludedProviders">;
type EventRow = Pick<SourceEvent, "id" | "ownerId" | "actorIds" | "accessDomain" | "occurredAt">;

/**
 * Phase 0: who may keep a Black Box. Administrators always may; anyone else
 * needs an administrator to grant it (User.blackBoxGrantedAt). Revoking stops
 * queueing and delivery for that person at once; their settings are kept.
 */
export function blackBoxAllowed(user: { role: string; blackBoxGrantedAt: Date | null }): boolean {
  return user.role === "ADMIN" || user.blackBoxGrantedAt !== null;
}

/** Prisma filter for the same rule, so the database does the work. */
export const ALLOWED_OWNER = { OR: [{ role: "ADMIN" as const }, { blackBoxGrantedAt: { not: null } }] };

/**
 * Archive and outbox rows aren't workspace models themselves; they belong to a
 * person, and a person to a workspace. Queries over many archives go through
 * this so they only ever see the current workspace's people.
 */
export async function allowedOwnerHere() {
  return { ...ALLOWED_OWNER, workspaceId: await requireWorkspaceId("Black Box archives") };
}

/**
 * The company vault: one hosted vault (BLACKBOX_DEFAULT_ENDPOINT, BLACKBOX_DEFAULT_TOKEN) that everyone
 * allowed a Black Box uses unless they set their own. Only the environment-configured workspace gets it,
 * like the other environment credentials. Read on every call; an invalid address counts as unset.
 */
export type DefaultVault = { endpoint: string; token: string };

let reportedBadDefault: string | null = null;

function defaultVaultFromEnv(): DefaultVault | null {
  const rawEndpoint = process.env.BLACKBOX_DEFAULT_ENDPOINT?.trim();
  const token = process.env.BLACKBOX_DEFAULT_TOKEN?.trim();
  if (!rawEndpoint || !token) return null;
  try {
    return { endpoint: validateEndpoint(rawEndpoint), token };
  } catch (err) {
    if (reportedBadDefault !== rawEndpoint) {
      reportedBadDefault = rawEndpoint;
      console.error("[blackbox] BLACKBOX_DEFAULT_ENDPOINT is not usable; the company vault is off", err instanceof Error ? err.message : err);
    }
    return null;
  }
}

/** The company vault for the current workspace, or null when there is none. */
export async function defaultVault(): Promise<DefaultVault | null> {
  const vault = defaultVaultFromEnv();
  if (!vault) return null;
  return (await usesEnvCredentials()) ? vault : null;
}

type VaultFields = Pick<BlackBoxArchive, "endpoint" | "tokenEnc">;

/**
 * Which vault an archive uses: its own address and token ("own"), or, when it has neither and there is a
 * company vault, the company vault ("company"). Anything in between (an address without a token or the
 * other way round) uses none, so the company token is only ever paired with the company address.
 */
export function vaultKind(archive: VaultFields, hasDefault: boolean): "own" | "company" | null {
  if (archive.endpoint !== null && archive.tokenEnc !== null) return "own";
  if (archive.endpoint === null && archive.tokenEnc === null && hasDefault) return "company";
  return null;
}

export type ResolvedVault = { endpoint: string; token: string; isDefault: boolean };

/** Where an archive's envelopes go, with the token to send (see vaultKind). Throws if its own token can't be decrypted. */
export function resolveVault(archive: VaultFields, dflt: DefaultVault | null): ResolvedVault | null {
  const kind = vaultKind(archive, dflt !== null);
  if (kind === "own") return { endpoint: archive.endpoint!, token: decryptSecret(archive.tokenEnc!), isDefault: false };
  if (kind === "company") return { endpoint: dflt!.endpoint, token: dflt!.token, isDefault: true };
  return null;
}

/** Prisma filter for archives that are switched on, have somewhere to send to, and whose owner is allowed. */
export async function activeArchiveWhere() {
  const own = { endpoint: { not: null }, tokenEnc: { not: null } };
  const configured = (await defaultVault()) ? { OR: [own, { endpoint: null, tokenEnc: null }] } : own;
  return { enabled: true, ...configured, user: await allowedOwnerHere() };
}

/** Archives that can receive envelopes right now: switched on, with a vault, and their owner is allowed. */
export async function activeArchives() {
  return db.blackBoxArchive.findMany({
    where: await activeArchiveWhere(),
    select: { userId: true, includeTeam: true, excludedProviders: true },
  });
}

/**
 * Which people's vaults a record belongs in. A record from a personal source
 * (accessDomain "user:<id>") only ever goes to that person. Other records go to
 * their owner, and, if those people chose it, to everyone who took part.
 */
export function recipients(source: Pick<Source, "provider" | "accessDomain"> & { blackBox?: boolean }, row: Pick<EventRow, "ownerId" | "actorIds">, archives: ArchiveRow[]): string[] {
  // Switched off on this source: no vault gets it.
  if (source.blackBox === false) return [];
  const domainOwner = source.accessDomain.startsWith("user:") ? source.accessDomain.slice(5) : null;
  return archives
    .filter((a) => !a.excludedProviders.includes(source.provider))
    .filter((a) => {
      if (domainOwner) return a.userId === domainOwner;
      if (row.ownerId === a.userId) return true;
      return a.includeTeam && row.actorIds.includes(a.userId);
    })
    .map((a) => a.userId);
}

const SENSITIVITY: Record<string, "normal" | "confidential" | "restricted"> = {
  PUBLIC: "normal",
  COMPANY: "normal",
  PRIVATE: "confidential",
  RESTRICTED: "restricted",
};

/** The v0 envelope and payload for one record, as it will be stored in one person's vault. */
export function buildEnvelope(
  source: Pick<Source, "id" | "provider" | "externalId" | "name" | "visibility" | "accessDomain">,
  event: NormalizedEvent,
  row: EventRow,
  userId: string,
) {
  const payload = Buffer.from(
    JSON.stringify({
      schema: "flingi.event/v1",
      provider: event.provider,
      externalId: event.externalId,
      kind: event.kind,
      occurredAt: event.occurredAt.toISOString(),
      title: event.title,
      url: event.url,
      body: event.body,
      actors: event.actors,
      owner: event.owner ?? null,
      entityRefs: event.entityRefs,
      payload: event.payload ?? null,
      source: { id: source.id, provider: source.provider, externalId: source.externalId, name: source.name, visibility: source.visibility, accessDomain: source.accessDomain },
      raw: event.raw ?? null,
    }),
    "utf8",
  );
  const payloadSha256 = createHash("sha256").update(payload).digest("hex");
  const envelope = {
    v: 0,
    producer: `flingi.${event.provider.toLowerCase()}`,
    source: `flingi:${source.provider.toLowerCase()}:${source.externalId}`,
    source_ref: `flingi:${event.provider.toLowerCase()}:${event.externalId}`,
    observed_at: event.occurredAt.toISOString(),
    scope: [`owner:flingi-user:${userId}`, `flingi-domain:${source.accessDomain}`],
    content_type: CONTENT_TYPE,
    payload_sha256: payloadSha256,
    sensitivity: SENSITIVITY[source.visibility] ?? "confidential",
    participants: row.actorIds.map((id) => `flingi-user:${id}`),
    ...(row.ownerId ? { actor: `flingi-user:${row.ownerId}` } : {}),
    producer_version: `flingi@${process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) ?? "dev"}`,
    meta: { sourceEventId: row.id, kind: event.kind, hasRaw: event.raw !== undefined },
  };
  return { envelope, payload, payloadSha256 };
}

/**
 * Called by ingestion for every record it sees, changed or not. The feed's own
 * change detection only looks at the normalized text, so the outbox decides
 * instead: one row per (person, record, payload hash). A thread that grew past
 * the feed's truncation, or a person linked to a record later, still gets queued.
 * Delivery happens in deliverToBlackBox(). Never throws: the feed must keep
 * working whatever happens to an archive.
 */
export async function queueForBlackBox(source: Source, items: Array<{ event: NormalizedEvent; row: EventRow }>) {
  if (items.length === 0) return 0;
  try {
    const archives = await activeArchives();
    if (archives.length === 0) return 0;
    const data = [];
    for (const { event, row } of items) {
      for (const userId of recipients(source, row, archives)) {
        const { envelope, payload, payloadSha256 } = buildEnvelope(source, event, row, userId);
        // Encrypted at rest while it waits; cleared as soon as the vault accepts it.
        data.push({ userId, sourceEventId: row.id, sourceRef: envelope.source_ref, payloadSha256, envelope, payload: encryptBytes(payload) });
      }
    }
    if (data.length === 0) return 0;
    const res = await db.vaultDelivery.createMany({ data, skipDuplicates: true });
    return res.count;
  } catch (err) {
    console.error("[blackbox] could not queue envelopes", err);
    return 0;
  }
}

/** Endpoints must be https (http only for localhost outside production) and never a private or link-local address. */
export function validateEndpoint(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error("Enter a full URL, e.g. https://vault.example.com");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const local = host === "localhost" || host === "127.0.0.1" || host === "::1";
  if (url.protocol === "http:" && !(local && process.env.NODE_ENV !== "production")) throw new Error("The vault endpoint must use https");
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("The vault endpoint must use https");
  if (url.username || url.password) throw new Error("Don't put credentials in the URL; use the token field");
  if (local && process.env.NODE_ENV === "production") throw new Error("A localhost vault can't be reached from the hosted app");
  if (!local && isIP(host) && isPrivateIp(host)) throw new Error("Private and link-local addresses aren't allowed");
  if (host === "metadata.google.internal" || host.endsWith(".internal")) throw new Error("Internal hostnames aren't allowed");
  url.hash = "";
  url.search = "";
  return url.toString().replace(/\/+$/, "");
}

function isPrivateIp(ip: string): boolean {
  if (ip.includes(":")) return /^(::1$|fc|fd|fe80|::ffff:(10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01]))\.)/i.test(ip);
  const [a, b] = ip.split(".").map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

type VaultResult = { evidence_id: string; status: string } | { error: string };

async function postEnvelopes(endpoint: string, token: string, items: Array<{ envelope: unknown; payload: Uint8Array }>): Promise<VaultResult[]> {
  const res = await fetch(`${validateEndpoint(endpoint)}/v1/envelopes`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ items: items.map((i) => ({ envelope: i.envelope, payload_b64: Buffer.from(i.payload).toString("base64") })) }),
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.status === 401) throw new Error("The vault rejected the token");
  if (!res.ok) throw new Error(`The vault answered ${res.status}`);
  const body = (await res.json()) as { results?: VaultResult[] };
  if (!Array.isArray(body.results) || body.results.length !== items.length) throw new Error("The vault sent an unexpected answer");
  return body.results;
}

/**
 * Sends queued envelopes, oldest first. A vault that is down or rejects the
 * token keeps its queue and is retried on the next run; an envelope the vault
 * refuses as invalid is marked REJECTED (retrying won't fix it).
 */
export async function deliverToBlackBox(opts: { deadline?: number } = {}) {
  const report = { sent: 0, rejected: 0, failedArchives: 0 };
  const dflt = await defaultVault();
  const archives = await db.blackBoxArchive.findMany({ where: await activeArchiveWhere() });
  for (const archive of archives) {
    let vault: ResolvedVault | null;
    try {
      vault = resolveVault(archive, dflt);
    } catch {
      await db.blackBoxArchive.update({ where: { id: archive.id }, data: { lastError: "Stored token can't be read; enter it again" } });
      report.failedArchives++;
      continue;
    }
    if (!vault) continue;
    for (;;) {
      if (opts.deadline && Date.now() > opts.deadline) return report;
      const candidates = await db.vaultDelivery.findMany({
        where: { userId: archive.userId, status: "PENDING", attempts: { lt: MAX_ATTEMPTS } },
        orderBy: { createdAt: "asc" },
        take: BATCH,
      });
      if (candidates.length === 0) break;
      const rows: typeof candidates = [];
      const payloads: Buffer[] = [];
      let bytes = 0;
      for (const r of candidates) {
        let payload: Buffer;
        try {
          payload = decryptBytes(r.payload ?? new Uint8Array());
        } catch {
          await db.vaultDelivery.update({ where: { id: r.id }, data: { status: "REJECTED", lastError: "Queued copy can't be decrypted (key changed?)" } });
          report.rejected++;
          continue;
        }
        if (payload.length > MAX_ITEM_BYTES) {
          await db.vaultDelivery.update({ where: { id: r.id }, data: { status: "REJECTED", lastError: `Too large for one request (${payload.length} bytes)` } });
          report.rejected++;
          continue;
        }
        if (rows.length && bytes + payload.length > MAX_BATCH_BYTES) break;
        rows.push(r);
        payloads.push(payload);
        bytes += payload.length;
      }
      if (rows.length === 0) continue;
      let results: VaultResult[];
      try {
        results = await postEnvelopes(vault.endpoint, vault.token, rows.map((r, i) => ({ envelope: r.envelope, payload: new Uint8Array(payloads[i]) })));
      } catch (err) {
        const message = err instanceof Error ? err.message : "Delivery failed";
        await db.vaultDelivery.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { attempts: { increment: 1 }, lastError: message } });
        await db.blackBoxArchive.update({ where: { id: archive.id }, data: { lastError: message } });
        report.failedArchives++;
        break;
      }
      let sent = 0;
      for (const [i, r] of rows.entries()) {
        const res = results[i];
        if ("evidence_id" in res) {
          // The vault holds the raw copy now; Flingi keeps only a receipt.
          await db.vaultDelivery.update({ where: { id: r.id }, data: { status: "SENT", evidenceId: res.evidence_id, payload: null, sentAt: new Date(), lastError: null } });
          sent++;
        } else {
          await db.vaultDelivery.update({ where: { id: r.id }, data: { status: "REJECTED", attempts: { increment: 1 }, lastError: res.error.slice(0, 500) } });
          report.rejected++;
        }
      }
      report.sent += sent;
      await db.blackBoxArchive.update({
        where: { id: archive.id },
        data: { deliveredCount: { increment: sent }, ...(sent ? { lastDeliveredAt: new Date() } : {}), lastError: null },
      });
    }
  }
  return report;
}

/** Sends one test envelope straight to the vault (not via the queue) and reports what came back. */
export async function sendTestEnvelope(endpoint: string, token: string, userId: string) {
  const payload = Buffer.from(JSON.stringify({ test: true, from: "flingi", at: new Date().toISOString() }), "utf8");
  const envelope = {
    v: 0,
    producer: "flingi.test",
    source: "flingi:test",
    source_ref: `flingi:test:${userId}:${Date.now()}`,
    observed_at: new Date().toISOString(),
    scope: [`owner:flingi-user:${userId}`],
    content_type: "application/json",
    payload_sha256: createHash("sha256").update(payload).digest("hex"),
  };
  const [res] = await postEnvelopes(endpoint, token, [{ envelope, payload: new Uint8Array(payload) }]);
  if ("error" in res) throw new Error(`The vault refused the test envelope: ${res.error}`);
  return res;
}

const hostOf = (endpoint: string) => new URL(endpoint).host;

/**
 * One person's Black Box as Settings shows it. `vault` is where their records go now (host only), and
 * `companyVault` the company vault's host when there is one. Never a token.
 */
export async function blackBoxStatus(userId: string) {
  const [archive, pending, rejected, dflt] = await Promise.all([
    db.blackBoxArchive.findUnique({ where: { userId } }),
    db.vaultDelivery.count({ where: { userId, status: "PENDING" } }),
    db.vaultDelivery.count({ where: { userId, status: "REJECTED" } }),
    defaultVault(),
  ]);
  const kind = vaultKind(archive ?? { endpoint: null, tokenEnc: null }, dflt !== null);
  const vault =
    kind === "own" ? { host: hostOf(archive!.endpoint!), isDefault: false } : kind === "company" ? { host: hostOf(dflt!.endpoint), isDefault: true } : null;
  return { archive, pending, rejected, vault, companyVault: dflt ? hostOf(dflt.endpoint) : null };
}

/**
 * For administrators: everyone, whether they may keep a Black Box, and whether
 * theirs is on. Only access state: never addresses, tokens, counts or contents.
 */
export async function blackBoxAccessList() {
  const users = await db.user.findMany({
    where: process.env.DEMO_MODE === "true" ? {} : { isDemo: false },
    select: { id: true, name: true, avatarUrl: true, avatarHue: true, role: true, blackBoxGrantedAt: true, blackBox: { select: { enabled: true } } },
    orderBy: { name: "asc" },
  });
  return users.map((u) => ({
    id: u.id,
    name: u.name,
    avatarUrl: u.avatarUrl,
    avatarHue: u.avatarHue,
    isAdmin: u.role === "ADMIN",
    allowed: blackBoxAllowed(u),
    grantedAt: u.blackBoxGrantedAt?.toISOString() ?? null,
    on: u.blackBox?.enabled ?? false,
  }));
}
