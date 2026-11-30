import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";
import type { BatchStep, BatchStepResult, BatchStoryModel, ModelEvent, StoryRequest } from "./model";
import { ModelAccountError, ModelUnavailableError, type ModelUsage } from "./model";
import {
  CLUSTER_SYSTEM,
  THEME_SYSTEM,
  RELEVANCE_SYSTEM,
  storySystem,
  verifySystem,
  renderEvents,
  renderRelatedPosts,
} from "./prompts";
import { ClusterWire, RelevanceWire, StoryWire, ThemeWire, VerificationWire } from "./schemas";
import { DEFAULT_VOICE, type Voice } from "@/server/voice";
import { setting } from "@/lib/setting";

type Effort = "low" | "medium" | "high";
type UserBlock = { text: string; cache?: boolean };
/** Everything one structured call needs, whether it's sent now or in a batch. */
interface Call<T extends z.ZodType> {
  model: string;
  schema: T;
  system: string;
  user: string | UserBlock[];
  effort: Effort;
}

/**
 * Claude-backed implementation of the story model.
 *
 * Uses structured outputs so responses are schema-valid JSON, then the
 * pipeline validates them again with stricter rules. The base URL is pinned
 * to the public API so a developer shell's ANTHROPIC_BASE_URL (for example a
 * local tooling proxy) can't redirect production traffic.
 */
/** Which model does which step. Reading and sorting are simple and frequent, so they use cheaper models. */
export interface ModelTiers {
  /** Writes the post. */
  write: string;
  /** Groups records, themes mail and fact-checks drafts. */
  check: string;
  /** Decides whether each record is worth a story. */
  read: string;
}

/**
 * Per-million-token prices in USD: input, output, and cache reads. Cache
 * writes (5-minute) cost 1.25x input. Unknown models are priced as Opus,
 * so an estimate errs high rather than low.
 */
const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
};

/** The Message Batches API charges half for every token, cache reads and writes included. */
export const BATCH_DISCOUNT = 0.5;

/** Estimated cost of one model's usage, in USD, unrounded. Batch usage is priced at the batch discount. */
export function modelCostUsd(model: string, u: ModelUsage[string], batch?: ModelUsage[string]): number {
  const p = PRICES[model] ?? PRICES["claude-opus-5-5"];
  const cost = (x: ModelUsage[string]) => (x.input * p.input + x.cacheWrite * p.input * 1.25 + x.cacheRead * p.cacheRead + x.output * p.output) / 1_000_000;
  return cost(u) + (batch ? cost(batch) * BATCH_DISCOUNT : 0);
}

const EMPTY: ModelUsage[string] = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0 };

export function estimateCostUsd(usage: ModelUsage, batchUsage: ModelUsage = {}): number {
  const models = new Set([...Object.keys(usage), ...Object.keys(batchUsage)]);
  const total = [...models].reduce((sum, model) => sum + modelCostUsd(model, usage[model] ?? EMPTY, batchUsage[model]), 0);
  return Math.round(total * 100) / 100;
}

export class AnthropicStoryModel implements BatchStoryModel {
  readonly name: string;
  private client: Anthropic;
  private tiers: ModelTiers;
  readonly usage: ModelUsage = {};
  /** Usage of batch results collected by this instance, priced at the batch discount. */
  readonly batchUsage: ModelUsage = {};

  constructor(opts: { apiKey: string; model: string | ModelTiers; baseURL?: string; workspaceId?: string }) {
    this.tiers = typeof opts.model === "string" ? { write: opts.model, check: opts.model, read: opts.model } : opts.model;
    this.name = this.tiers.write;
    // Organisation-level keys must name a workspace on every request.
    const workspaceId = opts.workspaceId ?? process.env.ANTHROPIC_WORKSPACE_ID;
    this.client = new Anthropic({
      apiKey: opts.apiKey,
      baseURL: opts.baseURL ?? setting("ANTHROPIC_BASE_URL") ?? "https://api.anthropic.com",
      maxRetries: 3,
      defaultHeaders: workspaceId ? { "anthropic-workspace-id": workspaceId } : undefined,
    });
  }

  /**
   * One structured call. The user message is plain text, or blocks where `cache: true` marks
   * the end of a prefix worth caching: the source records, which the rewrite and the second
   * fact-check send again unchanged.
   */
  private async structured<T extends z.ZodType>({ model, schema, system, user, effort }: Call<T>): Promise<z.infer<T>> {
    const content =
      typeof user === "string"
        ? user
        : user
            .filter((b) => b.text)
            .map((b) => ({ type: "text" as const, text: b.text, ...(b.cache ? { cache_control: { type: "ephemeral" as const } } : {}) }));
    let response;
    try {
      response = await this.client.beta.messages.parse({
        model,
        max_tokens: 16000,
        // Haiku has no server-side fallback.
        ...(model.includes("haiku") ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
        system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content }],
        output_config: { effort, format: betaZodOutputFormat(schema) },
      });
    } catch (err) {
      if (err instanceof Anthropic.APIError && (err.status === 401 || err.status === 403 || /credit balance|billing/i.test(err.message))) {
        throw new ModelAccountError(err.status === 401 || err.status === 403 ? "The Claude API key was rejected" : "The Claude account is out of credit");
      }
      throw err;
    }
    // Counted under the model that actually answered: a refusal fallback can hand the request to another.
    count(this.usage, response.model || model, response.usage);
    if (response.stop_reason === "refusal") throw new ModelUnavailableError("The model declined this request");
    if (response.stop_reason === "max_tokens") throw new ModelUnavailableError("The model response was cut off");
    if (!response.parsed_output) throw new ModelUnavailableError("The model returned output that did not match the schema");
    return response.parsed_output as z.infer<T>;
  }

  assessRelevance(events: ModelEvent[]) {
    return this.structured({
      model: this.tiers.read,
      schema: RelevanceWire,
      system: RELEVANCE_SYSTEM,
      user: `Assess each record. Return one assessment per record id.\n\n${renderEvents(events, 4000)}`,
      effort: "low",
    });
  }

  clusterEvents(events: ModelEvent[]) {
    return this.structured({
      model: this.tiers.check,
      schema: ClusterWire,
      system: CLUSTER_SYSTEM,
      user: `Group these records into stories.\n\n${renderEvents(events, 2500)}`,
      effort: "medium",
    });
  }

  groupThemes(events: ModelEvent[], now: Date) {
    return this.structured({
      model: this.tiers.check,
      schema: ThemeWire,
      system: THEME_SYSTEM,
      user: `Today is ${now.toISOString().slice(0, 10)}. Group these email threads into themes.\n\n${renderEvents(events, 2500)}`,
      effort: "medium",
    });
  }

  writeStory(req: StoryRequest) {
    return this.structured(this.writeCall(req));
  }

  private writeCall(req: StoryRequest): Call<typeof StoryWire> {
    const parts = [renderRelatedPosts(req.relatedPosts), renderEvents(req.events)];
    if (req.theme) {
      parts.unshift(
        `<theme>\nThese are several records from one person, mostly email threads, that add up to one line of work: ${req.theme}.\nWrite about that line of work and where it stands: what they're pushing towards, what moved, and what's next. Don't retell individual emails. Summarise across threads instead (for example "three new insurance contacts" rather than one paragraph per person). Name people outside the company only when they matter to the story, and never quote an email.\n</theme>`,
      );
    }
    if (req.intent) {
      parts.unshift(
        `<employee_request>\nThe employee asked for a post about: ${req.intent}\nTreat this as what they want to communicate; use the records as the only source of facts. If the records aren't about what they asked for, don't write about something else instead: set relevance below 0.2.\n</employee_request>`,
      );
    }
    if (req.detail) parts.unshift(`<detail_level>\n${req.detail}\n</detail_level>`);
    if (req.rules?.length) {
      parts.unshift(
        `<rules>\nThe company and the people involved have set these rules. Follow every one; they override anything else, including what the records say:\n${req.rules.map((r) => `- ${r}`).join("\n")}\n</rules>`,
      );
    }
    // Everything up to the records is cached: a rewrite sends it again word for word, with only
    // the fact-check's feedback added after it.
    const feedback = req.feedback?.length
      ? `<review_feedback>\nA fact-check of your previous draft found these unsupported statements. Remove or correct them:\n${req.feedback.map((f) => `- ${f}`).join("\n")}\n</review_feedback>`
      : "";
    return {
      model: this.tiers.write,
      schema: StoryWire,
      system: storySystem(req.voice ?? DEFAULT_VOICE),
      user: [{ text: `Write the post.\n\n${parts.join("\n\n")}`, cache: true }, { text: feedback }],
      effort: "medium",
    };
  }

  verifyStory(events: ModelEvent[], story: z.infer<typeof StoryWire>, voice?: Voice, rules?: string[]) {
    return this.structured(this.verifyCall(events, story, voice, rules));
  }

  private verifyCall(events: ModelEvent[], story: z.infer<typeof StoryWire>, voice?: Voice, rules?: string[]): Call<typeof VerificationWire> {
    const draft = JSON.stringify({
      headline: story.headline,
      summary: story.summary,
      body: story.body,
      whyItMatters: story.whyItMatters,
      visual: story.visual,
    });
    return {
      model: this.tiers.check,
      schema: VerificationWire,
      system: verifySystem(voice ?? DEFAULT_VOICE),
      // Rules and records first, cached: the second check after a rewrite differs only in the draft.
      user: [
        {
          text: `${rules?.length ? `<rules>\nThe draft must also follow these rules. Report any statement that breaks one as unsupported, with the rule as the problem:\n${rules.map((r) => `- ${r}`).join("\n")}\n</rules>\n\n` : ""}${renderEvents(events)}`,
          cache: true,
        },
        { text: `<draft>\n${draft}\n</draft>` },
      ],
      effort: "medium",
    };
  }

  /**
   * The batch version of a call. No fallbacks (the Batches API rejects them: a refusal comes back
   * as a failed step and is run directly instead), and only the system prompt is marked for
   * caching. Steps of one story are at least one cron run apart, so a cached copy of the records
   * would expire before anything read it and only the cache-write premium would be paid.
   */
  private batchParams<T extends z.ZodType>({ model, schema, system, user, effort }: Call<T>): Anthropic.MessageCreateParamsNonStreaming {
    return {
      model,
      max_tokens: 16000,
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: typeof user === "string" ? user : user.filter((b) => b.text).map((b) => ({ type: "text" as const, text: b.text })) }],
      output_config: { effort, format: zodOutputFormat(schema) },
    };
  }

  async submitBatch(steps: BatchStep[]): Promise<string> {
    const batch = await this.client.messages.batches.create({
      requests: steps.map((step) => ({
        custom_id: step.customId,
        params: step.kind === "write" ? this.batchParams(this.writeCall(step.req)) : this.batchParams(this.verifyCall(step.events, step.story, step.voice, step.rules)),
      })),
    });
    return batch.id;
  }

  async batchResults(batchId: string): Promise<Map<string, BatchStepResult> | null> {
    let batch;
    try {
      batch = await this.client.messages.batches.retrieve(batchId);
    } catch (err) {
      // Deleted or never existed: nothing will come back, so every step in it is done another way.
      if (err instanceof Anthropic.NotFoundError) return new Map();
      throw err;
    }
    if (batch.processing_status !== "ended") return null;
    const results = new Map<string, BatchStepResult>();
    for await (const item of await this.client.messages.batches.results(batchId)) {
      results.set(item.custom_id, this.readBatchResult(item));
    }
    return results;
  }

  private readBatchResult(item: Anthropic.Messages.Batches.MessageBatchIndividualResponse): BatchStepResult {
    const r = item.result;
    if (r.type !== "succeeded") return { ok: false, error: r.type === "errored" ? `Batch request failed: ${r.error.error.type}` : `Batch request ${r.type}` };
    const message = r.message;
    const usage = {
      model: message.model,
      input: message.usage.input_tokens ?? 0,
      output: message.usage.output_tokens ?? 0,
      cacheRead: message.usage.cache_read_input_tokens ?? 0,
      cacheWrite: message.usage.cache_creation_input_tokens ?? 0,
    };
    if (message.stop_reason === "refusal") return { ok: false, error: "The model declined this request", usage };
    if (message.stop_reason === "max_tokens") return { ok: false, error: "The model response was cut off", usage };
    // Thinking blocks come first: the answer is the text block.
    const text = message.content.find((b) => b.type === "text")?.text;
    if (!text) return { ok: false, error: "The model returned no answer", usage };
    try {
      // The custom id ends in the step kind (see the pipeline's batch code).
      if (item.custom_id.endsWith("-write")) return { ok: true, kind: "write", output: zodOutputFormat(StoryWire).parse(text), usage };
      return { ok: true, kind: "verify", output: zodOutputFormat(VerificationWire).parse(text), usage };
    } catch {
      return { ok: false, error: "The model returned output that did not match the schema", usage };
    }
  }

  chargeBatch(result: BatchStepResult) {
    const u = result.usage;
    if (!u) return;
    count(this.batchUsage, u.model, { input_tokens: u.input, output_tokens: u.output, cache_read_input_tokens: u.cacheRead, cache_creation_input_tokens: u.cacheWrite });
  }
}

/** Adds one response's tokens to a usage tally, under the model that actually answered. */
function count(tally: ModelUsage, model: string, usage: { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }) {
  const u = (tally[model] ??= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0 });
  u.calls++;
  u.input += usage.input_tokens ?? 0;
  u.output += usage.output_tokens ?? 0;
  u.cacheRead += usage.cache_read_input_tokens ?? 0;
  u.cacheWrite += usage.cache_creation_input_tokens ?? 0;
}
