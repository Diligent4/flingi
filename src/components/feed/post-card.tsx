"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { motion, AnimatePresence } from "motion/react";
import { Avatar, AvatarStack } from "@/components/avatar";
import { SourceIcon } from "@/components/source-icon";
import { RelativeTime } from "@/components/time";
import { Visual } from "@/components/visuals/visual";
import { ReactionBar } from "@/components/reactions/reaction-bar";
import { ThreadItem } from "@/components/thread";
import { DButton } from "@/components/d-button";
import { Comments } from "./comments";
import { useMarkSeen } from "./seen";
import { PostMenu, type PostVisibility } from "./post-menu";
import { Credits } from "./credits";
import { useViewer } from "@/components/viewer-context";
import { Check, Eye, EyeOff } from "lucide-react";
import { Bullets, SourceList, TopicChips, WhyItMatters } from "./story-parts";
import { MentionText } from "@/components/mentions/mention-text";
import type { PersonDTO, PostDTO } from "@/lib/dto";

function primaryProvider(post: PostDTO) {
  return post.evidence[0]?.provider ?? "MANUAL";
}

export function PostCard({
  post,
  viewer,
  defaultOpen = false,
  index = 0,
  last = false,
  showRead = false,
}: {
  post: PostDTO;
  viewer: PersonDTO;
  defaultOpen?: boolean;
  index?: number;
  last?: boolean;
  /** Mark posts the viewer has already read (the home feed's recent section). */
  showRead?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  // A post that's back because of new replies opens on them.
  const [showComments, setShowComments] = useState(defaultOpen || post.newReplies > 0);
  const articleRef = useRef<HTMLElement>(null);
  useMarkSeen(articleRef, post.id, !post.seen || post.newReplies > 0);
  const [commentCount, setCommentCount] = useState(post.commentCount);
  const isSystem = !post.author;
  const others = post.contributors.filter((c) => c.id !== post.author?.id);
  const provider = primaryProvider(post);
  const { isAdmin } = useViewer();
  const [visibility, setVisibility] = useState<PostVisibility>({ hidden: post.hidden, unshared: post.unshared });
  const hidden = visibility.hidden;
  const menu = (isAdmin || post.canUnshare) && (
    <PostMenu postId={post.id} state={visibility} isOwner={post.canUnshare} isAdmin={isAdmin} onChange={setVisibility} />
  );
  // Taken down just now from a list of visible posts: fold it away, with a way back.
  const justHidden = hidden && !post.hidden;

  if (justHidden) {
    return (
      <ThreadItem last={last} meta={<span className="eyebrow flex items-center gap-2 text-ink/60"><EyeOff className="size-4" /> {visibility.unshared ? "Unshared" : "Hidden from the feed"}</span>}>
        <p className="flex flex-wrap items-center gap-3 text-[15px] text-ink/65">
          <span className="min-w-0 truncate">&ldquo;{post.headline}&rdquo; is no longer in the feed.</span>
          {menu}
        </p>
      </ThreadItem>
    );
  }

  return (
    <ThreadItem
      last={last}
      meta={
        <>
          {isSystem ? (
            <span className="flex min-w-0 items-center gap-2 text-[15px] font-medium">
              <SourceIcon provider={provider} className="size-4 shrink-0" />
              <span className="truncate">{post.sourceLabel}</span>
            </span>
          ) : (
            <Link href={`/?person=${post.author!.id}`} className="flex min-w-0 items-center gap-2 hover:underline">
              <Avatar person={post.author!} size={26} />
              <span className="truncate text-[15px] font-medium">{post.author!.name}</span>
            </Link>
          )}
          <span className="eyebrow shrink-0 text-ink/50">
            <RelativeTime iso={post.publishedAt} />
          </span>
          {!post.seen && <span className="eyebrow d-shape shrink-0 bg-indigo py-0.5 pr-2.5 pl-1.5 text-[10px] text-white">New</span>}
          {showRead && post.seen && post.newReplies === 0 && post.author?.id !== viewer.id && (
            <span className="eyebrow inline-flex shrink-0 items-center gap-1 text-[10px] text-ink/40">
              <Check className="size-3" strokeWidth={3} /> Read
            </span>
          )}
          {post.seen && post.newReplies > 0 && (
            <span className="eyebrow d-shape shrink-0 bg-lime py-0.5 pr-2.5 pl-1.5 text-[10px] text-ink">
              {post.newReplies} new {post.newReplies === 1 ? "reply" : "replies"}
            </span>
          )}
          {others.length > 0 && (
            <span className="ml-auto hidden sm:block" title={others.map((o) => o.name).join(", ")}>
              <AvatarStack people={others} size={26} />
            </span>
          )}
          {menu && <span className={others.length > 0 ? "ml-auto sm:ml-0" : "ml-auto"}>{menu}</span>}
        </>
      }
    >
      <article ref={articleRef}>
        {hidden && (
          <p className="eyebrow mb-4 flex items-center gap-2 text-pink">
            <EyeOff className="size-4" />{" "}
            {visibility.unshared
              ? post.canUnshare
                ? "You unshared this. Only you and administrators can see it."
                : "Unshared by its author. Only they and administrators can see it."
              : post.canUnshare && !isAdmin
                ? "An administrator hid this post. Only you and administrators can see it."
                : "Hidden from the feed. Only administrators and its author can see it."}
          </p>
        )}
        <button type="button" onClick={() => setOpen((o) => !o)} className="block w-full text-left" aria-expanded={open}>
          <h2 className="text-[27px] leading-[1.1] font-semibold tracking-[-0.03em] text-ink text-pretty sm:text-[31px]">
            <MentionText text={post.headline} mentions={post.mentions} link={false} />
          </h2>
          <p className="mt-2 text-[17px] leading-snug text-ink/65">
            <MentionText text={post.summary} mentions={post.mentions} link={false} />
          </p>
        </button>

        {post.visual && (
          <div className="mt-5">
            <Visual spec={post.visual} compact={!open} index={index} />
          </div>
        )}

        <AnimatePresence initial={false}>
          {open && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.22, ease: [0.2, 0.7, 0.3, 1] }}
              className="overflow-hidden"
            >
              <div className="space-y-5 pt-6">
                {post.whyItMatters && <WhyItMatters text={post.whyItMatters} mentions={post.mentions} />}
                {post.body && <Bullets text={post.body} mentions={post.mentions} />}
                {!hidden && <Credits postId={post.id} hasAuthor={Boolean(post.author)} initial={{ contributors: post.contributors, credits: post.credits, canDecideCredit: post.canDecideCredit }} />}
                <SourceList evidence={post.evidence} />
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {post.topics.length > 0 && (
          <div className="mt-5">
            <TopicChips topics={post.topics} />
          </div>
        )}

        <footer className="mt-5 flex flex-wrap items-center gap-2">
          <ReactionBar postId={post.id} reactions={post.reactions} viewerName={viewer.name} />
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {post.viewCount > 0 && <SeenBy count={post.viewCount} />}
            <DButton tone={showComments ? "ink" : "ghost"} onClick={() => setShowComments((s) => !s)} aria-expanded={showComments} aria-label={`Comments (${commentCount})`}>
              {commentCount > 0 ? `${commentCount} ` : ""}
              {commentCount === 1 ? "reply" : "replies"}
            </DButton>
            <DButton tone="ghost" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
              {open ? "Less" : "More"}
            </DButton>
          </div>
        </footer>

        <AnimatePresence initial={false}>
          {showComments && (
            <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2 }} className="overflow-hidden">
              <div className="mt-4 border-l-[3px] border-ink/15 pl-4">
                <Comments postId={post.id} viewer={viewer} onCountChange={setCommentCount} />
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        {post.isDemo && <span className="sr-only">Demo data</span>}
      </article>
    </ThreadItem>
  );
}

/** How many people have seen the post. A count only, never who. */
function SeenBy({ count }: { count: number }) {
  const label = `Seen by ${count} ${count === 1 ? "person" : "people"}`;
  return (
    <span title={label} aria-label={label} className="mr-1 inline-flex items-center gap-1 text-[13px] text-ink/45 tabular-nums">
      <Eye className="size-4" strokeWidth={2} /> {count}
    </span>
  );
}
