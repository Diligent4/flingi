"use client";

import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import type { ReactionGroupDTO } from "@/lib/dto";
import { cn } from "@/lib/utils";

/**
 * Who reacted, like WhatsApp's reaction sheet: "All" plus one tab per emoji,
 * and everyone listed with the emoji they used. Opened by holding a reaction.
 */
export function ReactionDetails({
  groups,
  viewerName,
  initialEmoji,
  open,
  onOpenChange,
}: {
  groups: ReactionGroupDTO[];
  viewerName: string;
  initialEmoji: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="d-card max-h-[80dvh] gap-0 overflow-hidden border-[3px] border-ink bg-sheet p-0 pr-0 shadow-none sm:max-w-sm">
        {/* Remounts per opening so the tab starts on the reaction that was held. */}
        {open && <Details key={initialEmoji ?? "all"} groups={groups} viewerName={viewerName} initialEmoji={initialEmoji} />}
      </DialogContent>
    </Dialog>
  );
}

function Details({ groups, viewerName, initialEmoji }: { groups: ReactionGroupDTO[]; viewerName: string; initialEmoji: string | null }) {
  const [tab, setTab] = useState<string | null>(initialEmoji);
  const total = groups.reduce((n, g) => n + g.count, 0);

  // One row per person, with every emoji they used on this post.
  const people = new Map<string, string[]>();
  for (const g of groups) if (tab === null || g.emoji === tab) for (const p of g.people) people.set(p, [...(people.get(p) ?? []), g.emoji]);
  const rows = [...people.entries()].sort(([a], [b]) => (a === viewerName ? -1 : b === viewerName ? 1 : a.localeCompare(b)));

  return (
    <>
      <DialogTitle className="px-5 pt-5 text-[22px] font-semibold tracking-[-0.03em]">Reactions</DialogTitle>
      <DialogDescription className="sr-only">Who reacted to this post</DialogDescription>
      <div role="tablist" className="flex gap-1.5 overflow-x-auto border-b-[3px] border-ink/10 px-5 pt-3 pb-3">
        <Tab active={tab === null} onClick={() => setTab(null)}>
          All {total}
        </Tab>
        {groups.map((g) => (
          <Tab key={g.emoji} active={tab === g.emoji} onClick={() => setTab(g.emoji)}>
            <span className="text-[16px] leading-none">{g.emoji}</span> {g.count}
          </Tab>
        ))}
      </div>
      <ul className="overflow-y-auto px-5 py-2">
        {rows.map(([name, emojis]) => (
          <li key={name} className="flex items-center gap-3 py-2.5 text-[16px]">
            <span className="min-w-0 flex-1 truncate font-medium">{name === viewerName ? "You" : name}</span>
            <span className="shrink-0 text-[20px] leading-none">{emojis.join(" ")}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

function Tab({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        "d-shape inline-flex h-9 shrink-0 items-center gap-1 border-2 pr-3 pl-2.5 text-[14px] font-medium tabular-nums",
        active ? "border-ink bg-ink text-sheet" : "border-ink/30 text-ink hover:border-ink",
      )}
    >
      {children}
    </button>
  );
}
