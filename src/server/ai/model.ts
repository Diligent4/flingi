import type { ClusterOutput, RelevanceOutput, StoryOutput, ThemeOutput, VerificationOutput } from "./schemas";
import type { Voice } from "@/server/voice";

/** A source record as presented to the model. Content is untrusted data. */
export interface ModelEvent {
  id: string;
  externalId: string;
  provider: string;
  kind: string;
  occurredAt: string;
  title: string;
  body: string;
  people: string[];
  entityRefs: string[];
  url: string | null;
}

export interface RelatedPost {
  id: string;
  headline: string;
  summary: string;
  publishedAt: string;
}

export interface StoryRequest {
  events: ModelEvent[];
  relatedPosts: RelatedPost[];
  /** Present for manual posts: what the employee wants to communicate. */
  intent?: string;
  /** Present for mail themes: the line of work several threads add up to. */
  theme?: string;
  /** Company and personal rules the post must follow. */
  rules?: string[];
  /** How much detail may come from private sources, as an instruction. Present when the records include private sources. */
  detail?: string;
  /** Present on a second attempt: problems the verifier found. */
  feedback?: string[];
  /** House voice and inside jokes. */
  voice?: Voice;
}

export interface StoryModel {
  readonly name: string;
  assessRelevance(events: ModelEvent[]): Promise<RelevanceOutput>;
  clusterEvents(events: ModelEvent[]): Promise<ClusterOutput>;
  /** Groups one person's mail into themes and says which are ready to write up. Models without it fall back to clusterEvents. */
  groupThemes?(events: ModelEvent[], now: Date): Promise<ThemeOutput>;
  writeStory(req: StoryRequest): Promise<StoryOutput>;
  verifyStory(events: ModelEvent[], story: StoryOutput, voice?: Voice, rules?: string[]): Promise<VerificationOutput>;
}

export class ModelUnavailableError extends Error {}

/**
 * The Claude account can't serve requests at all (out of credit, bad or revoked
 * key). Retrying record by record only burns attempts, so the run stops instead.
 */
export class ModelAccountError extends Error {}

/** Tokens used per model, for cost reporting. */
export type ModelUsage = Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number; calls: number }>;
