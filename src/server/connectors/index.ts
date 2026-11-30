import { db } from "@/lib/db";
import type { Provider } from "@/generated/prisma/client";
import type { Prisma } from "@/generated/prisma/client";
import { ingestEvents } from "@/server/pipeline/ingest";
import { activeArchives } from "@/server/blackbox";
import { githubConnector } from "./github";
import { slackConnector } from "./slack";
import { readAiConnector } from "./readai";
import { gmailConnector } from "./gmail";
import { hubspotConnector } from "./hubspot";
import { linearConnector } from "./linear";
import { jiraConnector } from "./jira";
import { usesEnvCredentials } from "@/server/workspaces";
import { calendarConnector } from "./gcal";
import type { Connector } from "./types";

export const connectors: Partial<Record<Provider, Connector>> = {
  GITHUB: githubConnector,
  SLACK: slackConnector,
  READAI: readAiConnector,
  GMAIL: gmailConnector,
  HUBSPOT: hubspotConnector,
  LINEAR: linearConnector,
  JIRA: jiraConnector,
  GCAL: calendarConnector,
};

export interface SyncReport {
  sourceId: string;
  name: string;
  created?: number;
  updated?: number;
  error?: string;
}

/**
 * Incrementally syncs every enabled, non-demo source whose connector has
 * credentials. Each source's cursor only advances after its events are stored,
 * so a failed sync is retried from the same point next time.
 */
/** Providers whose company-wide sources are read with the server's own tokens (GITHUB_TOKEN, SLACK_BOT_TOKEN, HUBSPOT_TOKEN). */
export const SERVER_TOKEN_PROVIDERS: ReadonlySet<Provider> = new Set<Provider>(["GITHUB", "SLACK", "HUBSPOT"]);

/**
 * Whether this workspace may read the source. The server's own tokens belong to the
 * environment-configured workspace alone; any other workspace that had such a source
 * would be reading the operator's repositories, channels or deals.
 */
export function mayReadSource(source: { provider: Provider; connection: { userId: string | null } }, envCredentials: boolean) {
  return envCredentials || !SERVER_TOKEN_PROVIDERS.has(source.provider) || Boolean(source.connection.userId);
}

export async function syncAllSources(onProgress?: (done: number, total: number, name: string) => Promise<void> | void): Promise<SyncReport[]> {
  const sources = await db.source.findMany({
    where: { enabled: true, policy: { not: "EXCLUDED" }, connection: { status: "ACTIVE", isDemo: false } },
    include: { connection: true },
  });
  const reports: SyncReport[] = [];
  const envCredentials = await usesEnvCredentials();
  // Black Box only sources are read for the vaults alone: skip them when nobody would receive anything.
  const vaults = sources.some((s) => s.archiveOnly) ? new Set((await activeArchives()).map((a) => a.userId)) : new Set<string>();
  const readForVaults = (s: (typeof sources)[number]) => {
    if (!s.blackBox) return false;
    const owner = s.accessDomain.startsWith("user:") ? s.accessDomain.slice(5) : null;
    return owner ? vaults.has(owner) : vaults.size > 0;
  };
  for (const [i, source] of sources.entries()) {
    await onProgress?.(i, sources.length, source.name);
    if (source.archiveOnly && !readForVaults(source)) continue;
    const connector = connectors[source.provider];
    // A webhook-fed source has nothing to poll. Stamping it as synced here made Settings say Read.ai
    // was working while no meeting had ever arrived.
    if (!connector || !connector.configured() || connector.pushOnly || !mayReadSource(source, envCredentials)) continue;
    try {
      const { events, cursor } = await connector.sync(source);
      const result = await ingestEvents(source, events);
      await db.source.update({ where: { id: source.id }, data: { syncCursor: cursor as Prisma.InputJsonValue } });
      await db.connection.update({ where: { id: source.connectionId }, data: { lastSyncedAt: new Date(), lastError: null } });
      reports.push({ sourceId: source.id, name: source.name, created: result.created, updated: result.updated });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await db.connection.update({ where: { id: source.connectionId }, data: { lastError: message.slice(0, 500) } });
      reports.push({ sourceId: source.id, name: source.name, error: message });
    }
  }
  return reports;
}
