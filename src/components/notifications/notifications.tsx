"use client";

import { useState } from "react";
import Link from "next/link";
import { AtSign, Bell, MessageCircle, Newspaper, UserPlus } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Avatar } from "@/components/avatar";
import { RelativeTime } from "@/components/time";
import { loadNotificationsAction, markNotificationsSeenAction } from "@/app/actions";
import type { NotificationDTO, PersonDTO } from "@/lib/dto";
import { cn } from "@/lib/utils";
import { announceLinkedComment } from "@/components/feed/linked-comment";

/**
 * The bell in the header: reactions and replies on your posts, and mentions of you. The count comes with the page;
 * opening the list loads it fresh and marks it read up to that moment, while the rows keep their unread marks
 * until the next time it opens.
 */
export function Notifications({ initialCount }: { initialCount: number }) {
  const [count, setCount] = useLiveUnread(initialCount);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationDTO[] | null>(null);
  const [error, setError] = useState(false);

  const load = async () => {
    const res = await loadNotificationsAction();
    if (!res.ok || !res.data) return setError(true);
    setError(false);
    setItems(res.data.items);
    setCount(0);
    if (res.data.unread > 0) await markNotificationsSeenAction(res.data.loadedAt);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) void load();
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={count > 0 ? `Notifications, ${count} unread` : "Notifications"}
          className="press relative inline-flex size-9 items-center justify-center rounded-full text-ink hover:bg-ink hover:text-sheet data-[state=open]:bg-ink data-[state=open]:text-sheet"
        >
          <Bell className="size-[19px]" strokeWidth={2.25} />
          {count > 0 && (
            <span className="absolute -top-0.5 -right-1 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full border-2 border-paper bg-pink px-1 text-[10.5px] leading-none font-bold text-ink tabular-nums">
              {count > 99 ? "99+" : count}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={8} collisionPadding={12} className="d-card w-[min(calc(100vw-24px),400px)] border-[3px] border-ink bg-sheet p-0 pr-0 shadow-none">
        <div className="flex items-center justify-between border-b-[3px] border-ink py-3 pr-8 pl-4">
          <h2 className="text-[17px] font-semibold tracking-[-0.02em]">Notifications</h2>
        </div>
        <div className="max-h-[min(70dvh,560px)] overflow-y-auto overscroll-contain py-1.5 pr-4 pl-1.5">
          {items === null && !error && <Loading />}
          {error && <p className="px-3 py-6 text-[14px] text-ink/60">Couldn&apos;t load notifications. Try again in a moment.</p>}
          {items?.length === 0 && (
            <div className="px-3 py-8">
              <p className="text-[16px] font-semibold">All quiet</p>
              <p className="mt-1 text-[14px] leading-snug text-ink/60">Reactions and replies on your posts, and anyone who @mentions you, will turn up here.</p>
            </div>
          )}
          {items && items.length > 0 && (
            <ul className="space-y-1">
              {items.map((n) => (
                <li key={n.key}>
                  <Row n={n} onPick={() => setOpen(false)} />
                </li>
              ))}
            </ul>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function Row({ n, onPick }: { n: NotificationDTO; onPick: () => void }) {
  const onComment = n.kind === "reply" || n.kind === "mention" || n.kind === "comment_reactions";
  const href = onComment ? `/p/${n.post.id}#comment-${n.commentId}` : `/p/${n.post.id}`;
  const lead = n.kind === "reactions" || n.kind === "comment_reactions" ? n.people[0] : n.actor;
  return (
    <Link
      href={href}
      onClick={() => {
        onPick();
        if (onComment) announceLinkedComment(n.commentId);
      }}
      className={cn("d-block flex gap-3 py-2.5 pr-5 pl-2.5 hover:bg-paper", n.unread && "bg-sky/15 hover:bg-sky/25")}>
      <span className="relative mt-0.5 shrink-0 self-start">
        {lead ? (
          <Avatar person={lead} size={34} />
        ) : (
          <span className="inline-flex size-[34px] items-center justify-center rounded-full bg-sun">
            <Newspaper className="size-4 text-ink" strokeWidth={2.25} />
          </span>
        )}
        <span aria-hidden className="absolute -right-1 -bottom-1 inline-flex size-[18px] items-center justify-center rounded-full border-2 border-sheet bg-sheet text-[11px] leading-none">
          {n.kind === "reactions" || n.kind === "comment_reactions" ? (
            n.emojis[0]
          ) : n.kind === "reply" ? (
            <MessageCircle className="size-3 text-ink" strokeWidth={3} />
          ) : n.kind === "credit_request" || n.kind === "credited" ? (
            <UserPlus className="size-3 text-indigo" strokeWidth={3} />
          ) : (
            <AtSign className="size-3 text-indigo" strokeWidth={3} />
          )}
        </span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[14px] leading-snug text-ink">
          <Who n={n} /> <span className="text-ink/45">&ldquo;{n.post.headline}&rdquo;</span>
        </span>
        {onComment && <span className="mt-1 line-clamp-2 block border-l-[3px] border-ink/15 pl-2 text-[13.5px] leading-snug text-ink/70">{n.excerpt}</span>}
        <span className="mt-1 flex items-center gap-1.5 text-[12px] text-ink/45">
          <RelativeTime iso={n.at} />
          {(n.kind === "reactions" || n.kind === "comment_reactions") && n.emojis.length > 1 && <span className="text-[13px] tracking-[0.12em]">{n.emojis.slice(0, 6).join("")}</span>}
        </span>
      </span>
      {n.unread && <span aria-label="Unread" className="mt-2 size-2.5 shrink-0 rounded-full bg-indigo" />}
    </Link>
  );
}

function Who({ n }: { n: NotificationDTO }) {
  if (n.kind === "reactions") {
    return (
      <>
        <Names people={n.people} /> reacted to
      </>
    );
  }
  if (n.kind === "comment_reactions") {
    return (
      <>
        <Names people={n.people} /> reacted to your reply on
      </>
    );
  }
  if (n.kind === "credit_request") {
    return (
      <>
        <b className="font-semibold">{n.actor.name}</b> suggests crediting <b className="font-semibold">{n.person.name}</b> on
      </>
    );
  }
  if (n.kind === "credited") {
    return (
      <>
        <b className="font-semibold">{n.actor.name}</b> credited you on
      </>
    );
  }
  if (n.kind === "post_mention") {
    return n.actor ? (
      <>
        <b className="font-semibold">{n.actor.name}</b> mentioned you in
      </>
    ) : (
      <>
        A story from <b className="font-semibold">{n.sourceLabel}</b> mentions you:
      </>
    );
  }
  const name = <b className="font-semibold">{n.actor.name}</b>;
  return n.kind === "mention" ? <>{name} mentioned you on</> : <>{name} replied to</>;
}

/** "Maya", "Maya and Tom", "Maya, Tom and 3 others". */
function Names({ people }: { people: PersonDTO[] }) {
  const b = (p: PersonDTO) => <b className="font-semibold">{p.name}</b>;
  if (people.length === 1) return b(people[0]);
  if (people.length === 2) return <>{b(people[0])} and {b(people[1])}</>;
  const rest = people.length - 2;
  return (
    <>
      {b(people[0])}, {b(people[1])} and {rest === 1 ? b(people[2]) : `${rest} others`}
    </>
  );
}

function Loading() {
  return (
    <div className="space-y-2 p-2.5" aria-label="Loading">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex gap-3">
          <span className="size-[34px] shrink-0 animate-pulse rounded-full bg-secondary" />
          <span className="h-10 flex-1 animate-pulse bg-secondary/70" />
        </div>
      ))}
    </div>
  );
}

/** The page's count until the list is opened; a fresh count from the server (after navigation) takes over again. */
function useLiveUnread(initial: number): [number, (n: number) => void] {
  const [state, setState] = useState({ initial, count: initial });
  if (state.initial !== initial) setState({ initial, count: initial });
  return [state.count, (count: number) => setState((s) => ({ ...s, count }))];
}
