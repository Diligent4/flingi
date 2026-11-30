"use client";

import { useEffect, useOptimistic, useRef, useState, useTransition } from "react";
import { LINKED_COMMENT_EVENT, linkedCommentId } from "./linked-comment";
import { Pencil, Plus, SmilePlus, Trash2 } from "lucide-react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { applyToggle, useLongPress } from "@/components/reactions/reaction-bar";
import { useQuickReactions } from "@/components/reactions/reaction-history";
import { FullEmojiPicker } from "@/components/reactions/emoji-picker";
import { reactionLabel } from "@/components/reactions/reaction-set";
import { cn } from "@/lib/utils";
import { MentionTextarea } from "@/components/mentions/mention-textarea";
import { CommentBody } from "@/components/mentions/comment-body";
import { DButton } from "@/components/d-button";
import { Avatar } from "@/components/avatar";
import { RelativeTime } from "@/components/time";
import { addCommentAction, deleteCommentAction, editCommentAction, loadCommentsAction, toggleCommentReactionAction } from "@/app/actions";
import type { CommentDTO, PersonDTO, ReactionGroupDTO } from "@/lib/dto";

export function Comments({
  postId,
  viewer,
  initial,
  onCountChange,
}: {
  postId: string;
  viewer: PersonDTO;
  initial?: CommentDTO[];
  onCountChange?: (n: number) => void;
}) {
  const [comments, setComments] = useState<CommentDTO[] | null>(initial ?? null);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  useLinkedComment(postId, comments, () =>
    loadCommentsAction(postId).then((res) => {
      if (res.ok) {
        setComments(res.data ?? []);
        onCountChange?.(res.data?.length ?? 0);
      }
    }),
  );

  useEffect(() => {
    if (initial) return;
    let cancelled = false;
    loadCommentsAction(postId).then((res) => {
      if (!cancelled && res.ok) setComments(res.data ?? []);
    });
    return () => {
      cancelled = true;
    };
  }, [postId, initial]);

  const apply = (res: Awaited<ReturnType<typeof addCommentAction>>) => {
    if (!res.ok) return setError(res.error);
    setError(null);
    setComments(res.data ?? []);
    onCountChange?.(res.data?.length ?? 0);
  };

  const submit = () => {
    if (!draft.trim()) return;
    startTransition(async () => {
      const res = await addCommentAction(postId, draft);
      if (res.ok) setDraft("");
      apply(res);
    });
  };

  return (
    <div className="space-y-3">
      {comments === null && <div className="h-10 animate-pulse rounded-lg bg-secondary/60" />}
      {comments?.map((c) =>
        editing?.id === c.id ? (
          <div key={c.id} className="flex gap-2.5">
            <Avatar person={c.author} size={28} />
            <div className="flex-1 space-y-2">
              <MentionTextarea value={editing.body} onChange={(body) => setEditing({ id: c.id, body })} aria-label="Edit comment" className="min-h-16 rounded-none border-0 border-b-2 border-dashed border-ink/40 bg-transparent px-0 text-[15px] shadow-none focus-visible:ring-0" autoFocus />
              <div className="flex gap-2">
                <DButton
                  tone="indigo"
                  disabled={pending}
                  onClick={() =>
                    startTransition(async () => {
                      const res = await editCommentAction(postId, c.id, editing.body);
                      if (res.ok) setEditing(null);
                      apply(res);
                    })
                  }
                >
                  Save
                </DButton>
                <DButton onClick={() => setEditing(null)}>Cancel</DButton>
              </div>
            </div>
          </div>
        ) : (
          <CommentRow
            key={c.id}
            c={c}
            viewerName={viewer.name}
            onEdit={() => setEditing({ id: c.id, body: c.body })}
            onDelete={() => startTransition(async () => apply(await deleteCommentAction(postId, c.id)))}
          />
        ),
      )}
      <form
        className="flex items-start gap-2.5 pt-1"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Avatar person={viewer} size={28} />
        <div className="flex-1">
          <MentionTextarea
            value={draft}
            onChange={setDraft}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
            }}
            placeholder="Add a comment, @ to mention someone"
            aria-label="Add a comment"
            className="min-h-10 resize-none rounded-none border-0 border-b-2 border-dashed border-ink/40 bg-transparent px-0 py-2 text-[15px] shadow-none focus-visible:border-ink focus-visible:ring-0"
            rows={1}
          />
          {error && <p className="mt-1 text-xs text-destructive">{error}</p>}
          {draft.trim() && (
            <div className="mt-2 flex justify-end">
              <DButton tone="indigo" type="submit" disabled={pending}>
                Reply
              </DButton>
            </div>
          )}
        </div>
      </form>
    </div>
  );
}

/**
 * A notification links to /p/<post>#comment-<id>. Comments load after the page does, so the browser can't jump to
 * the anchor itself: once they're here, scroll to the linked one and light it up for a moment. The same happens
 * when a link arrives while the post is already open (see linked-comment.ts); if that reply isn't on screen yet,
 * this post's replies are loaded again first.
 */
function useLinkedComment(postId: string, comments: CommentDTO[] | null, reload: () => Promise<void>) {
  // Each link that arrives is one request, with the reply it points at; the first is the page's own hash.
  const [request, setRequest] = useState(0);
  const target = useRef<string | null>(null);
  const handled = useRef(-1);
  const reloadedFor = useRef(-1);

  useEffect(() => {
    const onLink = (e: Event) => {
      target.current = linkedCommentId(e);
      setRequest((n) => n + 1);
    };
    window.addEventListener("hashchange", onLink);
    window.addEventListener(LINKED_COMMENT_EVENT, onLink);
    return () => {
      window.removeEventListener("hashchange", onLink);
      window.removeEventListener(LINKED_COMMENT_EVENT, onLink);
    };
  }, []);

  useEffect(() => {
    if (comments === null || handled.current === request) return;
    const id = request === 0 ? linkedCommentId() : target.current;
    if (!id) return void (handled.current = request);
    const el = document.getElementById(`comment-${id}`);
    if (!el) {
      // A reply newer than this page: load this post's replies once, then look again. Other posts on the page ignore it.
      if (window.location.pathname === `/p/${postId}` && reloadedFor.current !== request) {
        reloadedFor.current = request;
        void reload();
      } else handled.current = request;
      return;
    }
    handled.current = request;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.dataset.linked = "";
    setTimeout(() => delete el.dataset.linked, 2400);
  }, [comments, request, postId, reload]);
}

/** Show at most this many reaction pills on a reply; the rest fold into "+n". */
const MAX_PILLS = 3;

/**
 * One reply. Reactions stay small: tiny pills after the time, and a smiley that shows on hover (or holding the
 * reply on a phone) opens the quick row.
 */
function CommentRow({ c, viewerName, onEdit, onDelete }: { c: CommentDTO; viewerName: string; onEdit: () => void; onDelete: () => void }) {
  const [state, setState] = useState({ source: c.reactions, groups: c.reactions });
  // Fresh reactions from the server (after an edit or a delete reloads the list) take over.
  if (state.source !== c.reactions) setState({ source: c.reactions, groups: c.reactions });
  const [optimistic, addOptimistic] = useOptimistic(state.groups, (g, emoji: string) => applyToggle(g, emoji, viewerName));
  const [, startTransition] = useTransition();
  const [picker, setPicker] = useState<"closed" | "quick" | "all">("closed");
  const { quick, recordUse } = useQuickReactions();
  const hold = useLongPress(() => setPicker("quick"));
  // Holding opens reactions on touch screens only: a mouse keeps its right-click menu and text selection.
  const lastPointer = useRef<string>("mouse");
  const touchHold = {
    ...hold.handlers,
    onPointerDown: (e: React.PointerEvent) => {
      lastPointer.current = e.pointerType;
      if (e.pointerType !== "mouse") hold.handlers.onPointerDown(e);
    },
    onContextMenu: (e: React.MouseEvent) => {
      if (lastPointer.current !== "mouse") e.preventDefault();
    },
  };

  const toggle = (emoji: string) => {
    setPicker("closed");
    startTransition(async () => {
      addOptimistic(emoji);
      const res = await toggleCommentReactionAction(c.id, emoji);
      if (res.ok) {
        setState((s) => ({ ...s, groups: applyToggle(s.groups, emoji, viewerName) }));
        if (res.data === "added") recordUse(emoji);
      }
    });
  };

  const shown = optimistic.slice(0, MAX_PILLS);
  const folded = optimistic.slice(MAX_PILLS);

  return (
    <div id={`comment-${c.id}`} className="group -mx-2 flex scroll-mt-24 gap-2.5 px-2 transition-colors duration-700 data-linked:bg-sun/40">
      <Avatar person={c.author} size={28} />
      <div className="min-w-0 flex-1">
        <PopoverPrimitive.Root open={picker !== "closed"} onOpenChange={(o) => setPicker(o ? "quick" : "closed")}>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
            <span className="font-bold text-ink">{c.author.name}</span>
            <RelativeTime iso={c.createdAt} className="text-muted-foreground" />
            {c.editedAt && <span className="text-muted-foreground">edited</span>}
            <PopoverPrimitive.Anchor asChild>
              <span className="inline-flex items-center gap-1">
                {shown.map((g) => (
                  <ReactionPill key={g.emoji} group={g} onToggle={() => toggle(g.emoji)} />
                ))}
                {folded.length > 0 && (
                  <span className="text-[11.5px] text-ink/50 tabular-nums" title={folded.map((g) => `${g.emoji} ${g.people.join(", ")}`).join("\n")}>
                    +{folded.reduce((n, g) => n + g.count, 0)}
                  </span>
                )}
              </span>
            </PopoverPrimitive.Anchor>
            <span className="ml-auto flex gap-0.5 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100">
              {/* On a phone, holding the reply opens the reactions instead, so the row stays quiet. */}
              <button
                type="button"
                aria-label="React to reply"
                className="hidden rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground sm:inline-flex"
                onClick={() => setPicker("quick")}
              >
                <SmilePlus className="size-3.5" />
              </button>
              {c.mine && (
                <>
                  <button type="button" aria-label="Edit comment" className="rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground" onClick={onEdit}>
                    <Pencil className="size-3.5" />
                  </button>
                  <button type="button" aria-label="Delete comment" className="rounded p-1 text-muted-foreground hover:bg-secondary hover:text-destructive" onClick={onDelete}>
                    <Trash2 className="size-3.5" />
                  </button>
                </>
              )}
            </span>
          </div>
          <PopoverPrimitive.Portal>
            <PopoverPrimitive.Content
              align="start"
              side="top"
              sideOffset={6}
              collisionPadding={12}
              className={cn("d-shape z-50 w-auto border-[3px] border-ink bg-sheet", picker === "all" ? "p-2 pr-3" : "p-1 pr-3")}
            >
              {picker === "all" ? (
                <FullEmojiPicker onPick={toggle} />
              ) : (
                <div className="flex items-center gap-0.5">
                  {quick.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => toggle(emoji)}
                      aria-label={reactionLabel(emoji)}
                      title={reactionLabel(emoji)}
                      className="inline-flex size-8 items-center justify-center text-[17px] transition-transform hover:scale-125"
                    >
                      {emoji}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setPicker("all")}
                    aria-label="More emoji"
                    title="More emoji"
                    className="ml-0.5 inline-flex size-7 items-center justify-center rounded-full bg-ink/8 text-ink hover:bg-ink/15"
                  >
                    <Plus className="size-3.5" />
                  </button>
                </div>
              )}
            </PopoverPrimitive.Content>
          </PopoverPrimitive.Portal>
        </PopoverPrimitive.Root>
        <div {...touchHold} onClickCapture={(e) => hold.consume() && e.preventDefault()} className="touch-manipulation [-webkit-touch-callout:none] sm:select-text">
          <CommentBody body={c.body} mentions={c.mentions} className="text-[14px] leading-snug whitespace-pre-wrap text-foreground/85" />
        </div>
      </div>
    </div>
  );
}

function ReactionPill({ group, onToggle }: { group: ReactionGroupDTO; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={group.mine}
      aria-label={`${reactionLabel(group.emoji)}, ${group.count}: ${group.people.join(", ")}`}
      title={group.people.join(", ")}
      className={cn(
        "inline-flex h-5 items-center gap-0.5 rounded-full border px-1.5 text-[11.5px] leading-none tabular-nums",
        group.mine ? "border-indigo bg-indigo/10 text-indigo" : "border-ink/20 text-ink/70 hover:border-ink/50",
      )}
    >
      <span className="text-[12px]">{group.emoji}</span>
      {group.count > 1 && <span>{group.count}</span>}
    </button>
  );
}
