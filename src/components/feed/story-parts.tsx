import Link from "next/link";
import { ArrowUpRight, Lock } from "lucide-react";
import { SourceIcon } from "@/components/source-icon";
import type { EvidenceDTO, MentionablePersonDTO } from "@/lib/dto";
import { MentionText } from "@/components/mentions/mention-text";
import { cn } from "@/lib/utils";

/** Details as short lines, each led by a short stroke. */
export function Bullets({ text, className, mentions = [] }: { text: string; className?: string; mentions?: MentionablePersonDTO[] }) {
  const items = text
    .split(/\n+/)
    .map((l) => l.trim().replace(/^[-*•]\s*/, ""))
    .filter(Boolean);
  if (items.length === 0) return null;
  return (
    <ul className={cn("space-y-2", className)}>
      {items.map((item, i) => (
        <li key={i} className="flex gap-3 text-[16.5px] leading-snug text-ink/85">
          <span aria-hidden className="mt-[11px] h-[3px] w-3 shrink-0 bg-ink" />
          <span>
            <MentionText text={item} mentions={mentions} />
          </span>
        </li>
      ))}
    </ul>
  );
}

export function WhyItMatters({ text, mentions = [] }: { text: string; mentions?: MentionablePersonDTO[] }) {
  return (
    <div className="border-l-[3px] border-indigo pl-4">
      <div className="eyebrow mb-1 text-ink/55">Why it matters</div>
      <p className="text-[19px] leading-snug font-semibold tracking-[-0.01em] text-ink">
        <MentionText text={text} mentions={mentions} />
      </p>
    </div>
  );
}

export function SourceList({ evidence }: { evidence: EvidenceDTO[] }) {
  if (evidence.length === 0) return null;
  return (
    <div>
      <div className="eyebrow mb-1.5 text-ink/55">Sources</div>
      <ul className="space-y-1">
        {evidence.map((e, i) => (
          <li key={i} className="flex min-w-0 items-center gap-2 text-[14px] text-ink/70">
            <SourceIcon provider={e.provider} className="size-3.5 shrink-0" />
            {e.mine && (
              <span title="Your record. Only you see its name and link." className="inline-flex shrink-0">
                <Lock className="size-3 text-indigo" strokeWidth={2.5} aria-label="Only you see this" />
              </span>
            )}
            {e.url ? (
              <a href={e.url} target="_blank" rel="noreferrer noopener" className="inline-flex min-w-0 items-center gap-0.5 underline decoration-ink/30 decoration-2 underline-offset-4 hover:decoration-indigo">
                <span className="truncate">{e.label}</span>
                <ArrowUpRight className="size-3.5 shrink-0" />
              </a>
            ) : (
              <span className="truncate">{e.label}</span>
            )}
            {e.count > 1 && <span className="shrink-0 text-ink/45 tabular-nums">&times;{e.count}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function TopicChips({ topics }: { topics: string[] }) {
  if (topics.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {topics.map((t) => (
        <Link key={t} href={`/?topic=${encodeURIComponent(t)}`} className="d-shape border-2 border-ink/80 py-0.5 pr-3 pl-2 text-[13px] font-medium text-ink transition-colors hover:bg-ink hover:text-sheet">
          {t}
        </Link>
      ))}
    </div>
  );
}
