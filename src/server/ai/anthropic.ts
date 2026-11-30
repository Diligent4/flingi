import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";
import type { ModelEvent, StoryModel, StoryRequest } from "./model";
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

/** Estimated cost of one model's usage, in USD, unrounded. */
export function modelCostUsd(model: string, u: ModelUsage[string]): number {
  const p = PRICES[model] ?? PRICES["claude-opus-5-5"];
  return (u.input * p.input + u.cacheWrite * p.input * 1.25 + u.cacheRead * p.cacheRead + u.output * p.output) / 1_000_000;
}

export function estimateCostUsd(usage: ModelUsage): number {
  const total = Object.entries(usage).reduce((sum, [model, u]) => sum + modelCostUsd(model, u), 0);
  return Math.round(total * 100) / 100;
}

export class AnthropicStoryModel implements StoryModel {
  readonly name: string;
  private client: Anthropic;
  private tiers: ModelTiers;
  readonly usage: ModelUsage = {};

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
  private async structured<T extends z.ZodType>(
    model: string,
    schema: T,
    system: string,
    user: string | UserBlock[],
    effort: Effort,
  ): Promise<z.infer<T>> {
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
    const served = response.model || model;
    const u = (this.usage[served] ??= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0 });
    u.calls++;
    u.input += response.usage.input_tokens ?? 0;
    u.output += response.usage.output_tokens ?? 0;
    u.cacheRead += response.usage.cache_read_input_tokens ?? 0;
    u.cacheWrite += response.usage.cache_creation_input_tokens ?? 0;
    if (response.stop_reason === "refusal") throw new ModelUnavailableError("The model declined this request");
    if (response.stop_reason === "max_tokens") throw new ModelUnavailableError("The model response was cut off");
    if (!response.parsed_output) throw new ModelUnavailableError("The model returned output that did not match the schema");
    return response.parsed_output as z.infer<T>;
  }

  assessRelevance(events: ModelEvent[]) {
    return this.structured(
      this.tiers.read,
      RelevanceWire,
      RELEVANCE_SYSTEM,
      `Assess each record. Return one assessment per record id.\n\n${renderEvents(events, 4000)}`,
      "low",
    );
  }

  clusterEvents(events: ModelEvent[]) {
    return this.structured(
      this.tiers.check,
      ClusterWire,
      CLUSTER_SYSTEM,
      `Group these records into stories.\n\n${renderEvents(events, 2500)}`,
      "medium",
    );
  }

  groupThemes(events: ModelEvent[], now: Date) {
    return this.structured(
      this.tiers.check,
      ThemeWire,
      THEME_SYSTEM,
      `Today is ${now.toISOString().slice(0, 10)}. Group these email threads into themes.\n\n${renderEvents(events, 2500)}`,
      "medium",
    );
  }

  writeStory(req: StoryRequest) {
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
    return this.structured(
      this.tiers.write,
      StoryWire,
      storySystem(req.voice ?? DEFAULT_VOICE),
      [{ text: `Write the post.\n\n${parts.join("\n\n")}`, cache: true }, { text: feedback }],
      "medium",
    );
  }

  verifyStory(events: ModelEvent[], story: z.infer<typeof StoryWire>, voice?: Voice, rules?: string[]) {
    const draft = JSON.stringify({
      headline: story.headline,
      summary: story.summary,
      body: story.body,
      whyItMatters: story.whyItMatters,
      visual: story.visual,
    });
    return this.structured(
      this.tiers.check,
      VerificationWire,
      verifySystem(voice ?? DEFAULT_VOICE),
      // Rules and records first, cached: the second check after a rewrite differs only in the draft.
      [
        {
          text: `${rules?.length ? `<rules>\nThe draft must also follow these rules. Report any statement that breaks one as unsupported, with the rule as the problem:\n${rules.map((r) => `- ${r}`).join("\n")}\n</rules>\n\n` : ""}${renderEvents(events)}`,
          cache: true,
        },
        { text: `<draft>\n${draft}\n</draft>` },
      ],
      "medium",
    );
  }
}
