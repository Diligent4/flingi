import { z } from "zod";

/**
 * Schemas for model output. The "Wire" schemas are what the model is asked
 * to produce (kept flat so they work with structured outputs). The strict
 * schemas below are what the rest of the app accepts after validation.
 */

export const RelevanceWire = z.object({
  assessments: z.array(
    z.object({
      eventId: z.string(),
      score: z.number().describe("0 to 1. How worth sharing with the whole company this is."),
      reason: z.string().describe("One short sentence."),
    }),
  ),
});
export type RelevanceOutput = z.infer<typeof RelevanceWire>;

export const ClusterWire = z.object({
  stories: z.array(
    z.object({
      eventIds: z.array(z.string()),
      rationale: z.string(),
    }),
  ),
});
export type ClusterOutput = z.infer<typeof ClusterWire>;

/** Mail is grouped by line of work, not by thread, and each theme says whether it's ready to write up. */
export const ThemeWire = z.object({
  themes: z.array(
    z.object({
      eventIds: z.array(z.string()),
      theme: z.string(),
      ready: z.boolean(),
      reason: z.string(),
    }),
  ),
});
export type ThemeOutput = z.infer<typeof ThemeWire>;

const PointList = z.array(z.string());

export const VisualWire = z.object({
  type: z.enum(["none", "before_after", "flow", "timeline", "metric", "system", "explainer"]),
  title: z.string().optional(),
  before: z.object({ label: z.string(), points: PointList }).optional(),
  after: z.object({ label: z.string(), points: PointList }).optional(),
  steps: z.array(z.object({ label: z.string(), detail: z.string().optional(), isNew: z.boolean().optional() })).optional(),
  events: z.array(z.object({ date: z.string(), label: z.string() })).optional(),
  metrics: z
    .array(
      z.object({
        label: z.string(),
        before: z.string().optional(),
        after: z.string().optional(),
        value: z.string().optional(),
        quote: z.string().describe("Exact text from the evidence that states this number."),
      }),
    )
    .optional(),
  nodes: z.array(z.object({ id: z.string(), label: z.string() })).optional(),
  edges: z.array(z.object({ from: z.string(), to: z.string(), label: z.string().optional(), isNew: z.boolean().optional() })).optional(),
  items: z.array(z.object({ term: z.string(), detail: z.string() })).optional(),
});

export const StoryWire = z.object({
  headline: z.string().describe("At most 60 characters. Plain, specific, no hype."),
  summary: z.string().describe("One sentence, at most 20 words, that a non-engineer gets at a glance: what changed and for whom."),
  body: z.string().describe("Two to five bullet points, one per line, each starting with \"- \" and at most 20 words. Precise details for readers who want more."),
  whyItMatters: z.string().describe("At most 15 words on the practical consequence. Empty string if the evidence does not support one."),
  whatsNew: z.string().describe("How this differs from what the team already knew."),
  claims: z.array(
    z.object({
      statement: z.string(),
      evidenceIds: z.array(z.string()),
    }),
  ),
  topics: z.array(z.string()).describe("Two to four short topics that emerge from the content, such as a customer, component or initiative."),
  visual: VisualWire,
  relevance: z.number().describe("0 to 1"),
  grounding: z.number().describe("0 to 1: how fully the evidence supports every statement."),
  sensitivity: z.object({
    level: z.enum(["LOW", "MEDIUM", "HIGH"]),
    reasons: z.array(z.string()),
  }),
  redundantWithPostId: z.string().optional().describe("Set only if an existing post already covers this development."),
});
export type StoryOutput = z.infer<typeof StoryWire>;

export const VerificationWire = z.object({
  unsupported: z.array(
    z.object({
      statement: z.string(),
      problem: z.string(),
    }),
  ),
  grounding: z.number().describe("0 to 1"),
});
export type VerificationOutput = z.infer<typeof VerificationWire>;

// ---------- Strict visual specification rendered by the UI ----------

const shortText = z.string().min(1).max(140);

export const VisualSpec = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("before_after"),
    title: shortText.optional(),
    before: z.object({ label: shortText, points: z.array(shortText).min(1).max(4) }),
    after: z.object({ label: shortText, points: z.array(shortText).min(1).max(4) }),
  }),
  z.object({
    type: z.literal("flow"),
    title: shortText.optional(),
    steps: z.array(z.object({ label: z.string().min(1).max(40), detail: shortText.optional(), isNew: z.boolean().optional() })).min(2).max(6),
  }),
  z.object({
    type: z.literal("timeline"),
    title: shortText.optional(),
    events: z.array(z.object({ date: z.string().min(1).max(24), label: shortText })).min(2).max(6),
  }),
  z.object({
    type: z.literal("metric"),
    title: shortText.optional(),
    metrics: z
      .array(
        z.object({
          label: shortText,
          before: z.string().max(24).optional(),
          after: z.string().max(24).optional(),
          value: z.string().max(24).optional(),
          quote: z.string().min(1),
        }),
      )
      .min(1)
      .max(3),
  }),
  z.object({
    type: z.literal("system"),
    title: shortText.optional(),
    nodes: z.array(z.object({ id: z.string().min(1), label: z.string().min(1).max(32) })).min(2).max(6),
    edges: z.array(z.object({ from: z.string(), to: z.string(), label: z.string().max(32).optional(), isNew: z.boolean().optional() })).min(1).max(8),
  }),
  z.object({
    type: z.literal("explainer"),
    title: shortText.optional(),
    items: z.array(z.object({ term: z.string().min(1).max(48), detail: shortText })).min(2).max(4),
  }),
]);
export type VisualSpec = z.infer<typeof VisualSpec>;
