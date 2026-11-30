"use client";

import { useOptimistic, useRef, useState, useTransition } from "react";
import { Plus, SmilePlus } from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toggleReactionAction } from "@/app/actions";
import type { ReactionGroupDTO } from "@/lib/dto";
import { cn } from "@/lib/utils";
import { reactionLabel } from "./reaction-set";
import { useQuickReactions } from "./reaction-history";
import { FullEmojiPicker } from "./emoji-picker";
import { ReactionDetails } from "./reaction-details";

export function applyToggle(groups: ReactionGroupDTO[], emoji: string, me: string): ReactionGroupDTO[] {
  const existing = groups.find((g) => g.emoji === emoji);
  if (existing?.mine) {
    return groups
      .map((g) => (g.emoji === emoji ? { ...g, mine: false, count: g.count - 1, people: g.people.filter((p) => p !== me) } : g))
      .filter((g) => g.count > 0);
  }
  if (existing) return groups.map((g) => (g.emoji === emoji ? { ...g, mine: true, count: g.count + 1, people: [...g.people, me] } : g));
  return [...groups, { emoji, count: 1, mine: true, people: [me] }];
}

/** Hold for this long to see who reacted, as in WhatsApp. A shorter tap toggles your own reaction. */
const HOLD_MS = 450;

export function useLongPress(onLongPress: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const origin = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    origin.current = null;
  };
  return {
    /** True once if the press that just ended was a long press; the click that follows should be ignored. */
    consume: () => {
      const was = fired.current;
      fired.current = false;
      return was;
    },
    handlers: {
      onPointerDown: (e: React.PointerEvent) => {
        if (e.pointerType === "mouse" && e.button !== 0) return;
        cancel();
        fired.current = false;
        origin.current = { x: e.clientX, y: e.clientY };
        timer.current = setTimeout(() => {
          fired.current = true;
          timer.current = null;
          navigator.vibrate?.(10);
          onLongPress();
        }, HOLD_MS);
      },
      // Scrolling the feed isn't a hold.
      onPointerMove: (e: React.PointerEvent) => {
        if (origin.current && Math.hypot(e.clientX - origin.current.x, e.clientY - origin.current.y) > 10) cancel();
      },
      onPointerUp: cancel,
      onPointerLeave: cancel,
      onPointerCancel: cancel,
      // No browser menu or text selection when holding on a phone.
      onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    },
  };
}

function ReactionChip({ group, onToggle, onHold }: { group: ReactionGroupDTO; onToggle: () => void; onHold: () => void }) {
  const press = useLongPress(onHold);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          {...press.handlers}
          onClick={() => {
            if (!press.consume()) onToggle();
          }}
          aria-pressed={group.mine}
          aria-label={`${reactionLabel(group.emoji)}, ${group.count}. Hold to see who reacted`}
          className={cn(
            "d-shape press inline-flex h-9 touch-manipulation items-center gap-1 border-2 pr-3 pl-2 text-[14px] font-medium tabular-nums select-none [-webkit-touch-callout:none]",
            group.mine ? "border-indigo bg-indigo text-white" : "border-ink/80 text-ink hover:border-ink",
          )}
        >
          <span className="text-[14px] leading-none">{group.emoji}</span>
          <span>{group.count}</span>
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-64 text-balance">{group.people.join(", ")}</TooltipContent>
    </Tooltip>
  );
}

export function ReactionBar({ postId, reactions, viewerName }: { postId: string; reactions: ReactionGroupDTO[]; viewerName: string }) {
  const [groups, setGroups] = useState(reactions);
  const [optimistic, addOptimistic] = useOptimistic(groups, (state, emoji: string) => applyToggle(state, emoji, viewerName));
  const [, startTransition] = useTransition();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [details, setDetails] = useState<{ open: boolean; emoji: string | null }>({ open: false, emoji: null });
  const { quick, recordUse } = useQuickReactions();

  const openPicker = (open: boolean) => {
    setPickerOpen(open);
    if (!open) setShowAll(false);
  };

  const toggle = (emoji: string) => {
    openPicker(false);
    startTransition(async () => {
      addOptimistic(emoji);
      const res = await toggleReactionAction(postId, emoji);
      if (res.ok) {
        setGroups((g) => applyToggle(g, emoji, viewerName));
        if (res.data === "added") recordUse(emoji);
      }
    });
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <AnimatePresence initial={false}>
        {optimistic.map((g) => (
          <motion.span key={g.emoji} layout initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.8, opacity: 0 }}>
            <ReactionChip group={g} onToggle={() => toggle(g.emoji)} onHold={() => setDetails({ open: true, emoji: g.emoji })} />
          </motion.span>
        ))}
      </AnimatePresence>
      <Popover open={pickerOpen} onOpenChange={openPicker}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label="Add reaction"
            className="d-shape press inline-flex h-9 w-11 items-center justify-center border-2 border-dashed border-ink/50 pr-1 text-ink hover:border-ink"
          >
            <SmilePlus className="size-4" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" collisionPadding={16} className={cn("d-shape w-auto border-[3px] border-ink bg-sheet shadow-none", showAll ? "p-2 pr-3" : "p-1 pr-3")}>
          {showAll ? (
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
                  className="inline-flex size-9 items-center justify-center text-[19px] transition-transform hover:scale-125"
                >
                  {emoji}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setShowAll(true)}
                aria-label="More emoji"
                title="More emoji"
                className="ml-0.5 inline-flex size-8 items-center justify-center rounded-full bg-ink/8 text-ink hover:bg-ink/15"
              >
                <Plus className="size-4" />
              </button>
            </div>
          )}
        </PopoverContent>
      </Popover>
      <ReactionDetails
        groups={optimistic}
        viewerName={viewerName}
        initialEmoji={details.emoji}
        open={details.open && optimistic.length > 0}
        onOpenChange={(open) => setDetails((d) => ({ ...d, open }))}
      />
    </div>
  );
}
