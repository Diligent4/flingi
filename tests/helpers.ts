import { db, rootDb } from "@/lib/db";
import { forgetEnvWorkspace } from "@/server/workspaces";
import type { Prisma } from "@/generated/prisma/client";
import { sha256 } from "@/lib/crypto";

/** Empties every table in the test database. setup.ts guarantees this is never the main database. */
export async function resetDb() {
  const tables = await db.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (tables.length) await db.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(", ")} CASCADE`);
  forgetEnvWorkspace();
  // The default test workspace: environment-configured, owning the test email domain.
  await rootDb.workspace.create({ data: { id: "ws_test", name: "Test Co", slug: "test", usesEnvCredentials: true } });
  await rootDb.workspaceDomain.create({ data: { domain: "pulse.test", workspaceId: "ws_test" } });
}

/** A second company, for isolation tests. Use with runInWorkspace. */
export async function makeWorkspace(slug: string, domain = `${slug}.test`) {
  const ws = await rootDb.workspace.create({ data: { name: slug, slug } });
  await rootDb.workspaceDomain.create({ data: { domain, workspaceId: ws.id } });
  return ws;
}

let n = 0;
export async function makeUser(overrides: Partial<Prisma.UserCreateInput> = {}) {
  n++;
  return db.user.create({ data: { email: `user${n}-${Date.now()}@pulse.test`, name: `User ${n}`, activatedAt: new Date(), welcomedAt: new Date(), ...overrides } });
}

export async function makeSource(opts: {
  provider?: "GITHUB" | "SLACK" | "READAI" | "GMAIL" | "HUBSPOT" | "LINEAR" | "JIRA" | "GCAL";
  policy?: "IMMEDIATE" | "REVIEW_WINDOW" | "MANUAL" | "EXCLUDED";
  visibility?: "PUBLIC" | "COMPANY" | "RESTRICTED" | "PRIVATE";
  ownerId?: string | null;
  stewardId?: string | null;
  externalId?: string;
}) {
  const provider = opts.provider ?? "GITHUB";
  const connection = await db.connection.create({ data: { provider, userId: opts.ownerId ?? null, label: "test" } });
  return db.source.create({
    data: {
      connectionId: connection.id,
      provider,
      externalId: opts.externalId ?? `src-${++n}`,
      name: `Source ${n}`,
      policy: opts.policy ?? "REVIEW_WINDOW",
      visibility: opts.visibility ?? (opts.ownerId ? "PRIVATE" : "COMPANY"),
      accessDomain: opts.ownerId ? `user:${opts.ownerId}` : "company",
      stewardId: opts.stewardId ?? null,
    },
  });
}

export async function makeEvent(sourceId: string, overrides: Partial<Prisma.SourceEventUncheckedCreateInput> = {}) {
  const source = await db.source.findUniqueOrThrow({ where: { id: sourceId } });
  n++;
  return db.sourceEvent.create({
    data: {
      sourceId,
      provider: source.provider,
      externalId: `ev-${n}-${Date.now()}`,
      kind: "test.event",
      occurredAt: new Date(Date.now() - 3600_000),
      title: `Event ${n}`,
      body: `Body of event ${n}`,
      accessDomain: source.accessDomain,
      ownerId: source.accessDomain.startsWith("user:") ? source.accessDomain.slice(5) : null,
      contentHash: sha256(`e${n}`),
      status: "CLUSTERED",
      ...overrides,
    },
  });
}

/** Creates a suggestion backed by one event from the given source. */
export async function makeSuggestion(opts: {
  sourceId: string;
  ownerId: string | null;
  status?: "SCHEDULED" | "NEEDS_APPROVAL" | "PRIVATE";
  publishAt?: Date | null;
  origin?: string;
  sensitivity?: "LOW" | "MEDIUM" | "HIGH";
  basePolicy?: "IMMEDIATE" | "REVIEW_WINDOW" | "MANUAL";
  policy?: "IMMEDIATE" | "REVIEW_WINDOW" | "MANUAL";
}) {
  const ev = await makeEvent(opts.sourceId);
  const status = opts.status ?? "SCHEDULED";
  const s = await db.suggestion.create({
    data: {
      clusterKey: sha256(ev.id),
      ownerId: opts.ownerId,
      origin: opts.origin ?? "employee",
      status,
      headline: "A useful development",
      summary: "Something meaningful changed for the team.",
      body: "Details.",
      sourceLabel: "Test",
      relevance: 0.9,
      grounding: 0.95,
      sensitivity: opts.sensitivity ?? "LOW",
      basePolicy: opts.basePolicy ?? "REVIEW_WINDOW",
      policy: opts.policy ?? (status === "NEEDS_APPROVAL" ? "MANUAL" : "REVIEW_WINDOW"),
      publishAt: status === "SCHEDULED" ? (opts.publishAt ?? new Date(Date.now() + 3 * 3600_000)) : null,
      evidence: { create: [{ sourceEventId: ev.id }] },
    },
  });
  if (status === "SCHEDULED") {
    await db.publishJob.create({ data: { suggestionId: s.id, revision: s.revision, runAt: s.publishAt! } });
  }
  return s;
}
