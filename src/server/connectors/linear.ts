import { decryptSecret } from "@/lib/crypto";
import type { NormalizedEvent } from "@/server/pipeline/types";
import type { Connector, ReadWindow, SourceWithConnection, SyncResult, WindowResult } from "./types";
import { fetchJson, truncate } from "./http";

/**
 * Linear connector: one source per team, set up by an administrator in
 * Settings with a Linear API key (stored encrypted on the workspace's
 * connection, so every workspace brings its own).
 *
 * Collected, to keep the feed about what moved rather than every ticket:
 * - project updates (the written status posts, with their health),
 * - projects completed,
 * - issues completed that were urgent or high priority, or carry an important label,
 * - urgent issues opened.
 * Issues linked to GitHub pull requests carry the pull request's identifier,
 * so the merged pull request and the Linear issue become one story. Records
 * name no owner: like GitHub's, they're company work, and the story goes to
 * the people who did it (assignee first).
 */

const API = "https://api.linear.app/graphql";
const FIRST_LOOKBACK_MS = 7 * 24 * 3600 * 1000;
/** Linear priorities: 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
const URGENT = 1;
const HIGH = 2;

export function importantLabels() {
  return (process.env.TRACKER_IMPORTANT_LABELS ?? process.env.GITHUB_IMPORTANT_LABELS ?? "customer-reported,customer,important,incident")
    .split(",")
    .map((l) => l.trim().toLowerCase())
    .filter(Boolean);
}

export async function linearQuery<T>(apiKey: string, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const res = await fetchJson<{ data?: T; errors?: Array<{ message: string }> }>(
    API,
    {
      method: "POST",
      // Personal API keys go in the header as they are; OAuth tokens would need "Bearer".
      headers: { Authorization: apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables }),
    },
    { label: "Linear" },
  );
  if (res.errors?.length) throw new Error(`Linear: ${res.errors.map((e) => e.message).join("; ").slice(0, 300)}`);
  if (!res.data) throw new Error("Linear returned no data");
  return res.data;
}

/** Checks a key and lists the teams it can see. */
export async function linearWorkspace(apiKey: string) {
  return linearQuery<{ organization: { name: string; urlKey: string }; teams: { nodes: Array<{ id: string; key: string; name: string; private: boolean }> } }>(
    apiKey,
    `query { organization { name urlKey } teams(first: 100) { nodes { id key name private } } }`,
  );
}

interface Person {
  email?: string | null;
  name?: string | null;
}

export interface LinearIssue {
  id: string;
  identifier: string;
  title: string;
  description?: string | null;
  url: string;
  priority: number;
  priorityLabel?: string;
  createdAt: string;
  completedAt?: string | null;
  state?: { name: string; type: string } | null;
  assignee?: Person | null;
  creator?: Person | null;
  labels?: { nodes: Array<{ name: string }> };
  project?: { id: string; name: string } | null;
  team?: { key: string; name: string } | null;
  attachments?: { nodes: Array<{ url: string; title?: string | null }> };
}

export interface LinearProjectUpdate {
  id: string;
  body: string;
  health?: string | null;
  createdAt: string;
  url: string;
  user?: Person | null;
  project: { id: string; name: string; url: string; targetDate?: string | null; teams: { nodes: Array<{ id: string }> } };
}

export interface LinearProject {
  id: string;
  name: string;
  description?: string | null;
  url: string;
  completedAt?: string | null;
  lead?: Person | null;
  teams: { nodes: Array<{ id: string }> };
}

const ISSUE_FIELDS = `id identifier title description url priority priorityLabel createdAt completedAt
  state { name type } assignee { email name } creator { email name }
  labels(first: 10) { nodes { name } } project { id name } team { key name }
  attachments(first: 10) { nodes { url title } }`;

const emails = (...people: Array<Person | null | undefined>) =>
  [...new Set(people.map((p) => p?.email?.toLowerCase()).filter((e): e is string => Boolean(e)))].map((externalId) => ({ provider: "EMAIL" as const, externalId }));

/** Pull requests linked to an issue, as the same identifiers GitHub's records carry. */
export function linkedPullRequests(urls: string[]): string[] {
  const refs = new Set<string>();
  for (const u of urls) {
    const m = u.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/);
    if (m) refs.add(`github:pr:${m[1]}#${m[2]}`);
  }
  return [...refs];
}

/**
 * Whether an issue is worth a record, and as what. Pure, so the volume rules are tested without Linear.
 * `until` bounds an explicit window (Black Box backfill); a sync has none.
 */
export function issueKind(issue: LinearIssue, since: number, important = importantLabels(), until = Infinity): "linear.issue_completed" | "linear.issue_urgent" | null {
  const labels = (issue.labels?.nodes ?? []).map((l) => l.name.toLowerCase());
  const notable = issue.priority === URGENT || issue.priority === HIGH || labels.some((l) => important.includes(l));
  const inside = (at: string) => Date.parse(at) > since && Date.parse(at) < until;
  if (issue.completedAt && inside(issue.completedAt) && issue.state?.type === "completed" && notable) return "linear.issue_completed";
  if (!issue.completedAt && issue.priority === URGENT && inside(issue.createdAt)) return "linear.issue_urgent";
  return null;
}

export function issueToEvent(issue: LinearIssue, kind: "linear.issue_completed" | "linear.issue_urgent"): NormalizedEvent {
  const labels = (issue.labels?.nodes ?? []).map((l) => l.name);
  const attachments = (issue.attachments?.nodes ?? []).map((a) => a.url);
  const body = [
    truncate(issue.description, 4000) || "(no description)",
    `Status: ${issue.state?.name ?? "unknown"}${issue.completedAt ? ` (completed ${issue.completedAt.slice(0, 10)})` : ""}`,
    `Priority: ${issue.priorityLabel ?? issue.priority}`,
    issue.project ? `Project: ${issue.project.name}` : "",
    issue.assignee?.name ? `Assignee: ${issue.assignee.name}` : "",
    labels.length ? `Labels: ${labels.join(", ")}` : "",
    attachments.length ? `Linked: ${attachments.slice(0, 5).join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return {
    provider: "LINEAR",
    externalId: `linear:issue/${issue.id}:${kind === "linear.issue_completed" ? "completed" : "opened"}`,
    kind,
    occurredAt: new Date(kind === "linear.issue_completed" ? issue.completedAt! : issue.createdAt),
    title: `${issue.identifier}: ${issue.title}`,
    url: issue.url,
    body,
    actors: emails(issue.assignee, issue.creator),
    entityRefs: [`linear:issue:${issue.identifier}`, ...(issue.project ? [`linear:project:${issue.project.id}`] : []), ...linkedPullRequests(attachments)],
    payload: { team: issue.team?.key ?? null, labels, priority: issue.priority, state: issue.state?.name ?? null, completed: Boolean(issue.completedAt) },
    raw: issue,
  };
}

const HEALTH: Record<string, string> = { onTrack: "on track", atRisk: "at risk", offTrack: "off track" };

export function projectUpdateToEvent(u: LinearProjectUpdate): NormalizedEvent {
  const health = u.health ? (HEALTH[u.health] ?? u.health) : null;
  return {
    provider: "LINEAR",
    externalId: `linear:project_update/${u.id}`,
    kind: "linear.project_update",
    occurredAt: new Date(u.createdAt),
    title: `Project update: ${u.project.name}${health ? ` (${health})` : ""}`,
    url: u.url,
    body: [truncate(u.body, 6000), health ? `Health: ${health}` : "", u.project.targetDate ? `Target date: ${u.project.targetDate}` : ""].filter(Boolean).join("\n\n"),
    actors: emails(u.user),
    entityRefs: [`linear:project:${u.project.id}`],
    payload: { project: u.project.name, health },
    raw: u,
  };
}

export function projectCompletedToEvent(p: LinearProject): NormalizedEvent {
  return {
    provider: "LINEAR",
    externalId: `linear:project/${p.id}:completed`,
    kind: "linear.project_completed",
    occurredAt: new Date(p.completedAt!),
    title: `Project completed: ${p.name}`,
    url: p.url,
    body: [truncate(p.description, 4000) || "(no description)", `Completed: ${p.completedAt!.slice(0, 10)}`, p.lead?.name ? `Lead: ${p.lead.name}` : ""].filter(Boolean).join("\n"),
    actors: emails(p.lead),
    entityRefs: [`linear:project:${p.id}`],
    payload: { project: p.name, completed: true },
    raw: p,
  };
}

const UPDATE_FIELDS = `id body health createdAt url user { email name } project { id name url targetDate teams(first: 10) { nodes { id } } }`;
const PROJECT_FIELDS = `id name description url completedAt lead { email name } teams(first: 10) { nodes { id } }`;
const PAGE = 50;
const MAX_PAGES = 10;

/** Every node of one connection matching a filter, page by page. */
async function pages<T>(key: string, field: "issues" | "projectUpdates" | "projects", filter: string, fields: string, vars: { team?: string } = {}): Promise<T[]> {
  const out: T[] = [];
  let after: string | null = null;
  for (let i = 0; i < MAX_PAGES; i++) {
    const data: Record<string, { nodes: T[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } }> = await linearQuery(
      key,
      `query Page(${vars.team ? "$team: ID!, " : ""}$after: String) {
        ${field}(first: ${PAGE}, after: $after, filter: { ${filter} }) { nodes { ${fields} } pageInfo { hasNextPage endCursor } }
      }`,
      { ...vars, after },
    );
    const conn = data[field];
    out.push(...conn.nodes);
    if (!conn.pageInfo.hasNextPage || !conn.pageInfo.endCursor) break;
    after = conn.pageInfo.endCursor;
  }
  return out;
}

function apiKeyOf(source: SourceWithConnection) {
  if (!source.connection.accessTokenEnc) throw new Error("Linear isn't connected: add an API key in Settings");
  return decryptSecret(source.connection.accessTokenEnc);
}

export const linearConnector: Connector = {
  provider: "LINEAR",
  requirements: ["A Linear API key, added by an administrator in Settings"],
  // Credentials live on each workspace's connection, not in the environment.
  configured: () => true,

  async sync(source: SourceWithConnection): Promise<SyncResult> {
    const cursor = (source.syncCursor as { since?: number } | null) ?? {};
    const startedAt = Date.now();
    const since = cursor.since ?? startedAt - FIRST_LOOKBACK_MS;
    return { events: await readTeam(source, since, Infinity), cursor: { since: startedAt } };
  },

  async readWindow(source: SourceWithConnection, { since, until }: ReadWindow): Promise<WindowResult> {
    return { events: await readTeam(source, since.getTime(), until.getTime()) };
  },
};

/** The team's records from (since, until): until is Infinity for a sync. */
async function readTeam(source: SourceWithConnection, since: number, until: number): Promise<NormalizedEvent[]> {
  const key = apiKeyOf(source);
  const teamId = source.externalId.replace(/^team:/, "");
  const events: NormalizedEvent[] = [];
  const after = JSON.stringify(new Date(since).toISOString());
  const range = (field: string) => `${field}: { gt: ${after}${Number.isFinite(until) ? `, lt: ${JSON.stringify(new Date(until).toISOString())}` : ""} }`;
  const before = (at: string | null | undefined) => Boolean(at) && Date.parse(at!) < until;

  // Separate, paginated requests keep each one well under Linear's per-query complexity cap,
  // and never leave records behind a page boundary while the cursor moves on.
  const completed = await pages<LinearIssue>(key, "issues", `team: { id: { eq: $team } }, ${range("completedAt")}`, ISSUE_FIELDS, { team: teamId });
  const urgent = await pages<LinearIssue>(key, "issues", `team: { id: { eq: $team } }, priority: { eq: 1 }, ${range("createdAt")}`, ISSUE_FIELDS, { team: teamId });
  const updates = await pages<LinearProjectUpdate>(key, "projectUpdates", range("createdAt"), UPDATE_FIELDS);
  const projects = await pages<LinearProject>(key, "projects", range("completedAt"), PROJECT_FIELDS);

  const seen = new Set<string>();
  for (const issue of [...completed, ...urgent]) {
    const kind = issueKind(issue, since, importantLabels(), until);
    if (!kind || seen.has(`${issue.id}:${kind}`)) continue;
    seen.add(`${issue.id}:${kind}`);
    events.push(issueToEvent(issue, kind));
  }
  // Updates and projects are filtered to this team here; a project shared by teams is read by each, and ingestion dedupes.
  for (const u of updates) if (before(u.createdAt) && u.project.teams.nodes.some((t) => t.id === teamId)) events.push(projectUpdateToEvent(u));
  for (const p of projects) if (before(p.completedAt) && p.teams.nodes.some((t) => t.id === teamId)) events.push(projectCompletedToEvent(p));
  return events;
}
