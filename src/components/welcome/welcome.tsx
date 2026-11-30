"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { ArrowLeft, ArrowRight, Check, MessageCircle, X } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { Switch } from "@/components/ui/switch";
import { DButton } from "@/components/d-button";
import { SourceIcon } from "@/components/source-icon";
import { completeWelcomeAction } from "@/app/actions";
import { providerLabel } from "./labels";
import { cn } from "@/lib/utils";
import type { WelcomeData } from "@/server/welcome";

/** Fired by "Replay the welcome" in Settings (or anywhere) to open the walkthrough from the start. */
export const OPEN_WELCOME_EVENT = "flingi:open-welcome";
const STEP_KEY = "flingi:welcome-step";
const SNOOZE_KEY = "flingi:welcome-snoozed";

const STEPS = ["Welcome", "Feed", "Digest", "Your choices", "Connect", "Done"] as const;

type Detail = WelcomeData["privateDetail"];
const DETAIL: Array<{ value: Detail; label: string; hint: string }> = [
  { value: "light", label: "Light", hint: "Just the outcome. No names, amounts or quotes from your mail or meetings." },
  { value: "balanced", label: "Balanced", hint: "The outcome and the context that explains it. Sensitive specifics left out." },
  { value: "full", label: "Full", hint: "Whatever makes the story clear, still within company and personal rules." },
];

function read(storage: () => Storage, key: string) {
  try {
    return storage().getItem(key);
  } catch {
    return null;
  }
}
function write(storage: () => Storage, key: string, value: string | null) {
  try {
    if (value === null) storage().removeItem(key);
    else storage().setItem(key, value);
  } catch {
    // private mode or blocked storage: the walkthrough still works, it just won't resume
  }
}

/**
 * The first-login walkthrough. Opens by itself until the person finishes it
 * ("Not now" hides it for this browser session only), and again whenever
 * something fires OPEN_WELCOME_EVENT. Nothing about them shares automatically
 * until they finish: the last step saves their choices and releases held stories.
 *
 * Progress survives a reload or a detour (connecting Gmail leaves the page and
 * comes back), so it picks up where they left off.
 */
export function Welcome({ data, autoOpen }: { data: WelcomeData; autoOpen: boolean }) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const [direction, setDirection] = useState(1);
  const [autoPublish, setAutoPublish] = useState(data.autoPublish);
  const [detail, setDetail] = useState<Detail>(data.privateDetail);
  const [done, setDone] = useState<{ scheduled: number; waiting: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  // First visit: open by itself, resuming at the saved step. Reading storage has to wait for the browser.
  useEffect(() => {
    if (!autoOpen || read(() => sessionStorage, SNOOZE_KEY)) return;
    const saved = Number(read(() => localStorage, STEP_KEY));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- storage is only readable after mount
    setStep(Number.isInteger(saved) && saved > 0 && saved < STEPS.length - 1 ? saved : 0);
    setOpen(true);
  }, [autoOpen]);

  useEffect(() => {
    const onOpen = () => {
      setAutoPublish(data.autoPublish);
      setDetail(data.privateDetail);
      setDone(null);
      setError(null);
      setStep(0);
      setOpen(true);
    };
    window.addEventListener(OPEN_WELCOME_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_WELCOME_EVENT, onOpen);
  }, [data.autoPublish, data.privateDetail]);

  const go = useCallback(
    (to: number) => {
      const next = Math.max(0, Math.min(STEPS.length - 1, to));
      setDirection(next >= step ? 1 : -1);
      setStep(next);
      if (!data.replay) write(() => localStorage, STEP_KEY, String(next));
    },
    [step, data.replay],
  );

  // Arrow keys move between steps, except while typing or choosing in a control.
  useEffect(() => {
    if (!open || done) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [role=radio], [role=switch]")) return;
      if (e.key === "ArrowRight" && step < STEPS.length - 1) go(step + 1);
      if (e.key === "ArrowLeft" && step > 0) go(step - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, done, step, go]);

  const close = () => {
    // Not finished on the first run: ask again next session, not on every page.
    if (!data.replay && !done) write(() => sessionStorage, SNOOZE_KEY, "1");
    setOpen(false);
  };

  const finish = () =>
    start(async () => {
      setError(null);
      const res = await completeWelcomeAction(autoPublish, detail);
      if (!res.ok) return setError(res.error);
      write(() => localStorage, STEP_KEY, null);
      write(() => sessionStorage, SNOOZE_KEY, null);
      setDone(res.data ?? { scheduled: 0, waiting: 0 });
      router.refresh();
    });

  const last = step === STEPS.length - 1;

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-ink/40 backdrop-blur-[2px] data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className={cn(
            "fixed z-50 flex flex-col bg-paper outline-none",
            // Phones: a full-height sheet. Larger screens: a card.
            "inset-0 sm:inset-auto sm:top-1/2 sm:left-1/2 sm:max-h-[min(720px,calc(100dvh-3rem))] sm:w-[min(560px,calc(100vw-3rem))] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:border-[3px] sm:border-ink sm:d-card",
          )}
        >
          <header className="flex items-center gap-3 px-5 pt-[max(1rem,env(safe-area-inset-top))] pb-2 sm:pt-4">
            <ol className="flex flex-1 items-center gap-1.5" aria-label="Walkthrough progress">
              {STEPS.map((label, i) => (
                <li key={label} className="flex-1">
                  <button
                    type="button"
                    onClick={() => !done && go(i)}
                    disabled={Boolean(done)}
                    aria-label={`Step ${i + 1}: ${label}`}
                    aria-current={i === step ? "step" : undefined}
                    className={cn("block h-[5px] w-full rounded-full transition-colors", i < step || done ? "bg-ink" : i === step ? "bg-indigo" : "bg-ink/15")}
                  />
                </li>
              ))}
            </ol>
            <DialogPrimitive.Close className="press -mr-1 rounded-full p-1.5 text-ink/60 hover:text-ink" aria-label={data.replay || done ? "Close" : "Not now"}>
              <X className="size-5" />
            </DialogPrimitive.Close>
          </header>
          <p className="eyebrow px-5 text-[10.5px] text-ink/45" aria-live="polite">
            Step {step + 1} of {STEPS.length} · {STEPS[step]}
          </p>

          <div className="relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-5 pt-4 pb-6">
            <AnimatePresence mode="wait" initial={false} custom={direction}>
              <motion.div
                key={done ? "done" : step}
                custom={direction}
                initial={{ opacity: 0, x: 24 * direction }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -24 * direction }}
                transition={{ duration: 0.18, ease: "easeOut" }}
              >
                {done ? (
                  <Finished data={data} done={done} autoPublish={autoPublish} onClose={() => setOpen(false)} />
                ) : (
                  <>
                    {step === 0 && <StepWelcome data={data} />}
                    {step === 1 && <StepFeed />}
                    {step === 2 && <StepDigest data={data} />}
                    {step === 3 && <StepChoices data={data} autoPublish={autoPublish} setAutoPublish={setAutoPublish} detail={detail} setDetail={setDetail} />}
                    {step === 4 && <StepConnect data={data} />}
                    {step === 5 && <StepReview data={data} autoPublish={autoPublish} detail={detail} onEdit={() => go(3)} />}
                  </>
                )}
              </motion.div>
            </AnimatePresence>
          </div>

          {!done && (
            <footer className="flex items-center gap-3 border-t-[3px] border-ink/10 px-5 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
              {step > 0 ? (
                <DButton tone="ghost" onClick={() => go(step - 1)} aria-label="Previous step">
                  <ArrowLeft /> Back
                </DButton>
              ) : (
                !data.replay && (
                  <DButton tone="ghost" onClick={close}>
                    Not now
                  </DButton>
                )
              )}
              {error && (
                <p role="alert" className="min-w-0 flex-1 text-[13px] text-destructive">
                  {error}
                </p>
              )}
              <span className="ml-auto" />
              {last ? (
                <DButton tone="indigo" size="md" onClick={finish} disabled={pending}>
                  {pending ? "Saving" : data.replay ? "Save" : "Finish"} <Check />
                </DButton>
              ) : (
                <DButton tone="ink" size="md" onClick={() => go(step + 1)} autoFocus>
                  {step === 0 ? "Show me" : "Next"} <ArrowRight />
                </DButton>
              )}
            </footer>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** Opens the walkthrough from anywhere, e.g. Settings. */
export function ReplayWelcomeButton() {
  return (
    <DButton onClick={() => window.dispatchEvent(new Event(OPEN_WELCOME_EVENT))}>
      Replay the welcome <ArrowRight />
    </DButton>
  );
}

function Title({ children }: { children: React.ReactNode }) {
  return (
    <DialogPrimitive.Title className="text-[30px] leading-[1.05] font-semibold tracking-[-0.04em] text-ink text-balance sm:text-[34px]">{children}</DialogPrimitive.Title>
  );
}
function Lead({ children }: { children: React.ReactNode }) {
  return <p className="mt-3 text-[17px] leading-snug text-ink/70">{children}</p>;
}
function Point({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span aria-hidden className="mt-[9px] h-[3px] w-4 shrink-0 bg-indigo" />
      <span className="text-[15.5px] leading-snug text-ink/75">
        <span className="font-semibold text-ink">{title}.</span> {children}
      </span>
    </li>
  );
}

function StepWelcome({ data }: { data: WelcomeData }) {
  return (
    <>
      <Title>{data.replay ? "How Flingi works" : `Welcome, ${data.firstName}.`}</Title>
      <Lead>Flingi reads what the team is working on and turns it into short stories, so everyone knows what&apos;s going on without another meeting.</Lead>
      <div className="mt-6">
        <h3 className="eyebrow mb-2 text-ink/50">It reads</h3>
        {data.companySources.length > 0 ? (
          <ul className="flex flex-wrap gap-2">
            {data.companySources.map((s) => (
              <li key={s.provider} className="d-shape inline-flex items-center gap-1.5 border-2 border-ink py-1 pr-3 pl-2 text-[14px] font-medium">
                <SourceIcon provider={s.provider} className="size-4" />
                {providerLabel(s.provider)}
                <span className="text-ink/45">{s.count}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[15px] text-ink/60">No company sources yet. {data.isAdmin ? "You can add them in Settings." : "An administrator adds them in Settings."}</p>
        )}
        <p className="mt-3 text-[14px] text-ink/55">Plus anything you connect yourself, like your mail or meetings. Those stay private to you until you approve a story.</p>
      </div>
      <p className="mt-6 text-[15px] text-ink/60">This takes about a minute. Nothing about you is shared automatically until you finish it.</p>
    </>
  );
}

function StepFeed() {
  return (
    <>
      <Title>The Feed: what&apos;s new</Title>
      <Lead>Everyone sees the same feed. It starts with what you haven&apos;t read.</Lead>
      <FeedSketch />
      <ul className="mt-5 space-y-3">
        <Point title="Stories">The circles at the top. Tap one to go through what&apos;s new one post at a time.</Point>
        <Point title="New posts">The last three days&apos; unread posts, in full. A post counts as read once it&apos;s been on screen for a moment.</Point>
        <Point title="Caught up">When you reach the line, that&apos;s everything new. Posts you&apos;ve read stay below for three days, then fold into one-line rows.</Point>
        <Point title="React and reply">Replies bring a post back to the top for whoever was in on it.</Point>
      </ul>
    </>
  );
}

/** A small picture of the feed, so the words have something to point at. */
function FeedSketch() {
  return (
    <div aria-hidden className="mt-5 border-[3px] border-ink bg-sheet p-4 d-card pr-8">
      <div className="flex gap-3">
        {["var(--sun)", "var(--pink)", "var(--sky)", "var(--lime)"].map((c) => (
          <span key={c} className="rounded-full bg-[conic-gradient(var(--sun),var(--pink),var(--indigo),var(--sky),var(--sun))] p-[3px]">
            <span className="block size-9 rounded-full border-2 border-sheet" style={{ background: c }} />
          </span>
        ))}
      </div>
      <div className="mt-4 flex items-center gap-2">
        <span className="size-5 rounded-full bg-sky" />
        <span className="h-2 w-16 rounded bg-ink/25" />
        <span className="eyebrow d-shape bg-indigo py-0.5 pr-2 pl-1.5 text-[9px] text-white">New</span>
      </div>
      <div className="mt-2 h-3 w-4/5 rounded bg-ink" />
      <div className="mt-1.5 h-2 w-3/5 rounded bg-ink/25" />
      <div className="mt-4 flex items-center gap-2 border-t-[3px] border-ink pt-2.5">
        <span className="flex size-5 items-center justify-center rounded-full bg-lime">
          <Check className="size-3" strokeWidth={3} />
        </span>
        <span className="text-[12px] font-semibold">You&apos;re all caught up</span>
      </div>
      <div className="mt-3 space-y-2">
        <div className="h-2 w-3/4 rounded bg-ink/15" />
        <div className="h-2 w-2/3 rounded bg-ink/15" />
      </div>
    </div>
  );
}

function StepDigest({ data }: { data: WelcomeData }) {
  const n = data.digest.pending;
  return (
    <>
      <Title>Your Digest: stories about your work</Title>
      <Lead>When Flingi writes about something you did, it comes to you first.</Lead>
      <div className="mt-5 d-card border-[3px] border-ink bg-sheet px-4 py-4 pr-8">
        <p className="text-[22px] leading-tight font-semibold tracking-[-0.03em]">
          {n === 0 ? "Nothing waiting yet." : n === 1 ? "One story about your work is waiting." : `${n} stories about your work are waiting.`}
        </p>
        <p className="mt-1 text-[14.5px] text-ink/60">
          {n === 0 ? "New ones will show up in the Digest tab, with a count." : "You'll find them in the Digest tab after this."}
        </p>
      </div>
      <ul className="mt-5 space-y-3">
        <Point title="Share or keep private">Swipe right to share, left to keep it to yourself. On a computer, use the buttons. You can edit the words first.</Point>
        <Point title="Safe updates share on their own">After a 3-hour review window, unless you step in. You choose whether that happens on the next step.</Point>
        <Point title="Some always wait for you">Anything sensitive, thin on evidence, or from a source set to manual approval never goes out without your OK.</Point>
        <Point title="Your private sources stay private">Mail, meetings and CRM notes are only ever used for stories you can review, at the level of detail you choose.</Point>
      </ul>
    </>
  );
}

function StepChoices({
  data,
  autoPublish,
  setAutoPublish,
  detail,
  setDetail,
}: {
  data: WelcomeData;
  autoPublish: boolean;
  setAutoPublish: (v: boolean) => void;
  detail: Detail;
  setDetail: (v: Detail) => void;
}) {
  return (
    <>
      <Title>Your choices</Title>
      <Lead>You can change both any time in Settings.</Lead>

      <div className="mt-5 flex items-start gap-4 d-card border-[3px] border-ink bg-sheet px-4 py-4 pr-8">
        <div className="min-w-0 flex-1">
          <label htmlFor="welcome-auto" className="text-[17px] font-semibold">
            Share safe updates automatically
          </label>
          <p className="mt-1 text-[14.5px] text-ink/60">
            {autoPublish
              ? "Safe stories about your work share after a 3-hour review window unless you step in."
              : "Everything waits in your Digest until you share it."}
          </p>
          {data.digest.heldForWelcome > 0 && (
            <p className="mt-2 text-[14px] font-medium text-indigo">
              {data.digest.heldForWelcome === 1 ? "One story is" : `${data.digest.heldForWelcome} stories are`} on hold until you finish.
              {autoPublish ? " With this on, the 3 hours start when you do." : " With this off, they'll wait for you."}
            </p>
          )}
        </div>
        <Switch id="welcome-auto" checked={autoPublish} onCheckedChange={setAutoPublish} className="mt-1" />
      </div>

      <fieldset className="mt-5">
        <legend className="text-[17px] font-semibold">How much stories may say from your private sources</legend>
        <p className="mt-1 text-[14.5px] text-ink/60">Mail, meetings and CRM. Work that&apos;s already public to the company, like GitHub and public Slack channels, isn&apos;t affected.</p>
        <div role="radiogroup" aria-label="Detail from private sources" className="mt-3 space-y-2">
          {DETAIL.map((d) => (
            <button
              key={d.value}
              type="button"
              role="radio"
              aria-checked={detail === d.value}
              onClick={() => setDetail(d.value)}
              className={cn(
                "flex w-full items-start gap-3 border-[3px] px-3.5 py-3 text-left transition-colors d-shape pr-8",
                detail === d.value ? "border-ink bg-ink text-sheet" : "border-ink/15 bg-sheet hover:border-ink/40",
              )}
            >
              <span className={cn("mt-1 flex size-4 shrink-0 items-center justify-center rounded-full border-2", detail === d.value ? "border-sheet" : "border-ink/40")}>
                {detail === d.value && <span className="size-2 rounded-full bg-lime" />}
              </span>
              <span>
                <span className="block text-[15.5px] font-semibold">{d.label}</span>
                <span className={cn("block text-[14px]", detail === d.value ? "text-sheet/75" : "text-ink/60")}>{d.hint}</span>
              </span>
            </button>
          ))}
        </div>
      </fieldset>
    </>
  );
}

function StepConnect({ data }: { data: WelcomeData }) {
  const { github, personal } = data;
  return (
    <>
      <Title>Get credit for your work</Title>
      <Lead>Flingi can only write about your work when it knows which accounts are yours.</Lead>
      <ul className="mt-5 space-y-3">
        <ConnectRow provider="GITHUB" title="GitHub" ok={github.logins.length > 0}>
          {github.logins.length > 0 ? (
            <>Your pull requests are credited to you as {github.logins.map((l) => `@${l}`).join(", ")}.</>
          ) : data.isAdmin ? (
            <>
              Not linked yet, so your pull requests show under the repository name.{" "}
              <Link href="/settings#github-people" className="font-semibold text-indigo underline-offset-2 hover:underline">
                Link yourself in Settings
              </Link>
              .
            </>
          ) : (
            <>Not linked yet, so your pull requests show under the repository name. Ask an administrator to link your GitHub username in Settings.</>
          )}
          {data.isAdmin && github.unlinkedAuthors > 0 && (
            <span className="mt-1 block text-ink/55">
              As an administrator: {github.unlinkedAuthors} GitHub {github.unlinkedAuthors === 1 ? "author isn't" : "authors aren't"} linked to anyone yet.
            </span>
          )}
        </ConnectRow>
        <ConnectRow provider="SLACK" title="Slack" ok>
          Messages in the company&apos;s public channels are matched to you by your work email.
        </ConnectRow>
        {personal.slackDmsAvailable && (
          <ConnectRow provider="SLACK" title="Slack direct messages" ok={personal.slackDmsConnected}>
            {personal.slackDmsConnected ? (
              "Connected. Stories from your DMs always wait for your OK."
            ) : (
              <>
                Optional. Decisions made in your DMs and group DMs become stories that always wait for your OK.{" "}
                <a href="/api/connect/slack" className="font-semibold text-indigo underline-offset-2 hover:underline">
                  Connect Slack DMs
                </a>{" "}
                <span className="text-ink/50">(you&apos;ll come back here)</span>
              </>
            )}
          </ConnectRow>
        )}
        {personal.gmailAvailable && (
          <ConnectRow provider="GMAIL" title="Gmail" ok={personal.gmailConnected}>
            {personal.gmailConnected ? (
              "Connected. Stories from your mail come to your Digest for review."
            ) : (
              <>
                Optional. Customer and partner threads become stories you review first.{" "}
                <a href="/api/connect/gmail" className="font-semibold text-indigo underline-offset-2 hover:underline">
                  Connect Gmail
                </a>{" "}
                <span className="text-ink/50">(you&apos;ll come back here)</span>
              </>
            )}
          </ConnectRow>
        )}
        <ConnectRow provider="READAI" title="Read.ai meetings" ok={personal.readaiConnected}>
          {personal.readaiConnected ? (
            "Connected. Meeting outcomes come to your Digest for review."
          ) : (
            <>
              Optional. Meeting outcomes become stories you review first.{" "}
              <Link href="/settings#connections" className="font-semibold text-indigo underline-offset-2 hover:underline">
                Set it up in Settings
              </Link>
            </>
          )}
        </ConnectRow>
      </ul>
    </>
  );
}

function ConnectRow({ provider, title, ok, children }: { provider: string; title: string; ok: boolean; children: React.ReactNode }) {
  return (
    <li className="flex gap-3 border-b-[3px] border-ink/10 pb-3">
      <span className={cn("mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full", ok ? "bg-lime" : "bg-ink/10")}>
        <SourceIcon provider={provider} className="size-4" />
      </span>
      <span className="min-w-0 text-[15px] leading-snug text-ink/75">
        <span className="flex items-center gap-1.5 font-semibold text-ink">
          {title} {ok && <Check className="size-4" strokeWidth={3} aria-label="Done" />}
        </span>
        {children}
      </span>
    </li>
  );
}

function StepReview({ data, autoPublish, detail, onEdit }: { data: WelcomeData; autoPublish: boolean; detail: Detail; onEdit: () => void }) {
  return (
    <>
      <Title>{data.replay ? "That's the tour" : "Ready when you are"}</Title>
      <Lead>{data.replay ? "Save to keep these choices." : "Finish to save your choices and start reading."}</Lead>
      <dl className="mt-5 divide-y-[3px] divide-ink/10 d-card border-[3px] border-ink bg-sheet px-4 pr-8">
        <div className="py-3">
          <dt className="eyebrow text-[10.5px] text-ink/50">Automatic sharing</dt>
          <dd className="mt-0.5 text-[16px] font-medium">{autoPublish ? "On, after a 3-hour review window" : "Off. Everything waits for you"}</dd>
        </div>
        <div className="py-3">
          <dt className="eyebrow text-[10.5px] text-ink/50">Detail from private sources</dt>
          <dd className="mt-0.5 text-[16px] font-medium">{DETAIL.find((d) => d.value === detail)?.label}</dd>
        </div>
      </dl>
      <button type="button" onClick={onEdit} className="mt-2 text-[14px] font-medium text-indigo underline-offset-2 hover:underline">
        Change these
      </button>
      <ul className="mt-5 space-y-3">
        <Point title="Your own rules">In Settings you can list things stories about you must never mention.</Point>
        <Point title="Post something yourself">The pencil at the top writes a post with you, from a sentence or two.</Point>
        <Point title="See this again">Settings has a button to replay this walkthrough.</Point>
      </ul>
    </>
  );
}

function Finished({ data, done, autoPublish, onClose }: { data: WelcomeData; done: { scheduled: number; waiting: number }; autoPublish: boolean; onClose: () => void }) {
  const total = done.scheduled + done.waiting;
  return (
    <div className="pt-4">
      <span aria-hidden className="flex size-14 items-center justify-center rounded-full bg-lime">
        <Check className="size-7" strokeWidth={3} />
      </span>
      <div className="mt-5">
        <Title>{data.replay ? "Saved." : "You're all set."}</Title>
      </div>
      <Lead>
        {total === 0
          ? "Nothing about your work is waiting right now. When there is, the Digest tab will show a count."
          : done.scheduled > 0
            ? `${done.scheduled === 1 ? "One story shares" : `${done.scheduled} stories share`} on ${done.scheduled === 1 ? "its" : "their"} own ${data.replay ? (done.scheduled === 1 ? "after its review window" : "after their review window") : "in about 3 hours"} unless you step in${done.waiting > 0 ? `, and ${done.waiting} ${done.waiting === 1 ? "waits" : "wait"} for your OK` : ""}.`
            : `${done.waiting === 1 ? "One story waits" : `${done.waiting} stories wait`} in your Digest for your OK${autoPublish ? "" : ". Nothing shares automatically"}.`}
      </Lead>
      <div className="mt-8 flex flex-wrap gap-3">
        {total > 0 && (
          <Link href="/digest" onClick={onClose} className="d-shape press inline-flex h-11 items-center gap-1.5 border-2 border-indigo bg-indigo pr-5 pl-4 text-[15px] font-medium text-white">
            Open my Digest <ArrowRight className="size-4" />
          </Link>
        )}
        <Link
          href="/"
          onClick={onClose}
          className={cn(
            "d-shape press inline-flex h-11 items-center gap-1.5 border-2 pr-5 pl-4 text-[15px] font-medium",
            total > 0 ? "border-ink text-ink" : "border-ink bg-ink text-sheet",
          )}
        >
          <MessageCircle className="size-4" /> Read the feed
        </Link>
      </div>
    </div>
  );
}
