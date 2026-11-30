/**
 * Emoji reactions. This directory is the only place in the application allowed
 * to contain emoji (see eslint.config.mjs). Code-point escapes keep the source
 * readable in any editor.
 *
 * People can react with any emoji. The short row shown first adapts to each
 * person: the emoji they use most (and most recently) come first, topped up
 * with these defaults.
 */
export const DEFAULT_REACTIONS = [
  { emoji: "\u{1F44D}", label: "Thumbs up" },
  { emoji: "\u{2764}\u{FE0F}", label: "Heart" },
  { emoji: "\u{1F389}", label: "Celebrate" },
  { emoji: "\u{1F4A1}", label: "Insightful" },
  { emoji: "\u{1F440}", label: "Looking" },
  { emoji: "\u{1F64F}", label: "Thanks" },
] as const;

/** How many emoji the quick row shows before the "more" button. */
export const QUICK_REACTION_COUNT = 6;

/** Longest emoji sequence accepted, in UTF-16 code units. Family and couple sequences with skin tones fit comfortably. */
export const MAX_REACTION_LENGTH = 40;

const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

/** Starts like an emoji: a pictograph, a flag letter or a keycap. */
const EMOJI_START = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[#*0-9]\u{FE0F}?\u{20E3})/u;
/** Contains only characters that can appear inside an emoji sequence. */
const EMOJI_ONLY = /^[\p{Extended_Pictographic}\p{Emoji_Component}\p{Emoji_Modifier}\p{Regional_Indicator}\u{200D}\u{FE0F}\u{20E3}\u{E0020}-\u{E007F}]+$/u;

/**
 * True for exactly one emoji, including skin tones, ZWJ sequences (families,
 * professions), flags and keycaps. Text, several emoji and markup are rejected.
 * Deliberately structural rather than tied to one Unicode version, so emoji
 * newer than the server's ICU data are still accepted.
 */
export function isSingleEmoji(value: string): boolean {
  if (!value || value.length > MAX_REACTION_LENGTH) return false;
  if (!EMOJI_START.test(value) || !EMOJI_ONLY.test(value)) return false;
  return !segmenter || [...segmenter.segment(value)].length === 1;
}

export function reactionLabel(emoji: string): string {
  return DEFAULT_REACTIONS.find((r) => r.emoji === emoji)?.label ?? `React with ${emoji}`;
}

/** One emoji from a person's reaction history. */
export interface ReactionUse {
  emoji: string;
  count: number;
  /** Epoch milliseconds of the most recent use. */
  lastUsed: number;
}

/**
 * The quick row for one person: their most used emoji first (ties go to the
 * most recently used), then the defaults they haven't already got.
 */
export function rankQuickReactions(history: ReactionUse[], size = QUICK_REACTION_COUNT): string[] {
  const used = [...history]
    .filter((h) => h.count > 0 && isSingleEmoji(h.emoji))
    .sort((a, b) => b.count - a.count || b.lastUsed - a.lastUsed)
    .map((h) => h.emoji);
  const out: string[] = [];
  for (const emoji of [...used, ...DEFAULT_REACTIONS.map((r) => r.emoji)]) {
    if (out.length >= size) break;
    if (!out.includes(emoji)) out.push(emoji);
  }
  return out;
}

/** Records one more use of an emoji, for updating the quick row without a round trip. */
export function recordReactionUse(history: ReactionUse[], emoji: string, now = Date.now()): ReactionUse[] {
  const existing = history.find((h) => h.emoji === emoji);
  if (existing) return history.map((h) => (h.emoji === emoji ? { ...h, count: h.count + 1, lastUsed: now } : h));
  return [...history, { emoji, count: 1, lastUsed: now }];
}
