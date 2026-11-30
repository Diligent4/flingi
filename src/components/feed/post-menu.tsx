"use client";

import { useState, useTransition } from "react";
import { EyeOff, Eye, MoreHorizontal, Undo2 } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { hidePostAction, unhidePostAction } from "@/app/actions";

export interface PostVisibility {
  hidden: boolean;
  /** Taken down by its owner rather than an administrator. */
  unshared: boolean;
}

/**
 * The post's ⋯ menu, for its owner (unshare, share again) and administrators (hide, show again).
 * The server checks who may do what again.
 */
export function PostMenu({
  postId,
  state,
  isOwner,
  isAdmin,
  onChange,
}: {
  postId: string;
  state: PostVisibility;
  isOwner: boolean;
  isAdmin: boolean;
  onChange: (next: PostVisibility) => void;
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  // An owner acts as the owner, even if they are also an administrator.
  const option = !state.hidden
    ? isOwner
      ? { label: "Unshare", icon: Undo2, note: "Takes it out of the feed for everyone. Comments and reactions are kept, and you can share it again." }
      : { label: "Hide from feed", icon: EyeOff, note: "Removes it for everyone. Admins can bring it back." }
    : isAdmin || (isOwner && state.unshared)
      ? { label: isOwner && state.unshared ? "Share again" : "Show in feed again", icon: Eye, note: "Everyone will see it again." }
      : null;

  const run = () => {
    setError(null);
    startTransition(async () => {
      const res = state.hidden ? await unhidePostAction(postId) : await hidePostAction(postId);
      if (res.ok) {
        setOpen(false);
        onChange(state.hidden ? { hidden: false, unshared: false } : { hidden: true, unshared: isOwner });
      } else setError(res.error);
    });
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label="Post options" className="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-ink/60 hover:bg-ink/8 hover:text-ink">
          <MoreHorizontal className="size-5" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-auto rounded-none border-[3px] border-ink bg-sheet p-1 shadow-none">
        {option ? (
          <>
            <button
              type="button"
              onClick={run}
              disabled={pending}
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-[15px] font-medium text-ink hover:bg-ink/8 disabled:opacity-50"
            >
              <option.icon className="size-4" />
              {option.label}
            </button>
            <p className="max-w-60 px-3 pb-2 text-[13px] leading-snug text-ink/55">{option.note}</p>
          </>
        ) : (
          <p className="max-w-60 px-3 py-2 text-[13px] leading-snug text-ink/55">An administrator hid this post. Ask one to bring it back.</p>
        )}
        {error && <p className="px-3 pb-2 text-[13px] text-pink">{error}</p>}
      </PopoverContent>
    </Popover>
  );
}
