"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Check, ChevronLeft, ChevronRight, Send, X } from "lucide-react";
import { Avatar } from "@/components/avatar";
import { SourceIcon } from "@/components/source-icon";
import { RelativeTime } from "@/components/time";
import { Visual } from "@/components/visuals/visual";
import { useQuickReactions } from "@/components/reactions/reaction-history";
import { addCommentAction, toggleReactionAction } from "@/app/actions";
import { markSeenNow } from "@/components/feed/seen";
import type { PostDTO } from "@/lib/dto";
import { cn } from "@/lib/utils";
import { MentionText } from "@/components/mentions/mention-text";

/**
 * Stories: the last few days, one post at a time, full screen. A row of
 * circles at the top of the feed, one per person or source. Circles with
 * something unread come first, in colour; ones you've been through stay, with
 * a quiet grey ring, so you can go back to them. Tapping one plays from its
 * first unread post and carries on into the next circle. Tap to advance;
 * there's no timer, because these are posts to read.
 */

interface Group {
  key: string;
  label: string;
  post: PostDTO; // the first post, for the circle's picture
  posts: PostDTO[];
}

/** One circle per author (or source, for system posts). Newest first; each plays oldest to newest. */
function groupPosts(posts: PostDTO[]): Group[] {
  const groups = new Map<string, Group>();
  for (const p of posts) {
    const key = p.author ? `person:${p.author.id}` : `source:${p.sourceLabel}`;
    const label = p.author ? p.author.name.split(" ")[0] : p.sourceLabel;
    const g = groups.get(key) ?? { key, label, post: p, posts: [] };
    g.posts.push(p);
    groups.set(key, g);
  }
  const newest = (g: Group) => Math.max(...g.posts.map((p) => Date.parse(p.publishedAt)));
  return [...groups.values()]
    .map((g) => ({ ...g, posts: [...g.posts].sort((a, b) => a.publishedAt.localeCompare(b.publishedAt)) }))
    .sort((a, b) => newest(b) - newest(a));
}

function GroupPicture({ group, size }: { group: Group; size: number }) {
  if (group.post.author) return <Avatar person={group.post.author} size={size} />;
  return (
    <span className="inline-flex items-center justify-center rounded-full bg-sheet text-ink" style={{ width: size, height: size }}>
      <SourceIcon provider={group.post.evidence[0]?.provider ?? "MANUAL"} className="size-[42%]" />
    </span>
  );
}

export function StoryTray({ posts }: { posts: PostDTO[] }) {
  const [watched, setWatched] = useState<Set<string>>(new Set());
  const isUnread = useCallback((p: PostDTO) => !p.seen && !watched.has(p.id), [watched]);
  // Unread circles first, then the ones already watched. Ordered once per list of posts,
  // so circles don't jump around while you watch; the next refresh reorders them.
  const groups = useMemo(() => {
    const all = groupPosts(posts);
    const unread = (g: Group) => g.posts.some((p) => !p.seen);
    return [...all.filter(unread), ...all.filter((g) => !unread(g))];
  }, [posts]);
  const [open, setOpen] = useState<number | null>(null);
  const router = useRouter();
  const changed = useRef(false);
  const onSeen = useCallback((id: string) => {
    changed.current = true;
    setWatched((w) => (w.has(id) ? w : new Set(w).add(id)));
  }, []);
  const onChanged = useCallback(() => {
    changed.current = true;
  }, []);

  if (groups.length === 0) return null;

  return (
    <>
      <div className="-mx-4 mb-8 overflow-x-auto px-4 sm:mx-0 sm:px-0" aria-label="Stories">
        <ul className="flex gap-4 pb-1">
          {groups.map((g, i) => {
            const unread = g.posts.filter(isUnread).length;
            return (
              <li key={g.key} className="shrink-0">
                <button
                  type="button"
                  onClick={() => setOpen(i)}
                  className="press flex w-[68px] flex-col items-center gap-1.5"
                  aria-label={unread > 0 ? `${g.label}: ${unread} new` : `${g.label}: watched`}
                >
                  {/* Unread: a full colour ring. Watched: a thin grey one, and the picture slightly faded, like Instagram. */}
                  <span
                    className={cn(
                      "relative rounded-full transition-[padding,background] duration-300",
                      unread > 0 ? "bg-[conic-gradient(var(--sun),var(--pink),var(--indigo),var(--sky),var(--sun))] p-[3px]" : "bg-ink/20 p-[1.5px]",
                    )}
                  >
                    <span className={cn("block rounded-full bg-paper", unread > 0 ? "p-[2px]" : "p-[3.5px]")}>
                      <span className={cn("block transition-opacity duration-300", unread === 0 && "opacity-75")}>
                        <GroupPicture group={g} size={56} />
                      </span>
                    </span>
                    {unread > 1 && (
                      <span className="absolute -right-0.5 -bottom-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full border-2 border-paper bg-ink px-1 text-[11px] font-semibold text-sheet tabular-nums">
                        {unread}
                      </span>
                    )}
                  </span>
                  <span className={cn("w-full truncate text-center text-[12.5px] font-medium", unread > 0 ? "text-ink" : "text-ink/45")}>{g.label}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
      {open !== null && (
        <StoryViewer
          groups={groups}
          startGroup={open}
          startPost={Math.max(0, groups[open].posts.findIndex(isUnread))}
          onSeen={onSeen}
          onChanged={onChanged}
          onClose={() => {
            setOpen(null);
            // Watched posts leave "New"; reactions and replies show in the list.
            if (changed.current) router.refresh();
            changed.current = false;
          }}
        />
      )}
    </>
  );
}

type Position = { g: number; p: number } | "end";

function StoryViewer({
  groups,
  startGroup,
  startPost,
  onSeen,
  onChanged,
  onClose,
}: {
  groups: Group[];
  startGroup: number;
  /** Where to start in that circle: its first unread post. */
  startPost: number;
  onSeen: (postId: string) => void;
  onChanged: () => void;
  onClose: () => void;
}) {
  const [pos, setPos] = useState<Position>({ g: startGroup, p: startPost });
  const [mineByPost, setMineByPost] = useState<MineByPost>({});
  const router = useRouter();
  const group = pos === "end" ? null : groups[pos.g];
  const post = pos === "end" ? null : group!.posts[pos.p];

  const next = useCallback(() => {
    setPos((cur) => {
      if (cur === "end") return cur;
      if (cur.p + 1 < groups[cur.g].posts.length) return { g: cur.g, p: cur.p + 1 };
      if (cur.g + 1 < groups.length) return { g: cur.g + 1, p: 0 };
      return "end";
    });
  }, [groups]);
  const prev = useCallback(() => {
    setPos((cur) => {
      if (cur === "end") return { g: groups.length - 1, p: groups[groups.length - 1].posts.length - 1 };
      if (cur.p > 0) return { g: cur.g, p: cur.p - 1 };
      if (cur.g > 0) return { g: cur.g - 1, p: groups[cur.g - 1].posts.length - 1 };
      return cur;
    });
  }, [groups]);

  // Showing a story is seeing the post. Rewatching one already read records nothing,
  // so replies it has since had still show as new in the feed.
  useEffect(() => {
    if (!post) return;
    onSeen(post.id);
    if (!post.seen) markSeenNow(post.id);
  }, [post, onSeen]);

  // Keyboard, and no page scrolling behind the viewer.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      if (e.key === "ArrowRight" || e.key === " ") next();
      else if (e.key === "ArrowLeft") prev();
      else if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [next, prev, onClose]);

  // Tap left or right to move; swipe down to close, up to open the full post.
  const start = useRef<{ x: number; y: number; t: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest("[data-story-controls]")) return;
    start.current = { x: e.clientX, y: e.clientY, t: Date.now() };
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const s = start.current;
    start.current = null;
    if (!s) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (Math.abs(dy) > 70 && Math.abs(dy) > Math.abs(dx)) {
      if (dy > 0) onClose();
      else if (post) router.push(`/p/${post.id}`);
      return;
    }
    if (Math.abs(dx) > 60) return dx < 0 ? next() : prev();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    if (e.clientX - rect.left < rect.width * 0.3) prev();
    else next();
  };

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="Stories" className="fixed inset-0 z-50 flex items-center justify-center bg-ink/90 sm:p-6">
      <div
        className="relative flex h-dvh w-full min-w-0 touch-none flex-col overflow-hidden bg-paper select-none sm:h-[min(860px,92dvh)] sm:max-w-[440px] sm:rounded-[28px]"
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        onPointerCancel={() => (start.current = null)}
      >
        {post && group ? (
          <>
            <header className="shrink-0 px-4 pt-[max(env(safe-area-inset-top),12px)]">
              <div className="flex gap-1" aria-hidden>
                {group.posts.map((p, i) => (
                  <span key={p.id} className={cn("h-[3px] flex-1 rounded-full", i <= (pos as { p: number }).p ? "bg-ink" : "bg-ink/15")} />
                ))}
              </div>
              <div className="mt-3 flex items-center gap-2.5">
                <GroupPicture group={group} size={34} />
                <div className="min-w-0 flex-1 leading-tight">
                  <div className="truncate text-[15px] font-semibold">{post.author?.name ?? post.sourceLabel}</div>
                  <div className="eyebrow text-[10px] text-ink/50">
                    <RelativeTime iso={post.publishedAt} />
                  </div>
                </div>
                <button data-story-controls type="button" onClick={onClose} aria-label="Close stories" className="press -mr-1 inline-flex size-10 items-center justify-center rounded-full hover:bg-ink/8">
                  <X className="size-6" />
                </button>
              </div>
            </header>

            <article className="flex min-h-0 min-w-0 flex-1 flex-col justify-center gap-[clamp(12px,2.5dvh,20px)] overflow-hidden px-5 py-4">
              <h2 className="text-[clamp(24px,4.4dvh,30px)] leading-[1.08] font-semibold tracking-[-0.035em] text-pretty break-words text-ink">
                <MentionText text={post.headline} mentions={post.mentions} link={false} />
              </h2>
              {post.visual && (
                <div className="pointer-events-none min-h-0 shrink overflow-hidden">
                  <Visual spec={post.visual} compact index={pos === "end" ? 0 : (pos.g + pos.p) % 6} />
                </div>
              )}
              <p className="line-clamp-4 shrink-0 text-[clamp(15px,2.6dvh,17px)] leading-snug text-ink/70">
                <MentionText text={post.summary} mentions={post.mentions} link={false} />
              </p>
            </article>

            {/* Keyed by post: each post starts with its own reactions and an empty reply. */}
            <StoryControls key={post.id} post={post} mineByPost={mineByPost} setMineByPost={setMineByPost} onChanged={onChanged} onOpen={() => router.push(`/p/${post.id}`)} />

            {/* Edge arrows for mouse users; on touch the whole card is the target. */}
            <button data-story-controls type="button" onClick={prev} aria-label="Previous" className="absolute top-1/2 left-2 hidden size-9 -translate-y-1/2 items-center justify-center rounded-full bg-sheet/80 sm:inline-flex">
              <ChevronLeft className="size-5" />
            </button>
            <button data-story-controls type="button" onClick={next} aria-label="Next" className="absolute top-1/2 right-2 hidden size-9 -translate-y-1/2 items-center justify-center rounded-full bg-sheet/80 sm:inline-flex">
              <ChevronRight className="size-5" />
            </button>
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 px-8 text-center">
            <span className="inline-flex size-16 items-center justify-center rounded-full bg-lime">
              <Check className="size-8" strokeWidth={3} />
            </span>
            <p className="text-[28px] font-semibold tracking-[-0.03em]">You&apos;re all caught up</p>
            <p className="text-[16px] text-ink/60">That&apos;s everything new. Older posts are in the feed.</p>
            <button data-story-controls type="button" onClick={onClose} className="d-shape press mt-2 h-11 bg-ink pr-6 pl-5 text-[15px] font-semibold text-sheet">
              Back to the feed
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

/** Quick reactions, a reply box and a way into the full post. Doesn't advance the story. */
/** Your reactions per post while the viewer is open, so going back to a post shows what you did there. */
type MineByPost = Record<string, Set<string>>;

function StoryControls({
  post,
  mineByPost,
  setMineByPost,
  onChanged,
  onOpen,
}: {
  post: PostDTO;
  mineByPost: MineByPost;
  setMineByPost: React.Dispatch<React.SetStateAction<MineByPost>>;
  onChanged: () => void;
  onOpen: () => void;
}) {
  const { quick, recordUse } = useQuickReactions();
  const initial = (p: PostDTO) => new Set(p.reactions.filter((r) => r.mine).map((r) => r.emoji));
  const mine = mineByPost[post.id] ?? initial(post);
  const [pop, setPop] = useState<string | null>(null);
  const [reply, setReply] = useState("");
  const [sent, setSent] = useState(false);
  const [pending, startTransition] = useTransition();

  const react = (emoji: string) => {
    const adding = !mine.has(emoji);
    setMineByPost((all) => {
      const n = new Set(all[post.id] ?? initial(post));
      if (adding) n.add(emoji);
      else n.delete(emoji);
      return { ...all, [post.id]: n };
    });
    if (adding) {
      setPop(emoji);
      setTimeout(() => setPop(null), 700);
    }
    onChanged();
    void toggleReactionAction(post.id, emoji).then((res) => {
      if (res.ok && res.data === "added") recordUse(emoji);
    });
  };

  return (
    <footer data-story-controls className="relative shrink-0 border-t-2 border-ink/10 bg-paper px-4 pt-3 pb-[max(env(safe-area-inset-bottom),12px)]">
      {pop && <span aria-hidden className="pointer-events-none absolute -top-16 left-1/2 -translate-x-1/2 animate-in text-[56px] duration-300 zoom-in-50 fade-in">{pop}</span>}
      <div className="flex items-center justify-between gap-1">
        {quick.map((emoji) => (
          <button
            key={emoji}
            type="button"
            onClick={() => react(emoji)}
            aria-pressed={mine.has(emoji)}
            className={cn("inline-flex size-11 items-center justify-center rounded-full text-[24px] transition-transform active:scale-125", mine.has(emoji) && "bg-indigo/15")}
          >
            {emoji}
          </button>
        ))}
      </div>
      <form
        className="mt-2 flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const body = reply.trim();
          if (!body) return;
          startTransition(async () => {
            const res = await addCommentAction(post.id, body);
            if (res.ok) {
              setReply("");
              setSent(true);
              onChanged();
              setTimeout(() => setSent(false), 1800);
            }
          });
        }}
      >
        <input
          value={reply}
          onChange={(e) => setReply(e.target.value)}
          placeholder={sent ? "Reply sent" : `Reply to ${post.author?.name.split(" ")[0] ?? "this post"}`}
          aria-label="Reply"
          className="d-shape h-11 min-w-0 flex-1 border-2 border-ink/25 bg-sheet pr-3 pl-4 text-[16px] outline-none focus:border-ink"
        />
        {reply.trim() ? (
          <button type="submit" disabled={pending} aria-label="Send reply" className="press inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-indigo text-white disabled:opacity-50">
            <Send className="size-5" />
          </button>
        ) : (
          <button type="button" onClick={onOpen} className="d-shape press inline-flex h-11 shrink-0 items-center gap-1 border-2 border-ink pr-4 pl-3 text-[14px] font-semibold">
            More <ArrowUpRight className="size-4" />
          </button>
        )}
      </form>
    </footer>
  );
}
