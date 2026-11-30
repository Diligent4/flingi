/**
 * Where people's pictures come from, best first:
 * 1. Their Google Workspace profile photo, from the company directory. Google
 *    says whether it's a photo they chose or its grey "no photo" silhouette,
 *    and only chosen photos are stored.
 * 2. A photo they uploaded to Slack (Slack says whether it's custom).
 * 3. Their Google picture, from signing in. Google can't tell us whether that's a
 *    real photo or its silhouette, so it only fills a gap.
 * 4. Coloured initials, drawn by <Avatar> when there's no picture.
 *
 * Every writer goes through nextAvatar, so the order the sources are read in
 * never changes the result.
 */

export const AVATAR_SOURCES = ["GOOGLE_DIRECTORY", "SLACK", "GOOGLE_SIGNIN"] as const;
export type AvatarSource = (typeof AVATAR_SOURCES)[number];

/** Higher wins. Change the order here, nowhere else. */
const RANK: Record<AvatarSource, number> = { GOOGLE_DIRECTORY: 3, SLACK: 2, GOOGLE_SIGNIN: 1 };

export interface AvatarState {
  avatarUrl: string | null;
  avatarSource: AvatarSource | null;
}

/** A picture hosted by Slack: a real photo, since only custom Slack images are stored. */
export function isSlackPhoto(url: string | null | undefined) {
  if (!url) return false;
  try {
    const host = new URL(url).hostname;
    return host.endsWith(".slack-edge.com") || host.endsWith(".slack.com") || host === "avatars.slack-edu.com";
  } catch {
    return false;
  }
}

/** Where a stored picture came from. Pictures stored before sources were recorded are told apart by host. */
export function sourceOf(url: string | null | undefined, source: string | null | undefined): AvatarSource | null {
  if (!url) return null;
  if (source && (AVATAR_SOURCES as readonly string[]).includes(source)) return source as AvatarSource;
  return isSlackPhoto(url) ? "SLACK" : "GOOGLE_SIGNIN";
}

/**
 * The picture to keep after a source reports on someone: `url` is their photo there, or null when
 * they have none there (any more). A better or equal source replaces the picture; a source that no
 * longer has one takes back only its own, and the next source to report fills the gap.
 */
export function nextAvatar(current: { avatarUrl: string | null; avatarSource: string | null }, from: AvatarSource, url: string | null | undefined): AvatarState {
  const have = sourceOf(current.avatarUrl, current.avatarSource);
  if (url) return !have || RANK[from] >= RANK[have] ? { avatarUrl: url, avatarSource: from } : { avatarUrl: current.avatarUrl, avatarSource: have };
  if (have === from) return { avatarUrl: null, avatarSource: null };
  return { avatarUrl: current.avatarUrl ?? null, avatarSource: have };
}

/**
 * The picture to keep after a Google sign-in. A sign-in without a picture says nothing about
 * the person's photo (Google leaves it out in some cases), so it never clears one.
 */
export function avatarAfterSignIn(current: { avatarUrl: string | null; avatarSource: string | null }, image: string | null | undefined): AvatarState {
  return image ? nextAvatar(current, "GOOGLE_SIGNIN", image) : { avatarUrl: current.avatarUrl ?? null, avatarSource: sourceOf(current.avatarUrl, current.avatarSource) };
}

/** True when nextAvatar changed something worth writing. */
export function avatarChanged(current: { avatarUrl: string | null; avatarSource: string | null }, next: AvatarState) {
  return current.avatarUrl !== next.avatarUrl || current.avatarSource !== next.avatarSource;
}
