/**
 * The bell links to /p/<post>#comment-<id>. When the viewer is already on that post, following the link only
 * changes the hash, which Next.js does without a hashchange event. The bell announces it with this event so the
 * post's comments can scroll to the reply (loading it first if it arrived after the page did). The comment id
 * travels with the event, since the router may not have updated the address yet.
 */
export const LINKED_COMMENT_EVENT = "flingi:linked-comment";

export function announceLinkedComment(commentId: string) {
  setTimeout(() => window.dispatchEvent(new CustomEvent(LINKED_COMMENT_EVENT, { detail: { commentId } })), 50);
}

/** The comment a link points at: from the event when there is one, otherwise from the address. */
export function linkedCommentId(e?: Event): string | null {
  const fromEvent = e instanceof CustomEvent ? (e.detail as { commentId?: string } | null)?.commentId : undefined;
  return fromEvent ?? window.location.hash.match(/^#comment-(.+)$/)?.[1] ?? null;
}
