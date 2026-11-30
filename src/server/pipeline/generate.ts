import type { ModelEvent, RelatedPost, StoryModel, StoryRequest } from "@/server/ai/model";
import { VisualSpec, type StoryOutput, type VerificationOutput } from "@/server/ai/schemas";
import { sanitizeDisplayContent } from "@/lib/emoji";
import { sensitiveRuleFlags } from "@/lib/policy";
import { blockedTerms, detailInstruction, mentionsBlocked, type Detail } from "@/server/rules";
import type { Voice } from "@/server/voice";
import { plainMentions, settleMentions } from "@/lib/mentions";

export interface ValidatedStory {
  headline: string;
  summary: string;
  body: string;
  whyItMatters: string | null;
  topics: string[];
  visual: VisualSpec | null;
  relevance: number;
  grounding: number;
  sensitivity: "LOW" | "MEDIUM" | "HIGH";
  sensitivityNotes: string[];
  ruleFlags: string[];
  redundantWithPostId: string | null;
  validationNotes: string[];
}

const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);
const norm = (s: string) => s.toLowerCase().replace(/[\s ]+/g, " ").trim();

/** Numbers like "38", "2.5", "1,200", "40%" appearing in text. */
function numbersIn(s: string): string[] {
  return (s.match(/\d[\d,.]*/g) ?? []).map((n) => n.replace(/[,]/g, "").replace(/\.$/, ""));
}

/**
 * Converts the model's flat visual into the strict spec and checks it against
 * the evidence. Returns null (plain post) whenever anything doesn't hold up.
 */
export function validateVisual(raw: StoryOutput["visual"], events: ModelEvent[], notes: string[]): VisualSpec | null {
  if (!raw || raw.type === "none") return null;
  const pick: Record<string, unknown> = { type: raw.type, title: raw.title || undefined };
  if (raw.type === "before_after") Object.assign(pick, { before: raw.before, after: raw.after });
  if (raw.type === "flow") pick.steps = raw.steps;
  if (raw.type === "timeline") pick.events = raw.events;
  if (raw.type === "metric") pick.metrics = raw.metrics;
  if (raw.type === "system") Object.assign(pick, { nodes: raw.nodes, edges: raw.edges });
  if (raw.type === "explainer") pick.items = raw.items;

  const parsed = VisualSpec.safeParse(pick);
  if (!parsed.success) {
    notes.push(`Visual dropped: invalid ${raw.type} specification`);
    return null;
  }
  const spec = parsed.data;
  const evidenceText = norm(events.map((e) => `${e.title}\n${e.body}`).join("\n"));

  if (spec.type === "metric") {
    for (const m of spec.metrics) {
      if (!evidenceText.includes(norm(m.quote))) {
        notes.push(`Visual dropped: metric quote not found in evidence ("${m.quote.slice(0, 60)}")`);
        return null;
      }
      const quoteNumbers = new Set(numbersIn(m.quote));
      for (const v of [m.before, m.after, m.value]) {
        if (!v) continue;
        for (const n of numbersIn(v)) {
          if (!quoteNumbers.has(n)) {
            notes.push(`Visual dropped: number ${n} is not stated in the evidence`);
            return null;
          }
        }
      }
    }
  }
  if (spec.type === "system") {
    const ids = new Set(spec.nodes.map((n) => n.id));
    if (spec.edges.some((e) => !ids.has(e.from) || !ids.has(e.to))) {
      notes.push("Visual dropped: diagram references unknown components");
      return null;
    }
  }
  if (spec.type === "timeline") {
    // Every timeline date must correspond to a record date or be written in the evidence.
    const recordDates = events.map((e) => e.occurredAt.slice(0, 10));
    for (const ev of spec.events) {
      const d = Date.parse(ev.date);
      const iso = Number.isNaN(d) ? null : new Date(d).toISOString().slice(0, 10);
      if (!(iso && recordDates.includes(iso)) && !evidenceText.includes(norm(ev.date))) {
        notes.push(`Visual dropped: timeline date "${ev.date}" is not in the evidence`);
        return null;
      }
    }
  }
  return spec;
}

/** Keeps feed text short: an over-long summary is cut to its first sentence. */
export function firstSentenceIfLong(text: string, max: number): string {
  if (text.length <= max) return text;
  const first = text.match(/^.+?[.!?](\s|$)/)?.[0]?.trim();
  return first && first.length <= max * 1.2 ? first : text;
}

/** Normalises details into at most five "- " bullets. Prose paragraphs become one bullet each. */
export function toBullets(body: string): string {
  const lines = body
    .split(/\n+/)
    .map((l) => l.trim().replace(/^[-*\u2022]\s*/, ""))
    .filter(Boolean);
  return lines
    .slice(0, 5)
    .map((l) => `- ${l}`)
    .join("\n");
}

/** Stage 5 validation: schema, evidence ids, emoji, visual grounding and deterministic sensitivity rules. */
export function validateStory(story: StoryOutput, events: ModelEvent[], verifierGrounding: number, privateSourceText: string[]): ValidatedStory {
  const notes: string[] = [];
  const ids = new Set(events.map((e) => e.id));

  let grounding = Math.min(clamp01(story.grounding), clamp01(verifierGrounding));
  const unsupportedClaims = story.claims.filter((c) => c.evidenceIds.filter((id) => ids.has(id)).length === 0);
  if (unsupportedClaims.length > 0) {
    notes.push(`${unsupportedClaims.length} statement(s) cited no valid evidence`);
    grounding = Math.min(grounding, 0.6);
  }
  if (story.claims.length === 0) {
    notes.push("Draft cited no evidence");
    grounding = Math.min(grounding, 0.5);
  }

  const visual = validateVisual(story.visual, events, notes);

  const display = {
    headline: story.headline.trim().slice(0, 100),
    summary: firstSentenceIfLong(story.summary.trim(), 180),
    body: toBullets(story.body),
    whyItMatters: firstSentenceIfLong(story.whyItMatters.trim(), 140) || null,
    topics: story.topics.map((t) => t.trim()).filter(Boolean).slice(0, 4),
    visual,
  };
  const { value: clean, removed } = sanitizeDisplayContent(display);
  if (removed.length) notes.push(`Removed ${removed.length} emoji from generated text`);

  const generatedText = [clean.headline, clean.summary, clean.body, clean.whyItMatters ?? "", JSON.stringify(clean.visual ?? {})];
  const ruleFlags = [...new Set([...sensitiveRuleFlags(generatedText), ...sensitiveRuleFlags(privateSourceText)])];

  return {
    ...clean,
    relevance: clamp01(story.relevance),
    grounding,
    sensitivity: story.sensitivity.level,
    sensitivityNotes: story.sensitivity.reasons,
    ruleFlags,
    redundantWithPostId: story.redundantWithPostId || null,
    validationNotes: notes,
  };
}

/** Who a story may @mention: the people in its records (allowed), and everyone in the workspace by handle (known). */
export interface StoryPeople {
  allowed: Set<string>;
  known: Map<string, { name: string }>;
}

/**
 * Generated text may only @mention people its records name; anyone else becomes a plain name. Visuals never
 * carry mentions (they render as plain text), so handles there become names.
 */
export function applyMentionRules(story: Pick<ValidatedStory, "headline" | "summary" | "body" | "whyItMatters" | "visual">, people: StoryPeople) {
  const settle = (t: string) => settleMentions(t, people.allowed, people.known);
  story.headline = settle(story.headline);
  story.summary = settle(story.summary);
  story.body = settle(story.body);
  story.whyItMatters = story.whyItMatters === null ? null : settle(story.whyItMatters);
  if (story.visual) story.visual = mapStrings(story.visual, (t) => plainMentions(t, people.known));
}

function mapStrings<T>(value: T, fn: (s: string) => string): T {
  if (typeof value === "string") return fn(value) as T;
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, fn)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, fn)])) as T;
  return value;
}

/**
 * Writes a story, has it fact-checked, and if the checker finds unsupported
 * statements, rewrites once with that feedback before validating.
 */
export async function generateStory(
  model: StoryModel,
  events: ModelEvent[],
  relatedPosts: RelatedPost[],
  privateSourceText: string[],
  intent?: string,
  voice?: Voice,
  extra: { theme?: string; rules?: string[]; detail?: Detail; people?: StoryPeople } = {},
): Promise<ValidatedStory> {
  const req = storyRequest(events, relatedPosts, intent, voice, extra);
  const story = await model.writeStory(req);
  const check = await model.verifyStory(events, story, voice, req.rules);
  return completeStory(model, events, relatedPosts, privateSourceText, intent, voice, extra, story, check);
}

/** What the writer is asked for, from the same inputs as generateStory. */
export function storyRequest(
  events: ModelEvent[],
  relatedPosts: RelatedPost[],
  intent?: string,
  voice?: Voice,
  extra: { theme?: string; rules?: string[]; detail?: Detail } = {},
): StoryRequest {
  const { theme, rules = [] } = extra;
  const detail = extra.detail ? detailInstruction(extra.detail) : undefined;
  return { events, relatedPosts, intent, voice, theme, rules, detail };
}

/**
 * The rest of generateStory once a draft and its fact-check are in, wherever they came from:
 * rewrites once if the check found unsupported statements, then validates.
 */
export async function completeStory(
  model: StoryModel,
  events: ModelEvent[],
  relatedPosts: RelatedPost[],
  privateSourceText: string[],
  intent: string | undefined,
  voice: Voice | undefined,
  extra: { theme?: string; rules?: string[]; detail?: Detail; people?: StoryPeople },
  draft: StoryOutput,
  firstCheck: VerificationOutput,
): Promise<ValidatedStory> {
  const { theme, rules = [] } = extra;
  const detail = extra.detail ? detailInstruction(extra.detail) : undefined;
  let story = draft;
  let check = firstCheck;
  if (check.unsupported.length > 0) {
    story = await model.writeStory({
      events,
      relatedPosts,
      intent,
      voice,
      theme,
      rules,
      detail,
      feedback: check.unsupported.map((u) => `${u.statement} (${u.problem})`),
    });
    check = await model.verifyStory(events, story, voice, rules);
  }
  const validated = validateStory(story, events, check.grounding, privateSourceText);
  if (extra.people) applyMentionRules(validated, extra.people);
  // A rule that names something never to mention is enforced here, not left to the model.
  // Checked with @handles as names too, so "never mention Dana Levi" catches "@dana.levi".
  const texts = [validated.headline, validated.summary, validated.body, validated.whyItMatters ?? "", JSON.stringify(validated.visual ?? {})];
  const blocked = mentionsBlocked(extra.people ? [...texts, ...texts.map((t) => plainMentions(t, extra.people!.known))] : texts, blockedTerms(rules));
  if (blocked.length) {
    validated.ruleFlags = [...new Set([...validated.ruleFlags, "breaks a rule"])];
    validated.validationNotes.push(`Mentions ${blocked.join(", ")}, which a rule says never to mention`);
  }
  if (check.unsupported.length > 0) {
    validated.grounding = Math.min(validated.grounding, 0.6);
    validated.validationNotes.push(`Fact-check still flagged ${check.unsupported.length} statement(s)`);
  }
  return validated;
}

