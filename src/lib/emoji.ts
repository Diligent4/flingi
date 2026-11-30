/**
 * Decorative emoji detection, shared by the ESLint rule and the runtime check
 * on AI-generated content.
 *
 * Matches characters that render as emoji by default, text-default pictographs
 * forced into emoji style with VS16, and keycap sequences. Ordinary typography
 * such as arrows, the copyright sign and the trademark sign is allowed.
 */
export const EMOJI_PATTERN =
  /\p{Emoji_Presentation}|\p{Extended_Pictographic}️|[#*0-9]️?⃣|\p{Regional_Indicator}/gu;

export function findEmoji(text: string): string[] {
  return text.match(EMOJI_PATTERN) ?? [];
}

export function containsEmoji(text: string): boolean {
  EMOJI_PATTERN.lastIndex = 0;
  const hit = EMOJI_PATTERN.test(text);
  EMOJI_PATTERN.lastIndex = 0;
  return hit;
}

/** Removes emoji and any zero-width joiners or variation selectors left behind. */
export function stripEmoji(text: string): string {
  return text
    .replace(EMOJI_PATTERN, "")
    .replace(/[‍️]/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ +([.,;:!?])/g, "$1")
    .trim();
}

/** Recursively strips emoji from every string in a JSON-like value. Returns what was removed. */
export function sanitizeDisplayContent<T>(value: T): { value: T; removed: string[] } {
  const removed: string[] = [];
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") {
      const found = findEmoji(v);
      if (found.length) {
        removed.push(...found);
        return stripEmoji(v);
      }
      return v;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    }
    return v;
  };
  return { value: walk(value) as T, removed };
}
