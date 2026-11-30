import type { Provider } from "@/generated/prisma/client";

/** A provider record in the common internal representation, before identity resolution. */
export interface NormalizedEvent {
  provider: Provider;
  /** Stable id at the provider; ingestion is idempotent on (provider, externalId). */
  externalId: string;
  kind: string;
  occurredAt: Date;
  title: string;
  body: string;
  url: string | null;
  /** Provider identities of the people involved, e.g. { provider: "GITHUB", externalId: "octocat" } or emails. */
  actors: Array<{ provider: Provider | "EMAIL"; externalId: string }>;
  /** Provider identity of the employee this record belongs to, for personal sources. */
  owner?: { provider: Provider | "EMAIL"; externalId: string };
  /** Verified identifiers only, e.g. "github:issue:acme/relay#88", "customer:domain:kestrel.io". */
  entityRefs: string[];
  /** Email Message-ID headers, normalised. Identical across recipients' mailboxes. */
  messageIds?: string[];
  payload?: Record<string, unknown>;
  /**
   * The provider's own objects this record was built from, untruncated and unfiltered.
   * Never shown in the feed: it is only sent to the owner's Black Box vault when they opted in.
   * Connectors that don't set it still get archived, with the normalized record only.
   */
  raw?: unknown;
}
