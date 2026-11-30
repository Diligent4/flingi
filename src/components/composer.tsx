"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, LoaderCircle, PenLine } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { DButton } from "@/components/d-button";
import { Textarea } from "@/components/ui/textarea";
import { MentionTextarea } from "@/components/mentions/mention-textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SourceIcon } from "@/components/source-icon";
import { publishPostAction } from "@/app/actions";
import type { ManualDraft, ManualReference } from "@/server/manual";
import type { DraftEvent } from "@/app/api/compose/draft/route";
import { cn } from "@/lib/utils";

type Phase =
  | { kind: "idle" }
  | { kind: "finding"; startedAt: number }
  | { kind: "writing"; startedAt: number; references: ManualReference[]; scope: string | null }
  /** The page was closed or reloaded while drafting; the intent is kept so it can be tried again. */
  | { kind: "interrupted" };

interface Saved {
  intent: string;
  draft: ManualDraft | null;
  interrupted: boolean;
}

const EMPTY_DRAFT: ManualDraft = { headline: "", summary: "", body: "", whyItMatters: null, visual: null, topics: [], references: [], note: null };

/** Per person, in this browser only: drafts can carry text from someone's private sources. */
const storageKey = (viewerId: string) => `flingi:composer:${viewerId}`;

function load(viewerId: string): Saved | null {
  try {
    const raw = localStorage.getItem(storageKey(viewerId));
    return raw ? (JSON.parse(raw) as Saved) : null;
  } catch {
    return null;
  }
}

function store(viewerId: string, saved: Saved | null) {
  try {
    if (!saved || (!saved.intent.trim() && !saved.draft)) localStorage.removeItem(storageKey(viewerId));
    else localStorage.setItem(storageKey(viewerId), JSON.stringify(saved));
  } catch {}
}

/**
 * Deliberately small entry point. Most posts should come from the automatic pipeline.
 *
 * Drafting keeps going when the dialog is closed, and the intent and draft are kept in this
 * browser until the post is shared or discarded, so nothing is lost to a stray tap or a reload.
 */
export function Composer({ aiAvailable, viewerId }: { aiAvailable: boolean; viewerId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [intent, setIntent] = useState("");
  const [draft, setDraft] = useState<ManualDraft | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [publishing, startTransition] = useTransition();
  const [restored, setRestored] = useState(false);
  // Each draft request gets a number; a reply to anything but the latest is ignored.
  const request = useRef(0);
  const abort = useRef<AbortController | null>(null);
  const drafting = phase.kind === "finding" || phase.kind === "writing";

  // Restore after mount (browser storage isn't available while rendering on the server).
  useEffect(() => {
    const saved = load(viewerId);
    if (saved) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- storage is only readable after mount
      setIntent(saved.intent);
      setDraft(saved.draft);
      if (saved.interrupted && !saved.draft) setPhase({ kind: "interrupted" });
    }
    setRestored(true);
  }, [viewerId]);

  // Save as things change. A draft in progress is saved as interrupted: if this page goes away,
  // the request goes with it, and the next visit offers to try again rather than redrafting (and billing) on its own.
  useEffect(() => {
    if (!restored) return;
    store(viewerId, { intent, draft, interrupted: drafting || phase.kind === "interrupted" });
  }, [viewerId, restored, intent, draft, drafting, phase.kind]);

  useEffect(() => () => abort.current?.abort(), []);

  const clear = useCallback(() => {
    request.current++;
    abort.current?.abort();
    abort.current = null;
    setIntent("");
    setDraft(null);
    setPhase({ kind: "idle" });
    setError(null);
  }, []);

  const stop = () => {
    request.current++;
    abort.current?.abort();
    abort.current = null;
    setPhase({ kind: "idle" });
  };

  const startDraft = async () => {
    const mine = ++request.current;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setError(null);
    setPhase({ kind: "finding", startedAt: Date.now() });
    const fail = (message: string) => {
      if (request.current !== mine) return;
      setPhase({ kind: "idle" });
      setError(message);
    };
    try {
      const res = await fetch("/api/compose/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ intent }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        return fail(body?.error ?? "Something went wrong while drafting. Please try again.");
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line || request.current !== mine) continue;
          const event = JSON.parse(line) as DraftEvent;
          if (event.type === "found") setPhase((p) => ({ kind: "writing", startedAt: p.kind === "finding" ? p.startedAt : Date.now(), references: event.references, scope: event.scope }));
          else if (event.type === "error") return fail(event.error);
          else {
            setDraft(event.draft);
            setPhase({ kind: "idle" });
            abort.current = null;
            return;
          }
        }
      }
      fail("Drafting stopped before it finished. Please try again.");
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      fail("Couldn't reach Flingi. Check your connection and try again.");
    }
  };

  const publish = () =>
    startTransition(async () => {
      if (!draft) return;
      const res = await publishPostAction({
        headline: draft.headline,
        summary: draft.summary,
        body: draft.body,
        whyItMatters: draft.whyItMatters,
        visual: draft.visual,
        topics: draft.topics,
        referenceIds: draft.references.map((r) => r.id),
      });
      if (!res.ok) return setError(res.error);
      setOpen(false);
      clear();
      router.push(`/p/${res.data}`);
    });

  const status = drafting ? "Drafting your post" : draft ? "Your draft is waiting" : null;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DialogTrigger asChild>
            <button
              type="button"
              aria-label={status ? `Write a post (${status.toLowerCase()})` : "Write a post"}
              className="d-shape press relative inline-flex h-9 items-center justify-center gap-1.5 border-2 border-ink pr-3.5 pl-2.5 text-[14px] font-medium text-ink hover:bg-ink hover:text-sheet"
            >
              {drafting ? <LoaderCircle className="size-4 animate-spin" /> : <PenLine className="size-4" />}
              <span className="hidden sm:inline">{drafting ? "Drafting" : "Write"}</span>
              {draft && !drafting && <span aria-hidden className="absolute -top-1 -right-1 size-2.5 rounded-full border-2 border-sheet bg-indigo" />}
            </button>
          </DialogTrigger>
        </TooltipTrigger>
        <TooltipContent>{status ?? "Write a post"}</TooltipContent>
      </Tooltip>
      <DialogContent className="d-card max-h-[90dvh] overflow-y-auto border-[3px] border-ink bg-sheet pr-10 shadow-none sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-[26px] font-semibold tracking-[-0.03em]">Write a post</DialogTitle>
          <DialogDescription>
            {drafting
              ? "You can close this while Flingi works. The draft will be waiting here."
              : aiAvailable
                ? "Describe what you want to share. Flingi will look through your connected sources and draft it."
                : "Describe what you want to share. Flingi will find related records you can cite."}
          </DialogDescription>
        </DialogHeader>

        {drafting ? (
          <DraftProgress intent={intent} phase={phase} aiAvailable={aiAvailable} onStop={stop} />
        ) : !draft ? (
          <div className="space-y-3">
            {phase.kind === "interrupted" && (
              <p className="d-shape bg-sun py-2 pr-5 pl-3 text-[15px] text-ink">The last draft didn&apos;t finish because the page was closed. Your words are still here.</p>
            )}
            <Textarea value={intent} onChange={(e) => setIntent(e.target.value)} placeholder="For example: the new execution recovery improvement" rows={2} autoFocus />
            <div className="flex justify-end gap-2">
              <DButton
                onClick={() => {
                  setPhase({ kind: "idle" });
                  setDraft(EMPTY_DRAFT);
                }}
              >
                Write it myself
              </DButton>
              <DButton tone="indigo" onClick={startDraft} disabled={intent.trim().length < 3}>
                {phase.kind === "interrupted" ? "Try again" : aiAvailable ? "Draft it" : "Find sources"}
              </DButton>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {draft.note && <p className="d-shape bg-sun py-2 pr-5 pl-3 text-[15px] text-ink">{draft.note}</p>}
            <MentionTextarea value={draft.headline} onChange={(headline) => setDraft({ ...draft, headline })} placeholder="Headline" rows={1} className="min-h-0 resize-none rounded-none border-0 border-b-[3px] border-ink/20 px-0 text-[21px] font-semibold shadow-none focus-visible:border-indigo focus-visible:ring-0" />
            <MentionTextarea value={draft.summary} onChange={(summary) => setDraft({ ...draft, summary })} placeholder="What happened, in a few sentences. @ mentions someone" rows={3} />
            <MentionTextarea
              value={draft.whyItMatters ?? ""}
              onChange={(why) => setDraft({ ...draft, whyItMatters: why || null })}
              placeholder="Why it matters (optional)"
              rows={2}
            />
            <MentionTextarea value={draft.body} onChange={(body) => setDraft({ ...draft, body })} placeholder="More detail (optional)" rows={4} />
            {draft.references.length > 0 && (
              <div>
                <div className="eyebrow mb-1 text-muted-foreground">Will cite</div>
                <ul className="space-y-1">
                  {draft.references.map((r) => (
                    <li key={r.id} className="flex items-center gap-2 text-[13px] text-muted-foreground">
                      <SourceIcon provider={r.provider} />
                      <span className="truncate">{r.title}</span>
                      <button type="button" className="ml-auto text-[12px] hover:text-foreground" onClick={() => setDraft({ ...draft, references: draft.references.filter((x) => x.id !== r.id) })}>
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="flex items-center justify-end gap-2 pt-1">
              <DButton onClick={() => setDraft(null)} disabled={publishing}>
                Back
              </DButton>
              <DButton tone="indigo" onClick={publish} disabled={publishing || draft.headline.trim().length < 4 || draft.summary.trim().length < 10}>
                {publishing ? "Sharing" : "Share with the team"}
              </DButton>
            </div>
          </div>
        )}
        {error && <p className="text-[13px] text-destructive">{error}</p>}
      </DialogContent>
    </Dialog>
  );
}

function useElapsed(since: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return Math.max(0, Math.floor((now - since) / 1000));
}

function DraftProgress({ intent, phase, aiAvailable, onStop }: { intent: string; phase: Extract<Phase, { startedAt: number }>; aiAvailable: boolean; onStop: () => void }) {
  const seconds = useElapsed(phase.startedAt);
  const references = phase.kind === "writing" ? phase.references : null;
  // With nothing found there is nothing to write from; the answer is on its way.
  const writes = aiAvailable && references?.length !== 0;
  return (
    <div className="space-y-4" aria-live="polite">
      <p className="border-l-[3px] border-ink/20 pl-3 text-[15px] text-ink/70">{intent}</p>
      <ol className="space-y-3">
        <Step state={references ? "done" : "active"} label={references ? foundLabel(references.length, phase.kind === "writing" ? phase.scope : null) : "Searching your connected sources"}>
          {references && references.length > 0 && (
            <ul className="mt-1.5 space-y-1">
              {references.map((r) => (
                <li key={r.id} className="flex items-center gap-2 text-[13px] text-muted-foreground">
                  <SourceIcon provider={r.provider} />
                  <span className="truncate">{r.title}</span>
                </li>
              ))}
            </ul>
          )}
        </Step>
        {writes && <Step state={references ? "active" : "waiting"} label="Writing the draft" />}
      </ol>
      {references && writes && (
        <div aria-hidden className="space-y-2.5">
          <div className="h-6 w-3/4 animate-pulse rounded-sm bg-ink/10" />
          <div className="h-3.5 w-full animate-pulse rounded-sm bg-ink/8" />
          <div className="h-3.5 w-11/12 animate-pulse rounded-sm bg-ink/8" />
          <div className="h-3.5 w-2/3 animate-pulse rounded-sm bg-ink/8" />
        </div>
      )}
      <div className="flex items-center justify-between gap-2 pt-1">
        <span className="text-[13px] text-ink/50 tabular-nums">{seconds} s</span>
        <DButton onClick={onStop}>Stop</DButton>
      </div>
    </div>
  );
}

/** "Found 2 Read.ai records from today", or plain "records" when the request named no source or time. */
function foundLabel(n: number, scope: string | null) {
  const what = scope ?? "records";
  if (n === 0) return scope ? `No ${what}` : "No matching records found";
  return `Found ${n} ${n === 1 ? what.replace(/\brecords\b/, "record") : what}`;
}

function Step({ state, label, children }: { state: "waiting" | "active" | "done"; label: string; children?: React.ReactNode }) {
  return (
    <li className="flex gap-2.5">
      <span className={cn("mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full", state === "done" ? "bg-indigo text-white" : "border-2 border-ink/20")}>
        {state === "done" ? <Check className="size-3" strokeWidth={3} /> : state === "active" ? <LoaderCircle className="size-3.5 animate-spin text-indigo" /> : null}
      </span>
      <div className="min-w-0 flex-1">
        <div className={cn("text-[15px]", state === "waiting" ? "text-ink/40" : "text-ink")}>{label}</div>
        {children}
      </div>
    </li>
  );
}
