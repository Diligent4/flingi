"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { motion, AnimatePresence, animate, useMotionValue, useTransform, type PanInfo } from "motion/react";
import { Check, EyeOff, Pencil, Send } from "lucide-react";
import { MentionTextarea } from "@/components/mentions/mention-textarea";
import { MentionText } from "@/components/mentions/mention-text";
import { Visual } from "@/components/visuals/visual";
import { DButton } from "@/components/d-button";
import { formatCountdown, useNow } from "@/components/time";
import { Bullets, SourceList, WhyItMatters } from "@/components/feed/story-parts";
import { editSuggestionAction, keepPrivateAction, shareNowAction } from "@/app/actions";
import type { SuggestionDTO } from "@/lib/dto";
import { cn } from "@/lib/utils";

function Countdown({ publishAt }: { publishAt: string }) {
  const now = useNow(15_000);
  const ms = new Date(publishAt).getTime() - now;
  return <span suppressHydrationWarning>{ms > 0 ? `Auto-shares in ${formatCountdown(ms)}` : "Sharing now"}</span>;
}

/** Phones get swipe gestures; larger screens use the buttons. */
function useIsPhone() {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)");
    const update = () => setPhone(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return phone;
}

const SWIPE_DISTANCE = 110;
const SWIPE_VELOCITY = 650;
/** How far off-screen a swiped card flies, and where a card brought back slides in from. */
const OFFSCREEN = 640;

export type SwipeKind = "share" | "private";

type Mode = "view" | "edit";

/**
 * `notice` is shown above the buttons, e.g. a warning before sharing something kept private.
 * Swiping is on only with `onSwipe`: the card flies off and hands the decision to the list, which holds it for undo.
 * `enterFrom` slides the card back in from the side it left by; `initialError` is why it came back.
 */
export function SuggestionCard({
  suggestion,
  notice,
  onSwipe,
  enterFrom,
  initialError,
}: {
  suggestion: SuggestionDTO;
  notice?: React.ReactNode;
  onSwipe?: (kind: SwipeKind, revision: number) => void;
  enterFrom?: SwipeKind;
  initialError?: string;
}) {
  const [s, setS] = useState(suggestion);
  const [mode, setMode] = useState<Mode>("view");
  const [expanded, setExpanded] = useState(false);
  const [done, setDone] = useState<null | { kind: "shared"; postId: string } | { kind: "private" }>(null);
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [pending, startTransition] = useTransition();
  const phone = useIsPhone();
  const x = useMotionValue(0);
  const shareReveal = useTransform(x, [0, SWIPE_DISTANCE], [0, 1]);
  const hideReveal = useTransform(x, [-SWIPE_DISTANCE, 0], [1, 0]);
  const tilt = useTransform(x, [-300, 0, 300], [-3, 0, 3]);
  const [form, setForm] = useState({ headline: s.headline, summary: s.summary, body: s.body, whyItMatters: s.whyItMatters ?? "" });
  const share = () =>
    startTransition(async () => {
      const res = await shareNowAction(s.id, s.revision);
      if (res.ok) setDone({ kind: "shared", postId: res.data! });
      else {
        setError(res.error);
        void animate(x, 0);
      }
    });

  const hide = () =>
    startTransition(async () => {
      const res = await keepPrivateAction(s.id);
      if (res.ok) setDone({ kind: "private" });
      else {
        setError(res.error);
        void animate(x, 0);
      }
    });

  useEffect(() => {
    if (!enterFrom) return;
    x.set(enterFrom === "share" ? OFFSCREEN : -OFFSCREEN);
    void animate(x, 0, { type: "spring", duration: 0.45, bounce: 0.25 });
  }, [enterFrom, x]);

  const save = () =>
    startTransition(async () => {
      const res = await editSuggestionAction(s.id, s.revision, { ...form, whyItMatters: form.whyItMatters.trim() || null });
      if (!res.ok) return setError(res.error);
      setError(null);
      setS({
        ...s,
        ...form,
        whyItMatters: form.whyItMatters.trim() || null,
        revision: res.data!.revision,
        status: res.data!.status as SuggestionDTO["status"],
        publishAt: res.data!.status === "SCHEDULED" ? s.publishAt : null,
        approvalReason: res.data!.status === "NEEDS_APPROVAL" && s.status !== "NEEDS_APPROVAL" ? "Your edit may contain sensitive information" : s.approvalReason,
      });
      setMode("view");
    });

  if (done) {
    return (
      <motion.div
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        className={cn("d-shape flex items-center gap-3 py-3 pr-6 pl-4 text-[15px]", done.kind === "shared" ? "bg-indigo text-white" : "bg-ink text-sheet")}
      >
        {done.kind === "shared" ? <Check className="size-4 shrink-0" strokeWidth={3} /> : <EyeOff className="size-4 shrink-0" />}
        <span className="min-w-0 flex-1 truncate">
          <MentionText text={s.headline} mentions={s.mentions} link={false} />
        </span>
        {done.kind === "shared" ? (
          <Link href={`/p/${done.postId}`} className="eyebrow shrink-0 underline underline-offset-4">
            View
          </Link>
        ) : (
          <span className="eyebrow shrink-0 opacity-70">Private</span>
        )}
      </motion.div>
    );
  }

  const needsOk = s.status === "NEEDS_APPROVAL";
  // Kept private earlier and opened again to share: buttons only, no swiping it private twice.
  const isPrivate = s.status === "PRIVATE";
  const swipeable = !!onSwipe && phone && mode === "view" && !pending && !isPrivate;

  const onDragEnd = (_: unknown, info: PanInfo) => {
    const right = info.offset.x > SWIPE_DISTANCE || info.velocity.x > SWIPE_VELOCITY;
    const left = info.offset.x < -SWIPE_DISTANCE || info.velocity.x < -SWIPE_VELOCITY;
    if (right) void animate(x, OFFSCREEN, { duration: 0.18 }).then(() => onSwipe?.("share", s.revision));
    else if (left) void animate(x, -OFFSCREEN, { duration: 0.18 }).then(() => onSwipe?.("private", s.revision));
    else void animate(x, 0, { type: "spring", bounce: 0.3 });
  };

  return (
    <div className="relative">
      {swipeable && (
        <>
          <motion.div aria-hidden style={{ opacity: shareReveal }} className="d-card absolute inset-0 flex items-center gap-2 bg-indigo pl-6 text-[17px] font-semibold text-white">
            <Send className="size-5" /> Share
          </motion.div>
          <motion.div aria-hidden style={{ opacity: hideReveal }} className="d-card absolute inset-0 flex items-center justify-end gap-2 bg-ink pr-10 text-[17px] font-semibold text-sheet">
            Keep private <EyeOff className="size-5" />
          </motion.div>
        </>
      )}
      <motion.article
        drag={swipeable ? "x" : false}
        dragDirectionLock
        dragConstraints={{ left: 0, right: 0 }}
        dragElastic={0.9}
        onDragEnd={onDragEnd}
        style={{ x, rotate: tilt }}
        className="d-card relative touch-pan-y border-[3px] border-ink bg-sheet"
      >
        <div className="py-5 pr-10 pl-5 sm:pr-12 sm:pl-6">
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <span className={cn("d-shape inline-flex h-8 items-center py-1 pr-4 pl-3 text-[13.5px] font-medium", isPrivate ? "bg-ink text-sheet" : needsOk ? "bg-sun text-ink" : "bg-indigo text-white")}>
              {isPrivate ? "Kept private" : needsOk ? "Needs your OK" : s.publishAt ? <Countdown publishAt={s.publishAt} /> : "Scheduled"}
            </span>
            <span className="eyebrow text-ink/50">{s.sourceLabel}</span>
          </div>

          {mode === "edit" ? (
            <div className="space-y-4">
              <Field label="Headline">
                <MentionTextarea value={form.headline} onChange={(headline) => setForm({ ...form, headline })} rows={1} className={cn(input, "min-h-0 text-[22px] font-semibold tracking-[-0.02em]")} />
              </Field>
              <Field label="One-liner">
                <MentionTextarea value={form.summary} onChange={(summary) => setForm({ ...form, summary })} rows={2} className={input} />
              </Field>
              <Field label="Why it matters">
                <MentionTextarea value={form.whyItMatters} onChange={(whyItMatters) => setForm({ ...form, whyItMatters })} rows={1} className={input} />
              </Field>
              <Field label="Details, one per line">
                <MentionTextarea value={form.body} onChange={(body) => setForm({ ...form, body })} rows={5} className={input} />
              </Field>
            </div>
          ) : (
            <>
              <button type="button" onClick={() => setExpanded((x) => !x)} className="block w-full text-left" aria-expanded={expanded}>
                <h2 className="text-[25px] leading-[1.1] font-semibold tracking-[-0.03em] text-ink text-pretty">
                  <MentionText text={s.headline} mentions={s.mentions} link={false} />
                </h2>
                <p className="mt-2 text-[17px] leading-snug text-ink/65">
                  <MentionText text={s.summary} mentions={s.mentions} link={false} />
                </p>
              </button>
              {needsOk && s.approvalReason && <p className="eyebrow mt-3 text-ink/60">{s.approvalReason}</p>}
              {s.visual && (
                <div className="mt-5">
                  <Visual spec={s.visual} compact={!expanded} index={needsOk ? 5 : 0} />
                </div>
              )}
              <AnimatePresence initial={false}>
                {expanded && (
                  <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
                    <div className="space-y-5 pt-6">
                      {s.whyItMatters && <WhyItMatters text={s.whyItMatters} mentions={s.mentions} />}
                      {s.body && <Bullets text={s.body} mentions={s.mentions} />}
                      <SourceList evidence={s.evidence} />
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </>
          )}
          {notice && mode === "view" && <div className="mt-4">{notice}</div>}
          {error && <p className="eyebrow mt-3 text-destructive">{error}</p>}

          <footer className="mt-5 flex flex-wrap items-center gap-2">
            {mode === "edit" ? (
              <>
                <DButton tone="indigo" size="md" onClick={save} disabled={pending}>
                  Save
                </DButton>
                <DButton size="md" onClick={() => setMode("view")} disabled={pending}>
                  Cancel
                </DButton>
              </>
            ) : (
              <>
                <DButton tone="indigo" size="md" onClick={share} disabled={pending} className={isPrivate ? undefined : "max-sm:sr-only"}>
                  <Send /> Share now
                </DButton>
                <DButton size="md" onClick={() => setMode("edit")} disabled={pending}>
                  <Pencil /> Edit
                </DButton>
                {!isPrivate && (
                  <DButton size="md" onClick={hide} disabled={pending} className="max-sm:sr-only">
                    <EyeOff /> Keep private
                  </DButton>
                )}
                <button type="button" onClick={() => setExpanded((e) => !e)} className="eyebrow ml-auto py-2 text-ink/55 hover:text-ink" aria-expanded={expanded}>
                  {expanded ? "Less" : "More"}
                </button>
              </>
            )}
          </footer>
        </div>
      </motion.article>
    </div>
  );
}

const input = "rounded-none border-0 border-b-[3px] border-ink/20 bg-transparent px-0 text-[17px] shadow-none focus-visible:border-indigo focus-visible:ring-0 resize-none";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="eyebrow mb-1 block text-ink/55">{label}</span>
      {children}
    </label>
  );
}
