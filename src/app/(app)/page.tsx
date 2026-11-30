import Link from "next/link";
import { Check, EyeOff, X } from "lucide-react";
import type { PersonDTO } from "@/lib/dto";
import { PostCard } from "@/components/feed/post-card";
import { EarlierMore, LoadMore } from "@/components/feed/load-more";
import { CompactPost } from "@/components/feed/compact-post";
import { NewPostsPill } from "@/components/feed/new-posts-pill";
import { StoryTray } from "@/components/stories/stories";
import { requireUser } from "@/server/session";
import { listFeed, listHidden, listHome, person } from "@/server/feed";
import { runDueJobs } from "@/server/publishing";
import { db } from "@/lib/db";
import { UpdateTrigger } from "@/components/update/update-trigger";
import { getRunStatus } from "@/server/run-status";

export default async function FeedPage({ searchParams }: { searchParams: Promise<{ topic?: string; person?: string; hidden?: string }> }) {
  const user = await requireUser();
  const { topic, person: personId, hidden } = await searchParams;
  const isAdmin = user.role === "ADMIN";
  if (hidden && isAdmin) return <HiddenPosts viewerId={user.id} viewer={person(user)} />;
  // Opportunistic publication of anything whose review window has passed. Cron does the same.
  await runDueJobs().catch((err) => console.error("runDueJobs", err));

  const filtered = Boolean(topic || personId);
  const filterPerson = personId ? await db.user.findUnique({ where: { id: personId }, select: { name: true } }) : null;
  const filterLabel = topic ?? filterPerson?.name;
  const viewer = person(user);
  const [run, hiddenCount] = await Promise.all([getRunStatus(), isAdmin ? db.post.count({ where: { hiddenAt: { not: null } } }) : 0]);
  const header = (
    <>
      <div className="mb-6 pl-12 sm:pl-12">
        <UpdateTrigger initial={run} canTrigger={isAdmin} />
        {hiddenCount > 0 && (
          <Link href="/?hidden=1" className="eyebrow mt-1 inline-flex items-center gap-1.5 text-ink/50 hover:text-ink">
            <EyeOff className="size-3.5" /> {hiddenCount} hidden {hiddenCount === 1 ? "post" : "posts"}
          </Link>
        )}
      </div>
      {filterLabel && (
        <div className="eyebrow mb-6 flex items-center gap-2 text-ink/60">
          Filtered by
          <Link href="/" className="d-shape inline-flex items-center gap-1 bg-ink py-1 pr-3 pl-2.5 text-sheet">
            {filterLabel}
            <X className="size-3.5" aria-label="Clear filter" />
          </Link>
        </div>
      )}
    </>
  );

  if (filtered) {
    const { posts, nextCursor } = await listFeed(user.id, { topic, personId });
    return (
      <div className="pt-6">
        {header}
        {posts.length === 0 ? (
          <EmptyFeed filtered />
        ) : (
          posts.map((p, i) => <PostCard key={p.id} post={p} viewer={viewer} index={i} last={!nextCursor && i === posts.length - 1} />)
        )}
        {nextCursor && <LoadMore cursor={nextCursor} viewer={viewer} topic={topic} personId={personId} offset={posts.length} />}
      </div>
    );
  }

  // Home: what's new to this person first, then a clear end, then what they've
  // read in the last few days (still in full), then the older archive in one-line rows.
  const { fresh, recent, earlier, nextCursor } = await listHome(user.id);
  const newest = [...fresh, ...recent, ...earlier].map((p) => p.publishedAt).sort().at(-1) ?? null;
  return (
    <div className="pt-6">
      {header}
      <NewPostsPill key={newest ?? "none"} newest={newest} />
      {/* Stories stay up after you're caught up: watched ones keep a grey ring. */}
      <StoryTray posts={[...fresh, ...recent]} />
      {fresh.length === 0 && recent.length === 0 && earlier.length === 0 ? (
        <EmptyFeed filtered={false} />
      ) : (
        <>
          {fresh.map((p, i) => (
            <PostCard key={p.id} post={p} viewer={viewer} index={i} last={i === fresh.length - 1} />
          ))}
          <CaughtUp hadNew={fresh.length > 0} hasMore={recent.length + earlier.length > 0} />
          {recent.length > 0 && (
            <section aria-label="Read in the last few days" className="mt-10">
              <h2 className="eyebrow mb-4 text-ink/50">Already read · last 3 days</h2>
              {recent.map((p, i) => (
                <PostCard key={p.id} post={p} viewer={viewer} index={fresh.length + i} last={i === recent.length - 1} showRead />
              ))}
            </section>
          )}
          {earlier.length > 0 && (
            <section aria-label="Older posts" className="mt-10">
              <h2 className="eyebrow mb-1 text-ink/50">Older</h2>
              <div className="divide-y-2 divide-ink/10">
                {earlier.map((p) => (
                  <CompactPost key={p.id} post={p} viewer={viewer} />
                ))}
                {nextCursor && <EarlierMore cursor={nextCursor} viewer={viewer} />}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}

/** The end of what's new: the feed's line comes to rest. */
function CaughtUp({ hadNew, hasMore }: { hadNew: boolean; hasMore: boolean }) {
  return (
    <div className="flex items-center gap-4 border-t-[3px] border-ink pt-5">
      <span aria-hidden className="relative flex size-9 shrink-0 items-center justify-center rounded-full bg-lime">
        <Check className="size-5 text-ink" strokeWidth={3} />
      </span>
      <div>
        <p className="text-[22px] leading-tight font-semibold tracking-[-0.03em] text-ink">You&apos;re all caught up</p>
        <p className="mt-0.5 text-[15px] text-ink/60">
          {hadNew ? "That's everything new." : "Nothing new since you were last here."}
          {hasMore ? " Earlier posts are below." : ""}
        </p>
      </div>
    </div>
  );
}

function EmptyFeed({ filtered }: { filtered: boolean }) {
  return (
    <div className="d-card border-[3px] border-ink px-8 py-14">
      <p className="text-[28px] font-semibold tracking-[-0.03em] text-ink">{filtered ? "Nothing here yet" : "The feed is quiet"}</p>
      <p className="mt-2 max-w-sm text-[17px] text-ink/65">
        {filtered
          ? "No posts match this filter."
          : "Connect GitHub, Slack and friends and updates will start showing up."}
      </p>
    </div>
  );
}

/** Administrators only: posts taken out of the feed, most recently hidden first, each with a way back. */
async function HiddenPosts({ viewerId, viewer }: { viewerId: string; viewer: PersonDTO }) {
  const posts = await listHidden(viewerId, 50);
  return (
    <div className="pt-6">
      <div className="eyebrow mb-6 flex items-center gap-2 text-ink/60">
        Showing
        <Link href="/" className="d-shape inline-flex items-center gap-1 bg-ink py-1 pr-3 pl-2.5 text-sheet">
          Hidden posts
          <X className="size-3.5" aria-label="Back to the feed" />
        </Link>
      </div>
      {posts.length === 0 ? (
        <div className="d-card border-[3px] border-ink px-8 py-14">
          <p className="text-[28px] font-semibold tracking-[-0.03em] text-ink">Nothing hidden</p>
          <p className="mt-2 max-w-sm text-[17px] text-ink/65">Posts you hide from the feed show up here, so you can bring them back.</p>
        </div>
      ) : (
        posts.map((p, i) => <PostCard key={p.id} post={p} viewer={viewer} index={i} last={i === posts.length - 1} />)
      )}
    </div>
  );
}
