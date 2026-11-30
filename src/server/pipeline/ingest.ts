import { db } from "@/lib/db";
import { sha256 } from "@/lib/crypto";
import type { Prisma, Source } from "@/generated/prisma/client";
import type { NormalizedEvent } from "./types";
import { enrichEntityRefs } from "./enrich";
import { linkGithubLogins } from "@/server/github-people";
import { queueForBlackBox } from "@/server/blackbox";

/** Resolves provider identities and email addresses to Flingi user ids. */
async function resolveIdentities(refs: Array<{ provider: string; externalId: string }>) {
  const map = new Map<string, string>();
  if (refs.length === 0) return map;
  const emails = refs.filter((r) => r.provider === "EMAIL").map((r) => r.externalId.toLowerCase());
  const others = refs.filter((r) => r.provider !== "EMAIL");
  if (emails.length) {
    const users = await db.user.findMany({ where: { email: { in: emails } }, select: { id: true, email: true } });
    for (const u of users) map.set(`EMAIL:${u.email.toLowerCase()}`, u.id);
  }
  if (others.length) {
    const ids = await db.providerIdentity.findMany({
      where: { OR: others.map((r) => ({ provider: r.provider as never, externalId: r.externalId })) },
    });
    for (const i of ids) map.set(`${i.provider}:${i.externalId}`, i.userId);
  }
  return map;
}

const keyOf = (r: { provider: string; externalId: string }) =>
  r.provider === "EMAIL" ? `EMAIL:${r.externalId.toLowerCase()}` : `${r.provider}:${r.externalId}`;

export interface IngestResult {
  created: number;
  updated: number;
  unchanged: number;
}

/** The note on records first stored by a Black Box backfill. They stay settled, whatever reads them later. */
export const BACKFILL_NOTE = "Black Box backfill";

/**
 * Stage 1: idempotent ingestion. Re-delivering the same record is a no-op;
 * a changed record is updated in place and re-queued only if it hasn't been
 * turned into a story yet.
 *
 * Backfill (Black Box "fill in the last N days") is for the vaults only: a record new to Flingi is
 * stored already settled, a record Flingi has is left exactly as it is, and both are queued for the
 * vaults. Nothing it reads reaches the story pipeline.
 */
export async function ingestEvents(source: Source, events: NormalizedEvent[], opts: { backfill?: boolean } = {}): Promise<IngestResult> {
  const result: IngestResult = { created: 0, updated: 0, unchanged: 0 };
  if (events.length === 0) return result;
  const backfill = opts.backfill === true;

  const refs = events.flatMap((e) => [...e.actors, ...(e.owner ? [e.owner] : [])]);
  // Linking people can credit them with stories; a backfill changes nothing outside the vaults.
  if (!backfill) await linkGithubLogins(refs.filter((r) => r.provider === "GITHUB").map((r) => r.externalId)).catch(() => 0);
  const identities = await resolveIdentities(refs);
  const companyDomains = await companyEmailDomains();
  // Every record seen, for the owners' Black Box vaults (raw copies, separate from the feed).
  // The outbox dedupes on the payload hash, so unchanged records cost nothing.
  const archived: Parameters<typeof queueForBlackBox>[1] = [];

  for (const e of events) {
    const actorIds = [...new Set(e.actors.map((a) => identities.get(keyOf(a))).filter((x): x is string => Boolean(x)))];
    const ownerFromDomain = source.accessDomain.startsWith("user:") ? source.accessDomain.slice(5) : null;
    const ownerId = ownerFromDomain ?? (e.owner ? (identities.get(keyOf(e.owner)) ?? null) : null);
    const entityRefs = enrichEntityRefs(e, companyDomains);
    const contentHash = sha256(JSON.stringify([e.title, e.body, e.kind, entityRefs]));

    const data = {
      sourceId: source.id,
      provider: e.provider,
      externalId: e.externalId,
      kind: e.kind,
      occurredAt: e.occurredAt,
      title: e.title,
      body: e.body,
      url: e.url,
      actorIds,
      ownerId,
      entityRefs,
      messageIds: e.messageIds ?? [],
      payload: (e.payload ?? undefined) as Prisma.InputJsonValue | undefined,
      accessDomain: source.accessDomain,
      contentHash,
      // Black Box only: kept for the vaults, already settled as far as stories go.
      ...(source.archiveOnly ? { status: "IGNORED" as const, relevanceNote: "Black Box only source" } : {}),
      // Backfill: the same, whatever the source.
      ...(backfill ? { status: "IGNORED" as const, relevanceNote: BACKFILL_NOTE } : {}),
    };

    const existing = await db.sourceEvent.findFirst({
      where: { provider: e.provider, externalId: e.externalId },
      select: { id: true, contentHash: true, status: true, relevanceNote: true, actorIds: true, ownerId: true, messageIds: true },
    });
    if (existing && backfill) {
      // Already Flingi's: its status, content and people stay as they are. The vaults still get this copy.
      archived.push({ event: e, row: { id: existing.id, ownerId, actorIds, accessDomain: source.accessDomain, occurredAt: e.occurredAt } });
      result.unchanged++;
    } else if (!existing) {
      try {
        const row = await db.sourceEvent.create({ data });
        archived.push({ event: e, row });
        result.created++;
      } catch (err) {
        // A concurrent delivery created it first.
        if ((err as { code?: string }).code === "P2002") result.unchanged++;
        else throw err;
      }
    } else if (existing.contentHash === contentHash) {
      // Same content, but people may have been linked since: keep attribution current.
      const samePeople = existing.ownerId === ownerId && existing.actorIds.length === actorIds.length && actorIds.every((id) => existing.actorIds.includes(id));
      const sameMessages = existing.messageIds.join("|") === data.messageIds.join("|");
      if (!samePeople || !sameMessages) await db.sourceEvent.update({ where: { id: existing.id }, data: { actorIds, ownerId, messageIds: data.messageIds } });
      archived.push({ event: e, row: { id: existing.id, ownerId, actorIds, accessDomain: source.accessDomain, occurredAt: e.occurredAt } });
      result.unchanged++;
    } else {
      // A record a backfill brought in stays settled when a later read finds it changed.
      const settled = source.archiveOnly ? "Black Box only source" : existing.status === "IGNORED" && existing.relevanceNote === BACKFILL_NOTE ? BACKFILL_NOTE : null;
      const row = await db.sourceEvent.update({
        where: { id: existing.id },
        // Changed content is re-assessed from scratch, unless a story already has it: one that's written
        // (CLUSTERED) or being written through the Batch API (WRITING, see batch.ts). That story is checked
        // against the new content when it's finished.
        data: {
          ...data,
          status: existing.status === "CLUSTERED" || existing.status === "WRITING" ? existing.status : settled ? "IGNORED" : "PENDING",
          relevance: null,
          relevanceNote: settled,
          attempts: 0,
          lastError: null,
        },
      });
      archived.push({ event: e, row });
      result.updated++;
    }
  }
  await queueForBlackBox(source, archived);
  return result;
}

async function companyEmailDomains(): Promise<string[]> {
  const fromEnv = (process.env.ALLOWED_EMAIL_DOMAINS ?? "").split(",").map((d) => d.trim().toLowerCase()).filter(Boolean);
  const users = await db.user.findMany({ select: { email: true }, take: 500 });
  const fromUsers = users.map((u) => u.email.split("@")[1]?.toLowerCase()).filter((d): d is string => Boolean(d));
  return [...new Set([...fromEnv, ...fromUsers])];
}
