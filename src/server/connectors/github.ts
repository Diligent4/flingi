import { createHmac } from "node:crypto";
import type { Octokit } from "@octokit/rest";
import { safeEqual } from "@/lib/crypto";
import type { NormalizedEvent } from "@/server/pipeline/types";
import type { Connector, ReadWindow, SourceWithConnection, SyncResult, WindowResult } from "./types";
import { truncate } from "./http";

/**
 * GitHub connector.
 *
 * Auth: GITHUB_TOKEN, a fine-grained token (or GitHub App installation token)
 * with read access to Pull requests, Issues, Contents and Metadata on the
 * approved repositories only. Webhooks: GITHUB_WEBHOOK_SECRET.
 *
 * Collected: merged pull requests (description, files changed, a bounded
 * excerpt of the diff, review discussion, linked issues), published releases,
 * and issues carrying one of GITHUB_IMPORTANT_LABELS. Individual commits are
 * not collected.
 */

const MAX_FILES = 40;
const MAX_PATCH_CHARS = 1200;
const MAX_DIFF_CHARS = 9000;

export function importantLabels() {
  return (process.env.GITHUB_IMPORTANT_LABELS ?? "customer-reported,important,incident")
    .split(",")
    .map((l) => l.trim().toLowerCase())
    .filter(Boolean);
}

/** Octokit is ESM-only, so it is loaded lazily; that keeps scripts and tests working in CommonJS. */
export async function githubClient(): Promise<Octokit> {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error("GITHUB_TOKEN is not set");
  const { Octokit: Client } = await import("@octokit/rest");
  return new Client({ auth: token, userAgent: "pulse-feed" });
}

export async function verifyGithubSignature(rawBody: string, signature: string | null): Promise<boolean> {
  const secret = process.env.GITHUB_WEBHOOK_SECRET;
  if (!secret || !signature) return false;
  const expected = `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
  return safeEqual(expected, signature);
}

function splitRepo(fullName: string) {
  const [owner, repo] = fullName.split("/");
  if (!owner || !repo) throw new Error(`Invalid repository name: ${fullName}`);
  return { owner, repo };
}

/** Fetches everything needed to understand one merged pull request. */
export async function fetchPullRequestEvent(gh: Octokit, fullName: string, number: number): Promise<NormalizedEvent | null> {
  const { owner, repo } = splitRepo(fullName);
  const { data: pr } = await gh.pulls.get({ owner, repo, pull_number: number });
  if (!pr.merged_at) return null;

  const [files, reviews, reviewComments, issueComments, commits] = await Promise.all([
    gh.pulls.listFiles({ owner, repo, pull_number: number, per_page: MAX_FILES }).then((r) => r.data),
    gh.pulls.listReviews({ owner, repo, pull_number: number, per_page: 30 }).then((r) => r.data),
    gh.pulls.listReviewComments({ owner, repo, pull_number: number, per_page: 30 }).then((r) => r.data),
    gh.issues.listComments({ owner, repo, issue_number: number, per_page: 30 }).then((r) => r.data),
    // Commit author emails are verified identities: they link GitHub logins to people.
    gh.pulls.listCommits({ owner, repo, pull_number: number, per_page: 50 }).then((r) => r.data).catch(() => []),
  ]);

  // Linked issues give the "why" behind a change.
  const issueNumbers = [...new Set([...(pr.body ?? "").matchAll(/#(\d+)\b/g)].map((m) => Number(m[1])).filter((n) => n !== number))].slice(0, 4);
  const linked = await Promise.all(
    issueNumbers.map((n) =>
      gh.issues
        .get({ owner, repo, issue_number: n })
        .then((r) => `#${n} ${r.data.title}\n${truncate(r.data.body, 1200)}`)
        .catch(() => null),
    ),
  );

  let diffBudget = MAX_DIFF_CHARS;
  const fileLines = files.map((f) => {
    const line = `- ${f.filename} (${f.status}, +${f.additions} -${f.deletions})`;
    if (!f.patch || diffBudget <= 0 || /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$|\.snap$|\.min\./.test(f.filename)) return line;
    const patch = truncate(f.patch, Math.min(MAX_PATCH_CHARS, diffBudget));
    diffBudget -= patch.length;
    return `${line}\n${patch}`;
  });

  const discussion = [
    ...reviews.filter((r) => r.body?.trim()).map((r) => `${r.user?.login} (review, ${r.state}): ${truncate(r.body, 600)}`),
    ...reviewComments.map((c) => `${c.user?.login} on ${c.path}: ${truncate(c.body, 400)}`),
    ...issueComments.filter((c) => !c.user?.type || c.user.type !== "Bot").map((c) => `${c.user?.login}: ${truncate(c.body, 500)}`),
  ].slice(0, 25);

  const people = new Set<string>();
  if (pr.user?.login) people.add(pr.user.login);
  for (const r of reviews) if (r.user?.login) people.add(r.user.login);
  for (const c of reviewComments) if (c.user?.login) people.add(c.user.login);
  if (pr.merged_by?.login) people.add(pr.merged_by.login);

  const body = [
    truncate(pr.body, 5000) || "(no description)",
    linked.filter(Boolean).length ? `Linked issues\n${linked.filter(Boolean).join("\n\n")}` : "",
    `Files changed (${pr.changed_files} files, +${pr.additions} -${pr.deletions})\n${fileLines.join("\n")}`,
    discussion.length ? `Review discussion\n${discussion.join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  return {
    provider: "GITHUB",
    externalId: `github:${fullName}#pr/${number}`,
    kind: "github.pull_request",
    occurredAt: new Date(pr.merged_at),
    title: `PR #${number}: ${pr.title}`,
    url: pr.html_url,
    body,
    actors: [
      ...[...people].filter((l) => !l.endsWith("[bot]")).map((login) => ({ provider: "GITHUB" as const, externalId: login })),
      ...commitEmails(commits).map((email) => ({ provider: "EMAIL" as const, externalId: email })),
    ],
    // Its own identifier, so a Linear or Jira issue that links this pull request lands in the same story.
    entityRefs: [`github:pr:${fullName}#${number}`],
    payload: {
      repo: fullName,
      number,
      author: pr.user?.login ?? null,
      merged: true,
      labels: pr.labels.map((l) => (typeof l === "string" ? l : l.name)),
      baseBranch: pr.base.ref,
    },
    raw: { pr, files, reviews, reviewComments, issueComments, commits },
  };
}

/** Real author emails from commits (GitHub's noreply addresses are skipped). */
export function commitEmails(commits: Array<{ commit?: { author?: { email?: string | null } | null } | null }>): string[] {
  const emails = new Set<string>();
  for (const c of commits) {
    const email = c.commit?.author?.email?.toLowerCase();
    if (email && !email.endsWith("noreply.github.com")) emails.add(email);
  }
  return [...emails];
}

/** Lists repositories named by GITHUB_REPOS entries: "owner/repo" or "owner/*" (all active, non-archived repos). */
export async function resolveGithubRepos(spec: string): Promise<Array<{ fullName: string; isPrivate: boolean; url: string }>> {
  const gh = await githubClient();
  const out = new Map<string, { fullName: string; isPrivate: boolean; url: string }>();
  for (const entry of spec.split(",").map((s) => s.trim()).filter(Boolean)) {
    const [owner, name] = entry.split("/");
    if (!owner || !name) continue;
    if (name === "*") {
      const repos = await gh.paginate(gh.repos.listForOrg, { org: owner, type: "all", per_page: 100 });
      const cutoff = Date.now() - 90 * 24 * 3600 * 1000;
      for (const r of repos) {
        if (r.archived || r.disabled || !r.pushed_at || Date.parse(r.pushed_at) < cutoff) continue;
        out.set(r.full_name, { fullName: r.full_name, isPrivate: r.private, url: r.html_url });
      }
    } else {
      const { data: r } = await gh.repos.get({ owner, repo: name });
      if (!r.archived) out.set(r.full_name, { fullName: r.full_name, isPrivate: r.private, url: r.html_url });
    }
  }
  return [...out.values()];
}

export function releaseEvent(fullName: string, r: { id: number; tag_name: string; name: string | null; body?: string | null; html_url: string; published_at: string | null; author?: { login: string } | null }): NormalizedEvent | null {
  if (!r.published_at) return null;
  return {
    provider: "GITHUB",
    externalId: `github:${fullName}#release/${r.id}`,
    kind: "github.release",
    occurredAt: new Date(r.published_at),
    title: `Release ${r.name || r.tag_name}`,
    url: r.html_url,
    body: truncate(r.body, 8000) || "(no release notes)",
    actors: r.author?.login ? [{ provider: "GITHUB", externalId: r.author.login }] : [],
    entityRefs: [],
    payload: { repo: fullName, tag: r.tag_name, author: r.author?.login ?? null },
    raw: r,
  };
}

export function issueEvent(
  fullName: string,
  i: { number: number; title: string; body?: string | null; html_url: string; created_at: string; user?: { login: string } | null; labels: Array<string | { name?: string }> },
): NormalizedEvent {
  return {
    provider: "GITHUB",
    externalId: `github:${fullName}#issue/${i.number}`,
    kind: "github.issue",
    occurredAt: new Date(i.created_at),
    title: `Issue #${i.number}: ${i.title}`,
    url: i.html_url,
    body: truncate(i.body, 5000) || "(no description)",
    actors: i.user?.login ? [{ provider: "GITHUB", externalId: i.user.login }] : [],
    entityRefs: [`github:issue:${fullName}#${i.number}`],
    payload: { repo: fullName, number: i.number, author: i.user?.login ?? null, labels: i.labels.map((l) => (typeof l === "string" ? l : l.name)) },
    raw: i,
  };
}

export const githubConnector: Connector = {
  provider: "GITHUB",
  requirements: ["GITHUB_TOKEN with read access to the approved repositories", "GITHUB_WEBHOOK_SECRET for real-time delivery (optional)"],
  configured: () => Boolean(process.env.GITHUB_TOKEN),

  async sync(source: SourceWithConnection): Promise<SyncResult> {
    const gh = await githubClient();
    const { owner, repo } = splitRepo(source.externalId);
    const cursor = (source.syncCursor as { since?: string } | null) ?? {};
    // First sync looks back 7 days so a new source starts with recent context, not its whole history.
    const since = cursor.since ? new Date(cursor.since) : new Date(Date.now() - 7 * 24 * 3600 * 1000);
    const startedAt = new Date();
    const events: NormalizedEvent[] = [];

    const closed = await gh.paginate(gh.pulls.list, { owner, repo, state: "closed", sort: "updated", direction: "desc", per_page: 50 }, (res, done) => {
      if (res.data.some((p) => new Date(p.updated_at) < since)) done();
      return res.data;
    });
    for (const pr of closed) {
      if (!pr.merged_at || new Date(pr.merged_at) < since) continue;
      const ev = await fetchPullRequestEvent(gh, source.externalId, pr.number);
      if (ev) events.push(ev);
    }

    const releases = await gh.repos.listReleases({ owner, repo, per_page: 10 });
    for (const r of releases.data) {
      if (r.draft || !r.published_at || new Date(r.published_at) < since) continue;
      const ev = releaseEvent(source.externalId, r);
      if (ev) events.push(ev);
    }

    const labels = importantLabels();
    const issues = await gh.issues.listForRepo({ owner, repo, state: "all", since: since.toISOString(), per_page: 50 });
    for (const i of issues.data) {
      if (i.pull_request) continue;
      const names = i.labels.map((l) => (typeof l === "string" ? l : (l.name ?? "")).toLowerCase());
      if (!names.some((n) => labels.includes(n))) continue;
      events.push(issueEvent(source.externalId, i));
    }

    return { events, cursor: { since: startedAt.toISOString() } };
  },

  async readWindow(source: SourceWithConnection, { since, until }: ReadWindow): Promise<WindowResult> {
    const gh = await githubClient();
    const { owner, repo } = splitRepo(source.externalId);
    const inWindow = (at: string | null | undefined) => Boolean(at) && new Date(at!) >= since && new Date(at!) < until;
    const events: NormalizedEvent[] = [];

    // Newest updates first, until a page reaches back past the window: every PR merged in it was updated since.
    const closed = await gh.paginate(gh.pulls.list, { owner, repo, state: "closed", sort: "updated", direction: "desc", per_page: 50 }, (res, done) => {
      if (res.data.some((p) => new Date(p.updated_at) < since)) done();
      return res.data;
    });
    for (const pr of closed) {
      if (!inWindow(pr.merged_at)) continue;
      const ev = await fetchPullRequestEvent(gh, source.externalId, pr.number);
      if (ev) events.push(ev);
    }

    const releases = await gh.paginate(gh.repos.listReleases, { owner, repo, per_page: 50 }, (res, done) => {
      if (res.data.some((r) => r.published_at && new Date(r.published_at) < since)) done();
      return res.data;
    });
    for (const r of releases) {
      if (r.draft || !inWindow(r.published_at)) continue;
      const ev = releaseEvent(source.externalId, r);
      if (ev) events.push(ev);
    }

    // Important issues by their last update, as sync reads them, oldest first so paging stops at the window's end.
    const labels = importantLabels();
    const issues = await gh.paginate(gh.issues.listForRepo, { owner, repo, state: "all", since: since.toISOString(), sort: "updated", direction: "asc", per_page: 100 }, (res, done) => {
      if (res.data.some((i) => new Date(i.updated_at) >= until)) done();
      return res.data;
    });
    for (const i of issues) {
      if (i.pull_request || !inWindow(i.updated_at)) continue;
      const names = i.labels.map((l) => (typeof l === "string" ? l : (l.name ?? "")).toLowerCase());
      if (!names.some((n) => labels.includes(n))) continue;
      events.push(issueEvent(source.externalId, i));
    }
    return { events };
  },
};
