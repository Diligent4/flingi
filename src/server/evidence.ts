import type { Provider, SourceVisibility } from "@/generated/prisma/client";

interface EventLike {
  provider: Provider;
  kind: string;
  title: string;
  url: string | null;
}
interface SourceLike {
  name: string;
  visibility: SourceVisibility;
}

const GENERIC_LABELS: Record<string, string> = {
  "readai.meeting": "Meeting notes (Read.ai)",
  "gmail.thread": "Email thread (Gmail)",
  "hubspot.deal_stage": "Deal update (HubSpot)",
  "hubspot.note": "CRM note (HubSpot)",
  "slack.thread": "Slack discussion",
  "slack.message": "Slack message",
  "gcal.meeting": "Meeting (Google Calendar)",
};

/**
 * Builds the display-safe reference stored on a published post.
 *
 * Public and company-wide sources keep their title and link. Restricted and
 * personal sources get a generic label and no link, so publishing a story
 * never hands colleagues a path into someone's mailbox, meetings or CRM.
 */
export function evidenceLabel(ev: EventLike, source: SourceLike): { label: string; url: string | null } {
  const shareable = source.visibility === "PUBLIC" || source.visibility === "COMPANY";
  if (shareable) {
    return { label: ev.title.slice(0, 160), url: ev.url };
  }
  return { label: GENERIC_LABELS[ev.kind] ?? `${providerName(ev.provider)} record`, url: null };
}

/**
 * Whose personal record this is, for a source that only its owner may see in full (mail, meetings, calendar).
 * Null for public and company records (everyone sees them in full) and for restricted records with no single
 * owner (a CRM pipeline).
 */
export function recordOwner(ev: { ownerId: string | null; accessDomain: string }, source: SourceLike): string | null {
  if (source.visibility === "PUBLIC" || source.visibility === "COMPANY") return null;
  return ev.ownerId ?? (ev.accessDomain.startsWith("user:") ? ev.accessDomain.slice(5) : null);
}

export function providerName(p: Provider | string): string {
  switch (p) {
    case "GITHUB":
      return "GitHub";
    case "SLACK":
      return "Slack";
    case "READAI":
      return "Read.ai";
    case "GMAIL":
      return "Gmail";
    case "HUBSPOT":
      return "HubSpot";
    case "LINEAR":
      return "Linear";
    case "JIRA":
      return "Jira";
    case "GCAL":
      return "Google Calendar";
    default:
      return "Flingi";
  }
}
