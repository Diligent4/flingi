import { decryptSecret } from "@/lib/crypto";
import type { NormalizedEvent } from "@/server/pipeline/types";
import type { Connector, ReadWindow, SourceWithConnection, SyncResult, WindowResult } from "./types";
import { fetchJson, truncate } from "./http";
import { importantLabels } from "./linear";

/**
 * Jira Cloud connector: one source per project, set up by an administrator in
 * Settings with the site address, an account email and an API token (stored
 * encrypted on the workspace's connection).
 *
 * Records name no owner (company work, like GitHub's); the story goes to the
 * people involved. Jira often hides email addresses, so people are matched
 * by email when Jira shares it and otherwise left as Jira account ids.
 *
 * Collected, like Linear, for what moved rather than every ticket:
 * - epics (or anything above the issue level) done,
 * - issues done that were highest/high priority or carry an important label,
 * - highest-priority issues opened.
 *
 * Only *.atlassian.net sites are accepted, so the server never fetches an
 * address an administrator typed that points somewhere else.
 */

const FIRST_LOOKBACK_MS = 7 * 24 * 3600 * 1000;
const TOP = ["highest", "blocker", "critical"];
/** Resolutions that close an issue without the work happening. */
const NOT_DONE = ["won't do", "won't fix", "wont do", "wont fix", "duplicate", "cannot reproduce", "declined", "incomplete", "not a bug", "obsolete"];
const HIGH = [...TOP, "high", "major"];

export interface JiraCredentials {
  site: string;
  email: string;
  token: string;
}

/** "acme", "acme.atlassian.net" or "https://acme.atlassian.net/jira/..." become "https://acme.atlassian.net". */
export function normalizeJiraSite(input: string): string {
  let s = input.trim().toLowerCase();
  if (!/^https?:\/\//.test(s)) s = s.includes(".") ? `https://${s}` : `https://${s}.atlassian.net`;
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    throw new Error("That isn't a Jira site address");
  }
  if (!/^[a-z0-9][a-z0-9-]*\.atlassian\.net$/.test(url.hostname)) throw new Error("Use your Jira Cloud address, like acme.atlassian.net");
  return `https://${url.hostname}`;
}

export async function jira<T>(creds: JiraCredentials, path: string, init: RequestInit = {}): Promise<T> {
  const auth = Buffer.from(`${creds.email}:${creds.token}`).toString("base64");
  return fetchJson<T>(
    `${normalizeJiraSite(creds.site)}${path}`,
    { ...init, headers: { Authorization: `Basic ${auth}`, Accept: "application/json", "Content-Type": "application/json", ...(init.headers ?? {}) } },
    { label: "Jira" },
  );
}

/** Checks the credentials and lists the projects they can see. */
export async function jiraWorkspace(creds: JiraCredentials) {
  const me = await jira<{ accountId: string; displayName: string }>(creds, "/rest/api/3/myself");
  const projects = await jira<{ values: Array<{ id: string; key: string; name: string }> }>(creds, "/rest/api/3/project/search?maxResults=100&orderBy=name");
  return { me, projects: projects.values };
}

interface JiraUser {
  accountId: string;
  displayName?: string;
  emailAddress?: string;
}

export interface JiraIssue {
  id: string;
  key: string;
  fields: {
    summary: string;
    description?: unknown;
    created: string;
    resolutiondate?: string | null;
    resolution?: { name: string } | null;
    status?: { name: string; statusCategory?: { key: string } };
    priority?: { name: string } | null;
    issuetype?: { name: string; hierarchyLevel?: number };
    assignee?: JiraUser | null;
    reporter?: JiraUser | null;
    labels?: string[];
    parent?: { key: string; fields?: { summary?: string } };
  };
}

/** Atlassian Document Format to plain text: text nodes, with paragraphs and list items on their own lines. */
export function adfText(node: unknown): string {
  if (!node || typeof node !== "object") return typeof node === "string" ? node : "";
  const n = node as { type?: string; text?: string; content?: unknown[]; attrs?: { text?: string; url?: string } };
  if (n.type === "text") return n.text ?? "";
  if (n.type === "hardBreak") return "\n";
  if (n.type === "mention") return n.attrs?.text ?? "";
  if (n.type === "inlineCard") return n.attrs?.url ?? "";
  const inner = (n.content ?? []).map(adfText).join("");
  const block = ["paragraph", "heading", "listItem", "blockquote", "codeBlock"].includes(n.type ?? "");
  return block && !inner.endsWith("\n") ? `${inner}\n` : inner;
}

/**
 * Whether an issue is worth a record, and as what. Pure, so the volume rules are tested without Jira.
 * `until` bounds an explicit window (Black Box backfill); a sync has none.
 */
export function jiraKind(issue: JiraIssue, since: number, important = importantLabels(), until = Infinity): "jira.epic_done" | "jira.issue_done" | "jira.issue_urgent" | null {
  const f = issue.fields;
  const priority = f.priority?.name.toLowerCase() ?? "";
  const labels = (f.labels ?? []).map((l) => l.toLowerCase());
  const closed = f.status?.statusCategory?.key === "done";
  if (closed && NOT_DONE.includes(f.resolution?.name.toLowerCase() ?? "")) return null;
  const done = closed && f.resolutiondate && Date.parse(f.resolutiondate) > since && Date.parse(f.resolutiondate) < until;
  if (done && (f.issuetype?.hierarchyLevel ?? 0) >= 1) return "jira.epic_done";
  if (done && (HIGH.includes(priority) || labels.some((l) => important.includes(l)))) return "jira.issue_done";
  if (!closed && TOP.includes(priority) && Date.parse(f.created) > since && Date.parse(f.created) < until) return "jira.issue_urgent";
  return null;
}

const person = (u: JiraUser | null | undefined) =>
  u ? (u.emailAddress ? { provider: "EMAIL" as const, externalId: u.emailAddress.toLowerCase() } : { provider: "JIRA" as const, externalId: u.accountId }) : null;

export function jiraIssueToEvent(issue: JiraIssue, kind: "jira.epic_done" | "jira.issue_done" | "jira.issue_urgent", site: string): NormalizedEvent {
  const f = issue.fields;
  const done = kind !== "jira.issue_urgent";
  const actors = [person(f.assignee), person(f.reporter)].filter((a): a is NonNullable<typeof a> => Boolean(a));
  const body = [
    truncate(adfText(f.description).trim(), 4000) || "(no description)",
    `Type: ${f.issuetype?.name ?? "Issue"}`,
    `Status: ${f.status?.name ?? "unknown"}${done && f.resolutiondate ? ` (resolved ${f.resolution?.name ? `as ${f.resolution.name} ` : ""}${f.resolutiondate.slice(0, 10)})` : ""}`,
    f.priority ? `Priority: ${f.priority.name}` : "",
    f.parent ? `Part of: ${f.parent.key}${f.parent.fields?.summary ? ` ${f.parent.fields.summary}` : ""}` : "",
    f.assignee?.displayName ? `Assignee: ${f.assignee.displayName}` : "",
    f.labels?.length ? `Labels: ${f.labels.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return {
    provider: "JIRA",
    externalId: `jira:issue/${issue.id}:${done ? "done" : "opened"}`,
    kind,
    occurredAt: new Date(done ? f.resolutiondate! : f.created),
    title: `${issue.key}: ${f.summary}`,
    url: `${normalizeJiraSite(site)}/browse/${issue.key}`,
    body,
    actors: [...new Map(actors.map((a) => [`${a.provider}:${a.externalId}`, a])).values()],
    entityRefs: [`jira:issue:${issue.key}`, ...(f.parent ? [`jira:issue:${f.parent.key}`] : [])],
    payload: { project: issue.key.split("-")[0], labels: f.labels ?? [], priority: f.priority?.name ?? null, state: f.status?.name ?? null, completed: done },
    raw: issue,
  };
}

export function jiraCredentials(source: SourceWithConnection): JiraCredentials {
  if (!source.connection.accessTokenEnc) throw new Error("Jira isn't connected: add it in Settings");
  return JSON.parse(decryptSecret(source.connection.accessTokenEnc)) as JiraCredentials;
}

/** JQL takes "yyyy-MM-dd HH:mm" in the account's own time zone; a day's overlap covers any offset, and records are idempotent. */
const jqlDate = (ms: number) => new Date(ms - 24 * 3600 * 1000).toISOString().slice(0, 10);

export const jiraConnector: Connector = {
  provider: "JIRA",
  requirements: ["A Jira Cloud site, account email and API token, added by an administrator in Settings"],
  configured: () => true,

  async sync(source: SourceWithConnection): Promise<SyncResult> {
    const cursor = (source.syncCursor as { since?: number } | null) ?? {};
    const startedAt = Date.now();
    const since = cursor.since ?? startedAt - FIRST_LOOKBACK_MS;
    return { events: await readProject(source, since, Infinity), cursor: { since: startedAt } };
  },

  async readWindow(source: SourceWithConnection, { since, until }: ReadWindow): Promise<WindowResult> {
    return { events: await readProject(source, since.getTime(), until.getTime()) };
  },
};

/** The project's records from (since, until): until is Infinity for a sync. */
async function readProject(source: SourceWithConnection, since: number, until: number): Promise<NormalizedEvent[]> {
  const creds = jiraCredentials(source);
  const projectKey = source.externalId.replace(/^project:/, "");
  if (!/^[A-Z][A-Z0-9_]*$/.test(projectKey)) throw new Error(`Invalid Jira project key: ${projectKey}`);
  const events: NormalizedEvent[] = [];
  // A day's slack either side covers the account's time zone; jiraKind applies the exact bounds.
  const upper = (field: string) => (Number.isFinite(until) ? ` AND ${field} < "${new Date(until + 24 * 3600 * 1000).toISOString().slice(0, 10)}"` : "");

  let nextPageToken: string | undefined;
  for (let page = 0; page < 5; page++) {
    const res = await jira<{ issues: JiraIssue[]; nextPageToken?: string; isLast?: boolean }>(creds, "/rest/api/3/search/jql", {
      method: "POST",
      body: JSON.stringify({
        // Only what could be a record: resolved or opened in the window (not every edit), newest first.
        jql: `project = "${projectKey}" AND ((resolutiondate >= "${jqlDate(since)}"${upper("resolutiondate")}) OR (created >= "${jqlDate(since)}"${upper("created")})) ORDER BY updated DESC`,
        fields: ["summary", "description", "created", "resolutiondate", "resolution", "status", "priority", "issuetype", "assignee", "reporter", "labels", "parent"],
        maxResults: 100,
        ...(nextPageToken ? { nextPageToken } : {}),
      }),
    });
    for (const issue of res.issues) {
      const kind = jiraKind(issue, since, importantLabels(), until);
      if (kind) events.push(jiraIssueToEvent(issue, kind, creds.site));
    }
    // isLast has been seen never turning true, so a missing or repeated token also ends the loop.
    if (res.isLast || !res.nextPageToken || res.nextPageToken === nextPageToken) break;
    nextPageToken = res.nextPageToken;
  }
  return events;
}
