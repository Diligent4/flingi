/**
 * @handles and @mentions, shared by the server (resolving who was mentioned) and the browser (autocomplete and
 * rendering). A handle is the local part of a person's email, so "dana.levi@acme.com" is @dana.levi. Handles are
 * worked out from the people in the workspace rather than stored, so creating or signing in a person can never
 * fail on a clash: when two people share a local part (a workspace can own several domains), whoever joined first
 * keeps the bare handle and the others get a number (@dana, @dana2).
 */

const HANDLE_CHARS = /[^a-z0-9._-]+/g;

/** The handle a person would get on their own, before clashes. */
export function baseHandle(email: string): string {
  const local = email.split("@")[0]?.toLowerCase().split("+")[0] ?? "";
  const clean = local.replace(HANDLE_CHARS, "").replace(/^[._-]+|[._-]+$/g, "");
  return clean || "person";
}

/** Handles for everyone in a workspace, by user id. Deterministic: the earliest to join keeps the bare handle. */
export function assignHandles(people: { id: string; email: string; createdAt: Date }[]): Map<string, string> {
  const ordered = [...people].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
  const taken = new Set<string>();
  const handles = new Map<string, string>();
  for (const p of ordered) {
    const base = baseHandle(p.email);
    let handle = base;
    for (let n = 2; taken.has(handle); n++) handle = `${base}${n}`;
    taken.add(handle);
    handles.set(p.id, handle);
  }
  return handles;
}

/**
 * "@handle" in text: an @ that doesn't follow a letter, digit or another @ (so emails don't count), then handle
 * characters. Trailing dots and dashes are sentence punctuation ("thanks @dana."), not part of the handle.
 */
const MENTION = /(^|[^\p{L}\p{N}@._-])@([a-z0-9][a-z0-9._-]*)/giu;

export interface MentionMatch {
  handle: string;
  /** Where the "@" is. */
  start: number;
  /** Just past the handle. */
  end: number;
}

export function findMentions(text: string): MentionMatch[] {
  const out: MentionMatch[] = [];
  for (const m of text.matchAll(MENTION)) {
    const raw = m[2].replace(/[._-]+$/, "");
    if (!raw) continue;
    const start = m.index! + m[1].length;
    out.push({ handle: raw.toLowerCase(), start, end: start + 1 + raw.length });
  }
  return out;
}

/** Text split into plain runs and mentions of known handles, for rendering. Unknown handles stay plain text. */
export function splitMentions<T>(text: string, known: Map<string, T>): ({ text: string } | { text: string; mention: T })[] {
  const parts: ({ text: string } | { text: string; mention: T })[] = [];
  let at = 0;
  for (const m of findMentions(text)) {
    const who = known.get(m.handle);
    if (!who) continue;
    if (m.start > at) parts.push({ text: text.slice(at, m.start) });
    parts.push({ text: text.slice(m.start, m.end), mention: who });
    at = m.end;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}

/**
 * The handle being typed at the caret, for autocomplete: "@da|" gives { query: "da", start }. Null when the caret
 * isn't in a mention.
 */
export function mentionAtCaret(text: string, caret: number): { query: string; start: number } | null {
  const before = text.slice(0, caret);
  const m = /(^|[^\p{L}\p{N}@._-])@([a-z0-9._-]*)$/iu.exec(before);
  if (!m) return null;
  return { query: m[2].toLowerCase(), start: m.index + m[1].length };
}

/** Text with known @handles swapped for names, for places that show plain text (a headline in a list, alt text). */
export function plainMentions(text: string, known: Map<string, { name: string }>): string {
  return splitMentions(text, known)
    .map((part) => ("mention" in part ? part.mention.name : part.text))
    .join("");
}

/**
 * Keeps the writer honest about who it @mentions. Handles in `allowed` (the people in the story's records) stay
 * as mentions; anyone else in the workspace it @mentions is written as their name. Anything else that looks like
 * a handle ("@vercel/queue") is left alone: it matches nobody, so it can't notify or render as a mention.
 */
export function settleMentions(text: string, allowed: Set<string>, known: Map<string, { name: string }>): string {
  let out = "";
  let at = 0;
  for (const m of findMentions(text)) {
    const who = known.get(m.handle);
    if (allowed.has(m.handle) || !who) continue;
    out += text.slice(at, m.start) + who.name;
    at = m.end;
  }
  return out + text.slice(at);
}
