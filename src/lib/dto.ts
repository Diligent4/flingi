import type { VisualSpec } from "@/server/ai/schemas";

/** Shapes passed from server components to client components. No private source content. */

export interface PersonDTO {
  id: string;
  name: string;
  title: string | null;
  avatarUrl: string | null;
  avatarHue: number;
}

export interface EvidenceDTO {
  provider: string;
  label: string;
  url: string | null;
  occurredAt: string;
  /** Identical sources shown as one line ("Meeting (Google Calendar)", 3). */
  count: number;
  /** The viewer's own personal record: shown with its real title and link, which only they see. */
  mine: boolean;
}

export interface ReactionGroupDTO {
  emoji: string;
  count: number;
  mine: boolean;
  people: string[];
}

export interface MentionablePersonDTO extends PersonDTO {
  handle: string;
}

/** A pending "they worked on this too". */
export interface CreditDTO {
  id: string;
  person: PersonDTO;
  suggestedBy: PersonDTO;
}

export interface CommentDTO {
  id: string;
  author: PersonDTO;
  body: string;
  createdAt: string;
  editedAt: string | null;
  mine: boolean;
  /** People @mentioned in the body, as resolved when it was written. Only these render as mentions. */
  mentions: MentionablePersonDTO[];
  reactions: ReactionGroupDTO[];
}

interface NotificationBase {
  /** Stable for the same activity, for React keys. */
  key: string;
  post: { id: string; headline: string };
  /** Newest activity in this notification. */
  at: string;
  unread: boolean;
}

/** Reactions to one of the viewer's posts, grouped per post. People are newest first. */
export interface ReactionNotificationDTO extends NotificationBase {
  kind: "reactions";
  people: PersonDTO[];
  emojis: string[];
}

/** Reactions to one of the viewer's replies, grouped per reply. */
export interface CommentReactionNotificationDTO extends NotificationBase {
  kind: "comment_reactions";
  people: PersonDTO[];
  emojis: string[];
  commentId: string;
  excerpt: string;
}

/** A reply on one of the viewer's posts, or a comment anywhere that @mentions them. */
export interface CommentNotificationDTO extends NotificationBase {
  kind: "reply" | "mention";
  actor: PersonDTO;
  commentId: string;
  excerpt: string;
}

/** A published post that @mentions the viewer. A post Flingi wrote on its own has no author. */
export interface PostMentionNotificationDTO extends NotificationBase {
  kind: "post_mention";
  actor: PersonDTO | null;
  sourceLabel: string;
}

/** Someone suggested crediting a person on the viewer's post (credit_request), or the viewer was credited (credited). */
export interface CreditNotificationDTO extends NotificationBase {
  kind: "credit_request" | "credited";
  /** Who suggested it (credit_request) or who confirmed it (credited). */
  actor: PersonDTO;
  person: PersonDTO;
}

export type NotificationDTO = ReactionNotificationDTO | CommentReactionNotificationDTO | CommentNotificationDTO | PostMentionNotificationDTO | CreditNotificationDTO;

export interface PostDTO {
  id: string;
  origin: string;
  author: PersonDTO | null;
  sourceLabel: string;
  contributors: PersonDTO[];
  headline: string;
  summary: string;
  body: string;
  whyItMatters: string | null;
  visual: VisualSpec | null;
  topics: string[];
  publishedAt: string;
  isDemo: boolean;
  evidence: EvidenceDTO[];
  reactions: ReactionGroupDTO[];
  commentCount: number;
  /** How many people have seen it, not counting its author. Never who. */
  viewCount: number;
  /** People its text @mentions. Only these render as mentions. */
  mentions: MentionablePersonDTO[];
  /** Pending credit suggestions this viewer should see: all of them if they confirm credit here, else their own. */
  credits: CreditDTO[];
  /** The viewer confirms credit on this post (its author, its reviewer, or an administrator). */
  canDecideCredit: boolean;
  /** Out of the feed: hidden by an administrator or unshared by its owner. Only they ever receive it. */
  hidden: boolean;
  /** Taken down by its owner (unshared) rather than hidden by an administrator. */
  unshared: boolean;
  /** The viewer owns this post (its author, or its reviewer for a post Flingi wrote) and can unshare it. */
  canUnshare: boolean;
  /** The viewer has seen this post (or it is old enough to be archive). */
  seen: boolean;
  /** Replies from others since the viewer last saw it. */
  newReplies: number;
}

export interface SuggestionDTO {
  id: string;
  status: "SCHEDULED" | "NEEDS_APPROVAL" | "PUBLISHED" | "PRIVATE" | "REJECTED";
  origin: string;
  revision: number;
  headline: string;
  summary: string;
  body: string;
  whyItMatters: string | null;
  visual: VisualSpec | null;
  topics: string[];
  sourceLabel: string;
  publishAt: string | null;
  approvalReason: string | null;
  sensitivity: string;
  evidence: EvidenceDTO[];
  postId: string | null;
  /** The shared post is out of the feed again: "unshared" by its owner (who can share it again), or "hidden" by an administrator. */
  postOut: "unshared" | "hidden" | null;
  /** People its text @mentions, as of now (drafts can be edited). */
  mentions: MentionablePersonDTO[];
  createdAt: string;
  isDemo: boolean;
}
