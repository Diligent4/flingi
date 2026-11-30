"use client";

import { useState, useTransition } from "react";
import { DButton } from "@/components/d-button";
import { loadEarlierAction, loadFeedPageAction } from "@/app/actions";
import { PostCard } from "./post-card";
import { CompactPost } from "./compact-post";
import type { PersonDTO, PostDTO } from "@/lib/dto";

export function LoadMore({ cursor, viewer, topic, personId, offset }: { cursor: string; viewer: PersonDTO; topic?: string; personId?: string; offset: number }) {
  const [posts, setPosts] = useState<PostDTO[]>([]);
  const [next, setNext] = useState<string | null>(cursor);
  const [pending, startTransition] = useTransition();
  return (
    <>
      {posts.map((p, i) => (
        <PostCard key={p.id} post={p} viewer={viewer} index={offset + i} last={!next && i === posts.length - 1} />
      ))}
      {next && (
        <div className="pt-2 pl-12">
          <DButton
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const res = await loadFeedPageAction(next, topic, personId);
                if (res.ok && res.data) {
                  setPosts((p) => [...p, ...res.data!.posts]);
                  setNext(res.data.nextCursor);
                }
              })
            }
          >
            {pending ? "Loading" : "Show earlier posts"}
          </DButton>
        </div>
      )}
    </>
  );
}

/** More of the archive below "You're all caught up". */
export function EarlierMore({ cursor, viewer }: { cursor: string; viewer: PersonDTO }) {
  const [posts, setPosts] = useState<PostDTO[]>([]);
  const [next, setNext] = useState<string | null>(cursor);
  const [pending, startTransition] = useTransition();
  return (
    <>
      {posts.map((p) => (
        <CompactPost key={p.id} post={p} viewer={viewer} />
      ))}
      {next && (
        <div className="pt-4">
          <DButton
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const res = await loadEarlierAction(next);
                if (res.ok && res.data) {
                  setPosts((p) => [...p, ...res.data!.posts]);
                  setNext(res.data.nextCursor);
                }
              })
            }
          >
            {pending ? "Loading" : "Show earlier posts"}
          </DButton>
        </div>
      )}
    </>
  );
}
