import Link from "next/link";
import { cn } from "@/lib/utils";
import { UpdateTrigger } from "@/components/update/update-trigger";
import { getRunStatus } from "@/server/run-status";
import { DigestList } from "@/components/digest/digest-list";
import { RecentPrivate } from "@/components/digest/recent-private";
import { requireUser } from "@/server/session";
import { listDigest } from "@/server/feed";
import { runDueJobs } from "@/server/publishing";
import { MentionText } from "@/components/mentions/mention-text";

export default async function DigestPage() {
  const user = await requireUser();
  await runDueJobs().catch((err) => console.error("runDueJobs", err));
  const [{ pending, recent }, run] = await Promise.all([
    listDigest(user.id),
    getRunStatus(),
  ]);
  const scheduled = pending.filter((s) => s.status === "SCHEDULED").length;

  return (
    <div className="space-y-8 pt-6">
      <div>
        <div className="mb-4">
          <UpdateTrigger initial={run} canTrigger={user.role === "ADMIN"} />
        </div>
        <h1 className="text-[40px] leading-[1.02] font-semibold tracking-[-0.04em] sm:text-[48px]">
          {pending.length === 0
            ? "All clear."
            : pending.length === 1
              ? "One update from your work."
              : `${pending.length} updates from your work.`}
        </h1>
        <p className="mt-2 text-[17px] text-ink/60">
          {pending.length === 0
            ? "New suggestions land here."
            : scheduled > 0
              ? `${scheduled === 1 ? (pending.length === 1 ? "It shares" : "One shares") : `${scheduled} share`} on ${scheduled === 1 ? "its" : "their"} own unless you step in.`
              : "Nothing goes out without your OK."}
        </p>
        {pending.length > 0 && (
          <p className="eyebrow mt-4 flex items-center gap-2 text-ink/50 sm:hidden">
            <span aria-hidden className="h-[3px] w-5 bg-indigo" />
            Swipe right to share · left to keep private
          </p>
        )}
      </div>

      <DigestList pending={pending}>
        {recent.length > 0 && (
          <section className="pt-4">
            <h2 className="eyebrow mb-2 text-ink/50">Recently</h2>
            <ul>
              {recent.map((s) =>
                s.status === "PRIVATE" ? (
                  <RecentPrivate
                    key={s.id}
                    id={s.id}
                    headline={s.headline}
                    mentions={s.mentions}
                  />
                ) : (
                  <li
                    key={s.id}
                    className="flex items-center gap-3 border-b-[3px] border-ink/10 py-3 text-[16px]"
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "h-[3px] w-4 shrink-0",
                        s.status === "PUBLISHED" && !s.postOut
                          ? "bg-indigo"
                          : "bg-ink/30",
                      )}
                    />
                    <span className="min-w-0 flex-1 truncate">
                      <MentionText
                        text={s.headline}
                        mentions={s.mentions}
                        link={false}
                      />
                    </span>
                    {s.postId && s.postOut ? (
                      <Link
                        href={`/p/${s.postId}`}
                        className="eyebrow shrink-0 text-ink/45 hover:text-ink"
                      >
                        {s.postOut === "unshared"
                          ? "Unshared"
                          : "Hidden by an admin"}
                      </Link>
                    ) : s.postId ? (
                      <Link
                        href={`/p/${s.postId}`}
                        className="eyebrow shrink-0 text-indigo"
                      >
                        Shared
                      </Link>
                    ) : (
                      <span className="eyebrow shrink-0 text-ink/45">
                        Private
                      </span>
                    )}
                  </li>
                ),
              )}
            </ul>
          </section>
        )}
      </DigestList>
    </div>
  );
}
