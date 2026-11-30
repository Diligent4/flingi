import { db } from "@/lib/db";
import { requireWorkspaceId } from "@/lib/tenant";
import { githubClient } from "@/server/connectors/github";
import { providerName } from "@/server/evidence";
import { reconcileSuggestion } from "@/server/publishing";

/**
 * Links GitHub usernames to Flingi people.
 *
 * Commit emails link most people automatically, but plenty of engineers commit
 * with a personal address. For a username Flingi hasn't seen before it looks
 * at the GitHub profile and links it when exactly one person matches:
 * 1. GITHUB_USERS, an explicit "login=email" list, always wins.
 * 2. The profile's public email, if it belongs to someone in Flingi.
 * 3. The profile's full name, when it equals one person's name exactly.
 *    A single first name is never enough.
 */

export interface GithubProfile {
  login: string;
  name?: string | null;
  email?: string | null;
}
export interface PersonLike {
  id: string;
  name: string;
  email: string;
}

export function parseGithubUsers(spec = process.env.GITHUB_USERS ?? ""): Map<string, string> {
  const map = new Map<string, string>();
  for (const entry of spec.split(",")) {
    const [login, email] = entry.split("=").map((s) => s?.trim());
    if (login && email) map.set(login.toLowerCase(), email.toLowerCase());
  }
  return map;
}

const normalName = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z֐-׿\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");

export function matchGithubPerson(profile: GithubProfile, people: PersonLike[], overrides = parseGithubUsers()): string | null {
  const byEmail = (email: string) => people.find((p) => p.email.toLowerCase() === email.toLowerCase())?.id ?? null;

  const override = overrides.get(profile.login.toLowerCase());
  if (override) return byEmail(override);

  if (profile.email) {
    const id = byEmail(profile.email);
    if (id) return id;
  }

  const name = profile.name ? normalName(profile.name) : "";
  if (name.split(" ").length < 2) return null;
  const matches = people.filter((p) => normalName(p.name) === name);
  return matches.length === 1 ? matches[0].id : null;
}

/** Usernames already looked up in this process that matched nobody, so a sync doesn't ask GitHub twice. */
const unmatched = new Set<string>();

/** Creates GitHub identities for any of these usernames that can be matched to a person. Returns how many it linked. */
export async function linkGithubLogins(logins: string[]): Promise<number> {
  if (!process.env.GITHUB_TOKEN) return 0;
  const wanted = [...new Set(logins.filter((l) => l && !l.endsWith("[bot]") && !unmatched.has(l.toLowerCase())))];
  if (wanted.length === 0) return 0;

  const known = await db.providerIdentity.findMany({ where: { provider: "GITHUB", externalId: { in: wanted } }, select: { externalId: true } });
  const missing = wanted.filter((l) => !known.some((k) => k.externalId === l));
  if (missing.length === 0) return 0;

  const people = await db.user.findMany({ where: { isDemo: false }, select: { id: true, name: true, email: true } });
  const gh = await githubClient();
  let linked = 0;
  for (const login of missing) {
    const profile = await gh.users
      .getByUsername({ username: login })
      .then((r) => ({ login, name: r.data.name, email: r.data.email }))
      .catch(() => ({ login }));
    const userId = matchGithubPerson(profile, people);
    if (!userId) {
      unmatched.add(login.toLowerCase());
      continue;
    }
    await db.providerIdentity.upsert({
      where: { workspaceId_provider_externalId: { workspaceId: await requireWorkspaceId("GitHub people"), provider: "GITHUB", externalId: login } },
      create: { provider: "GITHUB", externalId: login, userId },
      update: {},
    });
    linked++;
  }
  return linked;
}

/* ------------------------------------------------------------------------ */
/* Administrators link GitHub usernames to people who have joined Flingi.   */
/* ------------------------------------------------------------------------ */

const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const isBot = (login: string) => login.endsWith("[bot]");

export interface GithubDirectory {
  /** People who have signed in, with the GitHub usernames linked to them. */
  people: Array<{ id: string; name: string; email: string; avatarUrl: string | null; avatarHue: number; logins: string[] }>;
  /** Usernames that authored recent GitHub work but aren't linked to anyone, busiest first. */
  unlinked: Array<{ login: string; count: number }>;
}

/** Who has authored recent pull requests, issues and releases, by GitHub username. */
async function recentAuthors(limit = 1000) {
  const events = await db.sourceEvent.findMany({
    where: { provider: "GITHUB" },
    select: { payload: true },
    orderBy: { occurredAt: "desc" },
    take: limit,
  });
  const counts = new Map<string, number>();
  for (const e of events) {
    const author = (e.payload as { author?: unknown } | null)?.author;
    if (typeof author === "string" && author && !isBot(author)) counts.set(author, (counts.get(author) ?? 0) + 1);
  }
  return counts;
}

export async function githubDirectory(): Promise<GithubDirectory> {
  const [users, identities, authors] = await Promise.all([
    db.user.findMany({
      where: { isDemo: false, activatedAt: { not: null } },
      select: { id: true, name: true, email: true, avatarUrl: true, avatarHue: true },
      orderBy: { name: "asc" },
    }),
    db.providerIdentity.findMany({ where: { provider: "GITHUB" }, select: { externalId: true, userId: true } }),
    recentAuthors(),
  ]);
  const linked = new Set(identities.map((i) => i.externalId.toLowerCase()));
  return {
    people: users.map((u) => ({
      ...u,
      logins: identities
        .filter((i) => i.userId === u.id)
        .map((i) => i.externalId)
        .sort((a, b) => a.localeCompare(b)),
    })),
    unlinked: [...authors.entries()]
      .filter(([login]) => !linked.has(login.toLowerCase()))
      .map(([login, count]) => ({ login, count }))
      .sort((a, b) => b.count - a.count || a.login.localeCompare(b.login)),
  };
}

/** The username as GitHub spells it, when Flingi has seen it: identities are matched exactly. */
async function canonicalLogin(input: string) {
  const login = input.trim().replace(/^@/, "");
  if (!LOGIN.test(login)) throw new Error("That doesn't look like a GitHub username");
  const seen = [...(await recentAuthors()).keys()].find((l) => l.toLowerCase() === login.toLowerCase());
  return seen ?? login;
}

/**
 * Links a GitHub username to someone who has joined, replacing any earlier
 * link for that username, and credits them with the work already collected:
 * - their pull requests, issues and releases count them as an actor, so stories
 *   not written yet are theirs;
 * - stories already written about that work, which went to the repository as
 *   "system" stories because nobody was linked, become theirs: pending ones move
 *   to their Digest, published ones show them as the author.
 */
export async function linkGithubLogin(input: string, userId: string, actorId: string) {
  const login = await canonicalLogin(input);
  const person = await db.user.findFirst({ where: { id: userId, isDemo: false, activatedAt: { not: null } }, select: { id: true } });
  if (!person) throw new Error("Only people who have joined Flingi can be linked");

  const existing = await db.providerIdentity.findFirst({ where: { provider: "GITHUB", externalId: { equals: login, mode: "insensitive" } } });
  if (existing && existing.externalId !== login) await db.providerIdentity.delete({ where: { id: existing.id } });
  await db.providerIdentity.upsert({
    where: { workspaceId_provider_externalId: { workspaceId: await requireWorkspaceId("GitHub people"), provider: "GITHUB", externalId: login } },
    create: { provider: "GITHUB", externalId: login, userId },
    update: { userId },
  });
  unmatched.delete(login.toLowerCase());

  const events = await db.sourceEvent.findMany({
    where: { provider: "GITHUB" },
    select: { id: true, actorIds: true, payload: true },
  });
  const theirs = events.filter((e) => String((e.payload as { author?: unknown } | null)?.author ?? "").toLowerCase() === login.toLowerCase());
  for (const e of theirs) {
    if (!e.actorIds.includes(userId)) await db.sourceEvent.update({ where: { id: e.id }, data: { actorIds: [...e.actorIds, userId] } });
  }
  const credited = await creditSystemStories(theirs.map((e) => e.id));
  await db.auditEvent.create({ data: { actorId, action: "github.login.linked", data: { login, userId, events: theirs.length, stories: credited } } });
  return { login, events: theirs.length, stories: credited };
}

/** Removes a link. Stories already credited keep their author; work not yet written up is no longer credited. */
export async function unlinkGithubLogin(login: string, actorId: string) {
  const identity = await db.providerIdentity.findFirst({ where: { provider: "GITHUB", externalId: login } });
  if (!identity) return;
  await db.providerIdentity.delete({ where: { id: identity.id } });
  const pending = await db.sourceEvent.findMany({
    where: { provider: "GITHUB", status: "PENDING", actorIds: { has: identity.userId } },
    select: { id: true, actorIds: true, payload: true },
  });
  for (const e of pending) {
    if (String((e.payload as { author?: unknown } | null)?.author ?? "").toLowerCase() !== login.toLowerCase()) continue;
    await db.sourceEvent.update({ where: { id: e.id }, data: { actorIds: e.actorIds.filter((id) => id !== identity.userId) } });
  }
  await db.auditEvent.create({ data: { actorId, action: "github.login.unlinked", data: { login, userId: identity.userId } } });
}

/**
 * Re-attributes "system" stories built on these events to the people who did
 * the work, the same way the pipeline would have: whoever appears most often.
 * Returns how many stories changed hands.
 */
async function creditSystemStories(eventIds: string[]) {
  if (eventIds.length === 0) return 0;
  const suggestions = await db.suggestion.findMany({
    where: {
      origin: "system",
      status: { in: ["SCHEDULED", "NEEDS_APPROVAL", "PUBLISHED"] },
      evidence: { some: { sourceEventId: { in: eventIds } } },
    },
    select: {
      id: true,
      status: true,
      contributorIds: true,
      evidence: { select: { sourceEvent: { select: { provider: true, actorIds: true } } } },
      post: { select: { id: true } },
    },
  });
  let changed = 0;
  for (const s of suggestions) {
    const events = s.evidence.map((e) => e.sourceEvent);
    const work = events.filter((e) => e.provider === "SLACK" || e.provider === "GITHUB").flatMap((e) => e.actorIds);
    const ownerId = mostFrequent(work);
    if (!ownerId) continue;
    const contributorIds = [...new Set([...s.contributorIds, ...events.flatMap((e) => e.actorIds)])];
    const sourceLabel = [...new Set(events.map((e) => providerName(e.provider)))].join(", ");
    await db.$transaction(async (tx) => {
      await tx.suggestion.update({ where: { id: s.id }, data: { origin: "employee", ownerId, contributorIds, sourceLabel } });
      if (s.post) {
        await tx.post.update({ where: { id: s.post.id }, data: { origin: "employee", authorId: ownerId, sourceLabel } });
        await tx.postContributor.createMany({ data: contributorIds.map((userId) => ({ postId: s.post!.id, userId })), skipDuplicates: true });
      }
    });
    // The new owner's preferences now decide when a pending story publishes.
    if (s.status !== "PUBLISHED") await reconcileSuggestion(s.id);
    changed++;
  }
  return changed;
}

function mostFrequent(ids: string[]): string | null {
  const counts = new Map<string, number>();
  for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}
