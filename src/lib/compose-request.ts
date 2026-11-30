/**
 * Reads what someone asked the composer for ("go over my read.ai calls from today") into
 * filters retrieval must honour: which sources, and which time window. What's left over are
 * the words to rank by. Without this, full-text search matched "calls" to an Aircall PR.
 */

export type ComposeProvider = "GITHUB" | "SLACK" | "READAI" | "GMAIL" | "HUBSPOT" | "LINEAR" | "JIRA" | "GCAL";

export interface ComposeRequest {
  /** Only these sources; empty means any. */
  providers: ComposeProvider[];
  since: Date | null;
  until: Date | null;
  /** Words to rank by, with the source and time phrases taken out. */
  keywords: string;
  /** How the filters read, for telling someone nothing matched ("Read.ai records from today"). */
  sourceLabel: string | null;
  timeLabel: string | null;
}

const PROVIDER_NAMES: Record<ComposeProvider, string> = {
  GITHUB: "GitHub",
  SLACK: "Slack",
  READAI: "Read.ai",
  GMAIL: "Gmail",
  HUBSPOT: "HubSpot",
  LINEAR: "Linear",
  JIRA: "Jira",
  GCAL: "Google Calendar",
};

/** Names for a source. Checked in order; each match is removed from the keywords. */
const SOURCE_PATTERNS: [RegExp, ComposeProvider[]][] = [
  [/\bread[\s.-]?ai\b/gi, ["READAI"]],
  [/\bgithub\b|\bpull requests?\b|\bPRs?\b|\bcommits?\b/gi, ["GITHUB"]],
  [/\bslack\b/gi, ["SLACK"]],
  [/\bg-?mail\b|\be-?mails?\b|\binbox\b/gi, ["GMAIL"]],
  [/\bhubspot\b/gi, ["HUBSPOT"]],
  [/\blinear\b/gi, ["LINEAR"]],
  [/\bjira\b/gi, ["JIRA"]],
  [/\b(google )?calendar\b|\bgcal\b/gi, ["GCAL"]],
];
/** Meetings and calls live in Read.ai (what was said) and Calendar (that they happened), unless a source is named. */
const MEETINGS = /\b(meetings?|calls?)\b/i;

const DAY = 86_400_000;
const NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10, fourteen: 14, thirty: 30 };

/** Filler that says nothing about the subject once sources and dates are taken out. */
const FILLER =
  /\b(go(ing)? (over|through)|look (at|over|through)|summari[sz]e|recap|write( a| up)?|post|about|on|in|over|through|from|of|for|my|our|the|a|an|all|me|i|had|have|did|with|what|happened|during)\b/gi;

/** Midnight at the start of `now`'s day in `timeZone`, as an instant. */
export function startOfDay(now: Date, timeZone: string): Date {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23" })
      .formatToParts(now)
      .map((p) => [p.type, Number(p.value)]),
  );
  const asIfUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  const offset = asIfUtc - Math.floor(now.getTime() / 1000) * 1000;
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day) - offset);
}

function timeWindow(text: string, now: Date, timeZone: string): { since: Date; until: Date | null; label: string; match: RegExp } | null {
  const today = startOfDay(now, timeZone);
  if (/\b(today|this morning|this afternoon|tonight)\b/i.test(text)) return { since: today, until: null, label: "today", match: /\b(today|this morning|this afternoon|tonight)('s)?\b/gi };
  if (/\byesterday\b/i.test(text)) return { since: new Date(today.getTime() - DAY), until: today, label: "yesterday", match: /\byesterday('s)?\b/gi };
  if (/\bthis week\b/i.test(text)) return { since: new Date(today.getTime() - 6 * DAY), until: null, label: "this week", match: /\bthis week('s)?\b/gi };
  if (/\blast week\b/i.test(text)) return { since: new Date(today.getTime() - 13 * DAY), until: new Date(today.getTime() - 6 * DAY), label: "last week", match: /\blast week('s)?\b/gi };
  const days = /\b(?:last|past) (\d{1,2}|one|two|three|four|five|six|seven|ten|fourteen|thirty) days\b/i.exec(text);
  if (days) {
    const n = Number(days[1]) || NUMBERS[days[1].toLowerCase()];
    return { since: new Date(today.getTime() - (n - 1) * DAY), until: null, label: `the last ${n} days`, match: /\b(?:last|past) \S+ days\b/gi };
  }
  return null;
}

export function parseComposeRequest(text: string, now = new Date(), timeZone = "UTC"): ComposeRequest {
  let rest = ` ${text} `;
  const providers = new Set<ComposeProvider>();
  for (const [pattern, names] of SOURCE_PATTERNS) {
    if (rest.search(pattern) >= 0) names.forEach((p) => providers.add(p));
    rest = rest.replace(pattern, " ");
  }
  const named = providers.size > 0;
  if (!named && MEETINGS.test(rest)) ["READAI", "GCAL"].forEach((p) => providers.add(p as ComposeProvider));
  // "Calls" and "meetings" describe the kind of record, not its subject.
  if (named || providers.size) rest = rest.replace(/\b(meetings?|calls?)\b/gi, " ");

  const window = timeWindow(rest, now, timeZone);
  if (window) rest = rest.replace(window.match, " ");

  const keywords = rest.replace(FILLER, " ").replace(/[^\p{L}\p{N}@#.\-\s]/gu, " ").replace(/\s+/g, " ").trim();
  const list = [...providers];
  return {
    providers: list,
    since: window?.since ?? null,
    until: window?.until ?? null,
    keywords,
    sourceLabel: named ? list.map((p) => PROVIDER_NAMES[p]).join(" or ") : list.length ? "meeting" : null,
    timeLabel: window?.label ?? null,
  };
}

/** "No Read.ai records from today", for when the filters leave nothing. */
export function describeEmpty(req: ComposeRequest): string | null {
  if (!req.sourceLabel && !req.timeLabel) return null;
  const what = req.sourceLabel ? `${req.sourceLabel} records` : "records";
  return req.timeLabel ? `${what} from ${req.timeLabel}` : what;
}
