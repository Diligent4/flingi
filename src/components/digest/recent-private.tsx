"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { ChevronDown, LoaderCircle } from "lucide-react";
import { MentionText } from "@/components/mentions/mention-text";
import { SuggestionCard } from "@/components/digest/suggestion-card";
import { openPrivateSuggestionAction } from "@/app/actions";
import type { MentionablePersonDTO, SuggestionDTO } from "@/lib/dto";
import type { AlreadyCovered } from "@/server/feed";
import { cn } from "@/lib/utils";

/** A row in Recently for something kept private. Clicking it opens the card again, to share it after all. */
export function RecentPrivate({ id, headline, mentions }: { id: string; headline: string; mentions: MentionablePersonDTO[] }) {
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState<{ suggestion: SuggestionDTO; alreadyCovered: AlreadyCovered | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const toggle = () => {
    if (open) return setOpen(false);
    setOpen(true);
    if (found) return;
    setError(null);
    startTransition(async () => {
      const res = await openPrivateSuggestionAction(id);
      if (res.ok) setFound(res.data!);
      else setError(res.error);
    });
  };

  return (
    <li className="border-b-[3px] border-ink/10">
      <button type="button" onClick={toggle} aria-expanded={open} className="flex w-full items-center gap-3 py-3 text-left text-[16px] hover:text-ink">
        <span aria-hidden className="h-[3px] w-4 shrink-0 bg-ink/30" />
        <span className="min-w-0 flex-1 truncate">
          <MentionText text={headline} mentions={mentions} link={false} />
        </span>
        <span className="eyebrow inline-flex shrink-0 items-center gap-1 text-ink/45">
          Private {pending ? <LoaderCircle className="size-3.5 animate-spin" /> : <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} />}
        </span>
      </button>
      {open && (
        <div className="pb-5">
          {error && <p className="eyebrow text-destructive">{error}</p>}
          {found && (
            <SuggestionCard
              suggestion={found.suggestion}
              notice={
                found.alreadyCovered && (
                  <p className="d-shape bg-sun py-2 pr-5 pl-3 text-[15px] text-ink">
                    {found.alreadyCovered.postId
                      ? found.alreadyCovered.mine
                        ? "One of your posts already covers this thread"
                        : "A teammate's post already covers this thread"
                      : "Another update in your digest covers this thread"}
                    : &ldquo;{found.alreadyCovered.headline}&rdquo;. Sharing this too may tell the team twice.
                    {found.alreadyCovered.postId && (
                      <>
                        {" "}
                        <Link href={`/p/${found.alreadyCovered.postId}`} className="underline underline-offset-2">
                          See it
                        </Link>
                      </>
                    )}
                  </p>
                )
              }
            />
          )}
        </div>
      )}
    </li>
  );
}
