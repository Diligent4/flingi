import type { ModelEvent, StoryModel, StoryRequest } from "./model";
import { ModelUnavailableError } from "./model";
import type { ClusterOutput, RelevanceOutput, StoryOutput, VerificationOutput } from "./schemas";

/**
 * Replays recorded model outputs, keyed by provider external ids so they are
 * stable across databases. Used for demo mode and tests: the recorded outputs
 * go through exactly the same validation, grounding, sensitivity and policy
 * steps as live output.
 *
 * Story recordings refer to evidence by external id; they are mapped to the
 * current database ids at replay time.
 */
export interface Recordings {
  relevance: Record<string, { score: number; reason: string }>;
  /** Groups of external ids that form one story. */
  clusters: string[][];
  /** Keyed by sorted external ids joined with "|". */
  stories: Record<string, StoryOutput>;
  /** Optional verifier results, keyed like stories. Defaults to "fully supported". */
  verification?: Record<string, VerificationOutput>;
}

export function storyKey(externalIds: string[]) {
  return [...externalIds].sort().join("|");
}

export class RecordedStoryModel implements StoryModel {
  readonly name = "recorded";
  constructor(private rec: Recordings) {}

  async assessRelevance(events: ModelEvent[]): Promise<RelevanceOutput> {
    return {
      assessments: events.map((e) => {
        const r = this.rec.relevance[e.externalId];
        return { eventId: e.id, score: r?.score ?? 0.5, reason: r?.reason ?? "No recorded assessment" };
      }),
    };
  }

  async clusterEvents(events: ModelEvent[]): Promise<ClusterOutput> {
    const byExternal = new Map(events.map((e) => [e.externalId, e.id]));
    const used = new Set<string>();
    const stories: ClusterOutput["stories"] = [];
    for (const group of this.rec.clusters) {
      const ids = group.map((x) => byExternal.get(x)).filter((x): x is string => Boolean(x));
      if (ids.length === 0) continue;
      ids.forEach((id) => used.add(id));
      stories.push({ eventIds: ids, rationale: "recorded" });
    }
    for (const e of events) if (!used.has(e.id)) stories.push({ eventIds: [e.id], rationale: "single record" });
    return { stories };
  }

  async writeStory(req: StoryRequest): Promise<StoryOutput> {
    const key = storyKey(req.events.map((e) => e.externalId));
    const story = this.rec.stories[key];
    if (!story) throw new ModelUnavailableError(`No recorded story for ${key}`);
    const idMap = new Map(req.events.map((e) => [e.externalId, e.id]));
    return {
      ...story,
      claims: story.claims.map((c) => ({ ...c, evidenceIds: c.evidenceIds.map((x) => idMap.get(x) ?? x) })),
    };
  }

  async verifyStory(events: ModelEvent[], story: StoryOutput): Promise<VerificationOutput> {
    const key = storyKey(events.map((e) => e.externalId));
    return this.rec.verification?.[key] ?? { unsupported: [], grounding: story.grounding };
  }
}
