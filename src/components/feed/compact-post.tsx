"use client";

import { useState } from "react";
import { Eye, MessageCircle } from "lucide-react";
import { Avatar } from "@/components/avatar";
import { SourceIcon } from "@/components/source-icon";
import { RelativeTime } from "@/components/time";
import { PostCard } from "./post-card";
import { MentionText } from "@/components/mentions/mention-text";
import type { PersonDTO, PostDTO } from "@/lib/dto";

/** A post the viewer has already seen: one line in the archive, opening to the full story. */
export function CompactPost({ post, viewer }: { post: PostDTO; viewer: PersonDTO }) {
  const [open, setOpen] = useState(false);
  if (open) {
    return (
      <div className="pt-6">
        <PostCard post={post} viewer={viewer} defaultOpen last />
      </div>
    );
  }
  const reactions = post.reactions.reduce((n, r) => n + r.count, 0);
  const top = post.reactions.slice().sort((a, b) => b.count - a.count).slice(0, 3).map((r) => r.emoji).join("");
  return (
    <button type="button" onClick={() => setOpen(true)} className="group flex w-full items-start gap-3 py-3.5 text-left">
      <span className="mt-0.5 shrink-0">
        {post.author ? <Avatar person={post.author} size={24} /> : <SourceIcon provider={post.evidence[0]?.provider ?? "MANUAL"} className="m-1 size-4" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-[16.5px] leading-snug font-semibold tracking-[-0.01em] text-ink group-hover:underline">
          <MentionText text={post.headline} mentions={post.mentions} link={false} />
        </span>
        <span className="eyebrow mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10.5px] text-ink/50">
          <span className="normal-case">{post.author?.name ?? post.sourceLabel}</span>
          <RelativeTime iso={post.publishedAt} />
          {reactions > 0 && (
            <span className="inline-flex items-center gap-1 tracking-normal normal-case">
              <span className="text-[12px]">{top}</span> {reactions}
            </span>
          )}
          {post.commentCount > 0 && (
            <span className="inline-flex items-center gap-1">
              <MessageCircle className="size-3" /> {post.commentCount}
            </span>
          )}
          {post.viewCount > 0 && (
            <span className="inline-flex items-center gap-1" title={`Seen by ${post.viewCount}`}>
              <Eye className="size-3" /> {post.viewCount}
            </span>
          )}
        </span>
      </span>
    </button>
  );
}
