import { GitMerge, Hash, Mail, Video, BriefcaseBusiness, PenLine, CircleDot, SquareKanban, ListTodo, CalendarDays } from "lucide-react";
import { cn } from "@/lib/utils";

const ICONS: Record<string, typeof GitMerge> = {
  GITHUB: GitMerge,
  SLACK: Hash,
  GMAIL: Mail,
  READAI: Video,
  HUBSPOT: BriefcaseBusiness,
  LINEAR: SquareKanban,
  JIRA: ListTodo,
  GCAL: CalendarDays,
  MANUAL: PenLine,
};

export function SourceIcon({ provider, className }: { provider: string; className?: string }) {
  const Icon = ICONS[provider] ?? CircleDot;
  return <Icon aria-hidden className={cn("size-3.5", className)} />;
}

/** Round badge used in place of an avatar for system posts. */
export function SourceBadge({ provider, size = 36 }: { provider: string; size?: number }) {
  return (
    <span style={{ width: size, height: size }} className="inline-flex shrink-0 items-center justify-center rounded-full bg-ink text-sheet">
      <SourceIcon provider={provider} className="size-[45%]" />
    </span>
  );
}
