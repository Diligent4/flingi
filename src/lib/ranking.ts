/**
 * Feed order: how much a post is being picked up, weighed against how old it is.
 *
 * heat  = reactions + 2 x replies + 0.25 x views
 * score = (heat + 3) / (hours since its last news + 2) ^ 1.8
 *
 * Replies count double (someone took the time), views a little (seen, not acted on). The +3 is the head start
 * every post gets, so a brand-new post with no reactions yet still ranks well; the age term then lets busy
 * posts fade over a day or two. "Its last news" is when it was published, or for a post that's back because of
 * new replies, the latest of those.
 *
 * So new posts are never buried, anything from the last few hours (PIN_WINDOW) comes before everything older,
 * ranked among themselves by the same score.
 */

const HOUR_MS = 3600 * 1000;
export const PIN_WINDOW_MS = 6 * HOUR_MS;
const HEAD_START = 3;
const GRAVITY = 1.8;

export interface Rankable {
  reactions: number;
  replies: number;
  views: number;
  /** Publication time, or the latest new reply for a post that's back because of replies. */
  at: Date;
}

export function heat(r: Rankable) {
  return r.reactions + 2 * r.replies + 0.25 * r.views;
}

export function score(r: Rankable, now = Date.now()) {
  const hours = Math.max(0, now - r.at.getTime()) / HOUR_MS;
  return (heat(r) + HEAD_START) / Math.pow(hours + 2, GRAVITY);
}

/** Highest first: posts inside the pin window, then everything else, each by score. Ties go to the newer post. */
export function rank<T>(items: T[], get: (item: T) => Rankable, now = Date.now()): T[] {
  const keyed = items.map((item) => {
    const r = get(item);
    return { item, pinned: now - r.at.getTime() < PIN_WINDOW_MS, score: score(r, now), at: r.at.getTime() };
  });
  keyed.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.score - a.score || b.at - a.at);
  return keyed.map((k) => k.item);
}
