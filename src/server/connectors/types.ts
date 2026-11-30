import type { Connection, Provider, Source } from "@/generated/prisma/client";
import type { NormalizedEvent } from "@/server/pipeline/types";

export type SourceWithConnection = Source & { connection: Connection };

export interface SyncResult {
  events: NormalizedEvent[];
  /** Stored on the source and passed back on the next sync. */
  cursor: Record<string, unknown>;
}

/** An explicit time window, [since, until). */
export interface ReadWindow {
  since: Date;
  until: Date;
}

export interface WindowResult {
  events: NormalizedEvent[];
  /** The window held more than one read may take (for example Gmail's thread cap); some records were left out. */
  truncated?: boolean;
}

export interface Connector {
  provider: Provider;
  /** Human-readable setup requirements, shown in settings when not configured. */
  requirements: string[];
  /** True when the server has the credentials this connector needs. */
  configured(): boolean;
  /**
   * Receives its records by webhook, so there is nothing to poll. Scheduled syncs skip it, so its
   * connection's lastSyncedAt only moves when something actually arrives.
   */
  pushOnly?: boolean;
  /** Incremental sync of one approved source since its cursor. */
  sync(source: SourceWithConnection): Promise<SyncResult>;
  /**
   * Reads one explicit window, with the same selection rules as sync, without reading or moving the cursor
   * (Black Box backfill). Push-only connectors, which have nothing to read back, leave it out.
   */
  readWindow?(source: SourceWithConnection, window: ReadWindow): Promise<WindowResult>;
}
