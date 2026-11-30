/**
 * Channels Flingi doesn't read yet, shown in Settings so people can see where
 * it's going and say which they want. Asking is recorded (an audit event per
 * person and channel), which is how we decide what to build next.
 */
export interface UpcomingSource {
  key: string;
  name: string;
  /** What it would bring in, in a line. */
  what: string;
  /** Who connects it: each person for themselves, or an administrator for everyone. */
  scope: "personal" | "company";
  icon:
    | "Monitor"
    | "Phone"
    | "Mic"
    | "MessageCircle"
    | "Mail"
    | "Video"
    | "MessagesSquare"
    | "FileText"
    | "FolderOpen"
    | "LifeBuoy"
    | "Handshake"
    | "Siren"
    | "PenTool"
    | "ListChecks"
    | "Forward";
}

export const UPCOMING_SOURCES: UpcomingSource[] = [
  { key: "ambient", name: "Diligent4 Ambient", what: "What you worked on at your computer: the apps, documents and moments you mark, from the Diligent4 desktop agent.", scope: "personal", icon: "Monitor" },
  { key: "phone", name: "Phone calls", what: "Calls on your work line, transcribed: who you spoke to and what was agreed.", scope: "personal", icon: "Phone" },
  { key: "recorders", name: "AI voice recorder", what: "In-person conversations from a wearable recorder such as Plaud NotePin or Pocket, as notes and action items.", scope: "personal", icon: "Mic" },
  { key: "whatsapp", name: "WhatsApp", what: "Work chats with customers and partners on WhatsApp Business.", scope: "personal", icon: "MessageCircle" },
  { key: "meeting-recorders", name: "Zoom, Meet & Teams recordings", what: "Meeting transcripts from Zoom, Google Meet, Microsoft Teams, Granola, Fireflies or Otter.", scope: "personal", icon: "Video" },
  { key: "outlook", name: "Outlook & Microsoft 365", what: "Mail and calendar for teams on Microsoft instead of Google.", scope: "personal", icon: "Mail" },
  { key: "teams-chat", name: "Microsoft Teams", what: "Team channels and threads, like Slack today.", scope: "company", icon: "MessagesSquare" },
  { key: "docs", name: "Notion & Confluence", what: "Specs, decisions and post-mortems as they're published or substantially changed.", scope: "company", icon: "FileText" },
  { key: "drive", name: "Google Drive", what: "Documents, decks and sheets shared with the team.", scope: "company", icon: "FolderOpen" },
  { key: "support", name: "Intercom & Zendesk", what: "Customer issues that keep coming back, and escalations.", scope: "company", icon: "LifeBuoy" },
  { key: "salesforce", name: "Salesforce", what: "Deals moving and closing, like HubSpot today.", scope: "company", icon: "Handshake" },
  { key: "incidents", name: "Deploys & incidents", what: "Vercel and CI deploys, Sentry and PagerDuty incidents, kept quiet unless they matter.", scope: "company", icon: "Siren" },
  { key: "figma", name: "Figma", what: "Designs shared for review and the decisions in their comments.", scope: "company", icon: "PenTool" },
  { key: "planning", name: "Asana, Monday & ClickUp", what: "Milestones and finished projects, like Linear and Jira.", scope: "company", icon: "ListChecks" },
  { key: "email-in", name: "Forward to Flingi", what: "A private address to forward anything to: a contract signed, a customer's thank-you.", scope: "personal", icon: "Forward" },
];

/**
 * The four channels people can start connecting today. In the demo workspace they show as connected, with
 * lively status lines. Elsewhere each has a Connect button and a short setup step. Diligent4 Ambient pairs
 * for real (src/server/ambient.ts); for the others, finishing it adds the channel as "Setting up" and records
 * the request, until the channel is built and switched on.
 */
export interface ShowcaseSource {
  key: string;
  name: string;
  icon: UpcomingSource["icon"];
  /** Demo workspace status line. */
  status: string;
  detail: string;
  connectLabel: string;
  setup: { intro: string; choiceLabel?: string; choices?: string[]; cta: string };
}

export const SHOWCASE: ShowcaseSource[] = [
  {
    key: "ambient",
    name: "Diligent4 Ambient",
    icon: "Monitor",
    status: "Last update 6 minutes ago",
    detail: "Your desktop sessions and the moments you marked. Screens and typing stay on your computer's own spool until upload.",
    connectLabel: "Connect Diligent4 Ambient",
    setup: {
      intro: "Pair the computer running the Diligent4 desktop app. Its Black Box sweep sends what it captures straight to your vault, and tells Flingi only how that's going, never what was captured.",
      cta: "Pair my computer",
    },
  },
  {
    key: "phone",
    name: "Phone calls",
    icon: "Phone",
    status: "3 calls today",
    detail: "Calls on your work line, transcribed. Only calls with customers and partners are read.",
    connectLabel: "Connect phone calls",
    setup: {
      intro: "Calls on your work line, transcribed. Only calls with people outside the company are read, and each stays private to you until you share it.",
      choiceLabel: "Your phone system",
      choices: ["Aircall", "RingCentral", "Zoom Phone", "Something else"],
      cta: "Connect",
    },
  },
  {
    key: "whatsapp",
    name: "WhatsApp",
    icon: "MessageCircle",
    status: "Last update 22 minutes ago",
    detail: "Your WhatsApp Business chats with customers and partners. Personal chats are never read.",
    connectLabel: "Connect WhatsApp",
    setup: {
      intro: "Work chats with customers and partners on WhatsApp Business. Personal chats are never read.",
      choiceLabel: "How you use WhatsApp for work",
      choices: ["WhatsApp Business app", "WhatsApp Business Platform"],
      cta: "Connect",
    },
  },
  {
    key: "email-in",
    name: "Forward to Flingi",
    icon: "Forward",
    status: "2 forwarded this week",
    detail: "Forward anything to your private address and it joins your digest.",
    connectLabel: "Set up forwarding",
    setup: {
      intro: "A private address to forward anything to: a signed contract, a customer's thank-you. Each forward lands in your digest, private until you share it.",
      cta: "Create my address",
    },
  },
];
