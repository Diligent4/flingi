import { db } from "@/lib/db";
import { requireWorkspaceId } from "@/lib/tenant";
import { sha256, randomToken } from "@/lib/crypto";
import { decide, effectivePolicy, type Policy, type ProviderName } from "@/lib/policy";
import { DEFAULT_DETAIL, Detail, getCompanyRules } from "@/server/rules";
import { ModelAccountError, type ModelEvent, type StoryModel } from "@/server/ai/model";
import type { ThemeOutput } from "@/server/ai/schemas";
import { publishImmediately, scheduleSuggestion } from "@/server/publishing";
import { providerName } from "@/server/evidence";
import { storyPeople } from "@/server/people";
import { generateStory } from "./generate";
import { batchingEnabled, queueStories } from "./batch";
import { coverageNote, coveringPosts, mailCoverage, nothingNew, skipCovered } from "./shared-mail";
import { getVoice, type Voice } from "@/server/voice";
import type { Prisma, Source, SourceEvent } from "@/generated/prisma/client";
import { setting } from "@/lib/setting";

export type EventWithSource = SourceEvent & { source: Source };

const RELEVANCE_FLOOR = 0.45;
const MAX_ATTEMPTS = 3;

/** Deterministic noise filter that runs before any model call. */
export function isObviousNoise(e: Pick<SourceEvent, "provider" | "kind" | "title" | "body"> & { payload?: unknown }): string | null {
  const title = e.title.trim().replace(/^(PR|Issue|Release) #?[\w.-]*:\s*/i, "");
  const text = `${title}\n${e.body}`.trim();
  if (e.provider === "GITHUB") {
    const author = String((e.payload as Record<string, unknown> | null)?.author ?? "");
    if (/\[bot\]$|^dependabot|^renovate/i.test(author)) return "Automated dependency update";
    if (/^(chore|build|ci|style)(\(.+\))?!?:/i.test(title) && !/breaking/i.test(text)) return "Routine maintenance change";
    if (/^bump\s|^update dependency|^merge branch/i.test(title)) return "Routine maintenance change";
  }
  if (e.provider === "SLACK") {
    if (text.length < 40) return "Short message";
    if (/^(thanks|thank you|thx|ty|ok|okay|sounds good|lgtm|\+1|will do|on it|nice|great)[.!\s]*$/i.test(text)) return "Acknowledgement";
    if (/\b(reschedul|move (the|our) (call|meeting)|running late|calendar invite|ooo|out of office)\b/i.test(text) && text.length < 280)
      return "Scheduling chatter";
  }
  return null;
}

/** Leases are per workspace: one company's run never blocks another's. */
async function leaseName(name: string) {
  return `${name}:${await requireWorkspaceId("pipeline lease")}`;
}

export async function acquireLease(base: string, ms: number): Promise<string | null> {
  const name = await leaseName(base);
  const holder = randomToken(8);
  const now = new Date();
  const until = new Date(now.getTime() + ms);
  const rows = await db.$queryRaw<{ holder: string }[]>`
    INSERT INTO "PipelineLease" (name, holder, "lockedUntil") VALUES (${name}, ${holder}, ${until})
    ON CONFLICT (name) DO UPDATE SET holder = EXCLUDED.holder, "lockedUntil" = EXCLUDED."lockedUntil"
    WHERE "PipelineLease"."lockedUntil" < ${now}
    RETURNING holder`;
  return rows[0]?.holder === holder ? holder : null;
}

export async function releaseLease(base: string, holder: string) {
  await db.pipelineLease.updateMany({ where: { name: await leaseName(base), holder }, data: { lockedUntil: new Date(0) } });
}

/** Facts the model can't see in the text itself, such as whether a pull request was merged. */
function factsHeader(e: EventWithSource): string {
  const p = (e.payload ?? {}) as Record<string, unknown>;
  const facts: string[] = [];
  if (e.kind === "github.pull_request" && p.merged) facts.push(`Status: merged into ${p.baseBranch ?? "the main branch"} on ${e.occurredAt.toISOString().slice(0, 10)}`);
  if (e.kind === "github.release") facts.push(`Status: release published on ${e.occurredAt.toISOString().slice(0, 10)}`);
  const day = e.occurredAt.toISOString().slice(0, 10);
  if (e.kind === "linear.issue_completed" || e.kind === "jira.issue_done") facts.push(`Status: issue completed on ${day}`);
  if (e.kind === "jira.epic_done") facts.push(`Status: epic completed on ${day}`);
  if (e.kind === "linear.issue_urgent" || e.kind === "jira.issue_urgent") facts.push(`Status: urgent issue opened on ${day}, not yet resolved`);
  if (e.kind === "linear.project_completed") facts.push(`Status: project completed on ${day}`);
  if (e.kind === "linear.project_update") facts.push(`Status: project status update posted on ${day}${p.health ? `; health: ${p.health}` : ""}`);
  if (e.kind === "gcal.meeting") {
    const domains = Array.isArray(p.externalDomains) ? (p.externalDomains as string[]).join(", ") : "";
    facts.push(`Status: meeting held on ${day}${domains ? ` with people from ${domains}` : ""}. This is a calendar entry only: what was said is not known unless another record says so`);
  }
  if (Array.isArray(p.labels) && p.labels.length) facts.push(`Labels: ${p.labels.join(", ")}`);
  if (p.repo) facts.push(`Repository: ${p.repo}`);
  return facts.length ? `${facts.join("\n")}\n\n` : "";
}

function toModelEvent(e: EventWithSource, names: Map<string, string>): ModelEvent {
  return {
    id: e.id,
    externalId: e.externalId,
    provider: providerName(e.provider),
    kind: e.kind,
    occurredAt: e.occurredAt.toISOString(),
    title: e.title,
    body: factsHeader(e) + e.body,
    people: e.actorIds.map((id) => names.get(id) ?? "a colleague"),
    entityRefs: e.entityRefs,
    url: e.url,
  };
}

/** Events may only be combined when they share an access domain owner (see Stage 4 in the README). */
export function partitionKey(e: Pick<SourceEvent, "id" | "ownerId" | "accessDomain">): string {
  if (e.accessDomain.startsWith("user:")) return e.accessDomain;
  if (e.ownerId) return `user:${e.ownerId}`;
  if (e.accessDomain === "public" || e.accessDomain === "company") return "org";
  // A restricted record (e.g. CRM) whose owner couldn't be identified is never combined with anything.
  return `isolated:${e.id}`;
}

/** Deterministic fallback consolidation: events sharing a verified identifier within 7 days. */
export function groupBySharedRefs(events: Pick<SourceEvent, "id" | "entityRefs" | "occurredAt">[]): string[][] {
  const parent = new Map(events.map((e) => [e.id, e.id]));
  const find = (x: string): string => (parent.get(x) === x ? x : find(parent.get(x)!));
  const WEEK = 7 * 24 * 3600 * 1000;
  for (let i = 0; i < events.length; i++)
    for (let j = i + 1; j < events.length; j++) {
      const a = events[i];
      const b = events[j];
      if (Math.abs(a.occurredAt.getTime() - b.occurredAt.getTime()) > WEEK) continue;
      if (a.entityRefs.some((r) => b.entityRefs.includes(r))) parent.set(find(a.id), find(b.id));
    }
  const groups = new Map<string, string[]>();
  for (const e of events) groups.set(find(e.id), [...(groups.get(find(e.id)) ?? []), e.id]);
  return [...groups.values()];
}

export interface PipelineReport {
  ignored: number;
  stories: number;
  published: number;
  scheduled: number;
  needsApproval: number;
  rejected: number;
  /** Mail skipped because teammates' stories already cover every message in it. */
  covered: number;
  failed: number;
  /** Mail threads held back because their theme is still building. */
  waiting?: number;
  /** Stories sent to be written through the Batch API; they finish in a later run. */
  queued?: number;
  skipped?: string;
}

/** The longest a mail theme waits for more to happen before it's written up anyway. */
const MAIL_THEME_MAX_MS = Number(process.env.MAIL_THEME_MAX_DAYS ?? 7) * 24 * 3600 * 1000;

const isMail = (e: { provider: string }) => e.provider === "GMAIL";

export interface PipelineOptions {
  model: StoryModel;
  /**
   * Write stories through the Message Batches API at half price, finishing them in later runs
   * (see batch.ts). Only for scheduled runs that nobody is watching, and only with a model that
   * can batch; FLINGI_BATCH=false turns it off.
   */
  batch?: boolean;
  now?: Date;
  isDemo?: boolean;
  /** Minutes to wait after an event before consolidating, so related records can arrive. */
  settleMinutes?: number;
  limit?: number;
  /** Epoch ms. Stop starting new model work after this, so a cron invocation finishes in time. */
  deadline?: number;
  /** Called with a phase label and 0-1 progress through the pipeline. */
  onProgress?: (phase: string, progress: number, message?: string) => Promise<void> | void;
}

/**
 * Runs stages 3 to 6 over pending events: relevance, consolidation,
 * generation, and the publication decision.
 */
export async function runPipeline(opts: PipelineOptions): Promise<PipelineReport> {
  const report: PipelineReport = { ignored: 0, stories: 0, published: 0, scheduled: 0, needsApproval: 0, rejected: 0, covered: 0, failed: 0 };
  const now = opts.now ?? new Date();
  const progress = async (phase: string, value: number, message?: string) => {
    await opts.onProgress?.(phase, value, message);
  };
  const holder = await acquireLease("pipeline", 10 * 60 * 1000);
  if (!holder) return { ...report, skipped: "Another pipeline run is in progress" };
  try {
    const pending = await db.sourceEvent.findMany({
      // Records from a source that's switched off or never publishes wait where they are: a story
      // built on them would be rejected after it was written, and writing is the expensive part.
      // They're picked up again if the source is turned back on, and aged out by retention otherwise.
      where: { status: "PENDING", occurredAt: { lte: now }, source: { enabled: true, archiveOnly: false, policy: { not: "EXCLUDED" } } },
      include: { source: true },
      orderBy: { occurredAt: "asc" },
      take: opts.limit ?? 150,
    });
    if (pending.length === 0) return report;

    const users = await db.user.findMany({ select: { id: true, name: true } });
    const names = new Map(users.map((u) => [u.id, u.name]));
    const voice = await getVoice();

    // Stage 3a: deterministic noise filter.
    const candidates: EventWithSource[] = [];
    for (const e of pending) {
      const noise = isObviousNoise(e);
      if (noise) {
        await db.sourceEvent.update({ where: { id: e.id }, data: { status: "IGNORED", relevance: 0, relevanceNote: noise } });
        report.ignored++;
      } else candidates.push(e);
    }

    // Stage 3b: model relevance for events not yet assessed.
    const unassessed = candidates.filter((e) => e.relevance === null);
    const outOfTime = () => opts.deadline !== undefined && Date.now() > opts.deadline;
    for (let i = 0; i < unassessed.length; i += 20) {
      if (outOfTime()) break;
      await progress("Reading what's new", 0.3 * (i / Math.max(1, unassessed.length)));
      const batch = unassessed.slice(i, i + 20);
      try {
        const out = await opts.model.assessRelevance(batch.map((e) => toModelEvent(e, names)));
        const byId = new Map(out.assessments.map((a) => [a.eventId, a]));
        for (const e of batch) {
          const a = byId.get(e.id);
          e.relevance = a ? Math.min(1, Math.max(0, a.score)) : 0.5;
          e.relevanceNote = a?.reason ?? null;
          const ignored = e.relevance < RELEVANCE_FLOOR;
          await db.sourceEvent.update({
            where: { id: e.id },
            data: { relevance: e.relevance, relevanceNote: e.relevanceNote, status: ignored ? "IGNORED" : "PENDING" },
          });
          if (ignored) report.ignored++;
        }
      } catch (err) {
        if (err instanceof ModelAccountError) throw err;
        await markFailed(batch, err);
        report.failed += batch.length;
        batch.forEach((e) => (e.relevance = -1));
      }
    }

    const settleMs = (opts.settleMinutes ?? Number(setting("SETTLE_MINUTES") ?? 30)) * 60 * 1000;
    const ready = candidates.filter((e) => (e.relevance ?? 0) >= RELEVANCE_FLOOR && now.getTime() - e.occurredAt.getTime() >= settleMs);

    // Stage 4: consolidation within access partitions.
    const partitions = new Map<string, EventWithSource[]>();
    for (const e of ready) partitions.set(partitionKey(e), [...(partitions.get(partitionKey(e)) ?? []), e]);

    // Group every partition first, so the number of stories to write is known for progress.
    const work: Array<{ partition: string; cluster: EventWithSource[]; theme?: string }> = [];
    let grouped = 0;
    for (const [partition, all] of partitions) {
      // A batch with mail in it is grouped into themes (lines of work) rather than
      // threads, together with anything else from the same person, such as the
      // meeting the mail followed up on. A theme that's still building waits for
      // more to happen, up to MAIL_THEME_MAX_DAYS.
      const hasMail = all.some(isMail);
      const events = hasMail ? [] : all;
      if (hasMail) {
        for (const t of await mailThemes(partition, all, names, opts.model, now)) {
          const oldest = Math.min(...t.cluster.map((e) => e.occurredAt.getTime()));
          if (t.ready || now.getTime() - oldest >= MAIL_THEME_MAX_MS) work.push({ partition, cluster: t.cluster, theme: t.theme });
          else report.waiting = (report.waiting ?? 0) + t.cluster.length;
        }
      }
      let groups: string[][];
      if (events.length === 0) groups = [];
      else if (events.length === 1) groups = [[events[0].id]];
      else {
        try {
          const out = await opts.model.clusterEvents(events.map((e) => toModelEvent(e, names)));
          groups = sanitizeClusters(out.stories.map((s) => s.eventIds), events.map((e) => e.id));
        } catch (err) {
          if (err instanceof ModelAccountError) throw err;
          groups = groupBySharedRefs(events);
        }
      }
      for (const ids of groups) work.push({ partition, cluster: events.filter((e) => ids.includes(e.id)) });
      grouped++;
      await progress("Grouping related activity", 0.3 + 0.1 * (grouped / partitions.size));
    }

    // Stage 5 and 6: write, check and decide, one story at a time. In batch mode the stories are
    // sent off to be written and decided in later runs; only what couldn't be sent is done here.
    const direct = opts.batch && batchingEnabled(opts.model) ? await queueStories(opts.model, work, names, voice, report) : work;
    for (const [i, { partition, cluster, theme }] of direct.entries()) {
      if (outOfTime()) {
        report.skipped = "Time budget reached; remaining events wait for the next run";
        break;
      }
      await progress("Writing stories", 0.4 + 0.6 * (i / direct.length), `${i + 1} of ${direct.length}`);
      try {
        const outcome = await processCluster(cluster, partition, names, opts, now, voice, theme);
        if (outcome !== "covered") report.stories++;
        report[outcome]++;
      } catch (err) {
        if (err instanceof ModelAccountError) throw err;
        await markFailed(cluster, err);
        report.failed += cluster.length;
      }
    }
    await progress("Writing stories", 1);
    return report;
  } catch (err) {
    // The account can't serve anything: stop without counting it against any record.
    if (err instanceof ModelAccountError) return { ...report, skipped: err.message };
    throw err;
  } finally {
    await releaseLease("pipeline", holder);
  }
}

/**
 * Groups one person's mail into themes. Models without theme support, or a
 * failed call, fall back to ordinary clustering with every group ready.
 */
async function mailThemes(partition: string, mail: EventWithSource[], names: Map<string, string>, model: StoryModel, now: Date) {
  const ids = mail.map((e) => e.id);
  const pick = (group: string[]) => mail.filter((e) => group.includes(e.id));
  if (model.groupThemes) {
    try {
      const out = await rememberedThemes(partition, mail, now, () => model.groupThemes!(mail.map((e) => toModelEvent(e, names)), now));
      const groups = sanitizeClusters(out.themes.map((t) => t.eventIds), ids);
      return groups.map((group) => {
        // sanitizeClusters keeps order and adds leftovers as singletons at the end.
        const t = out.themes.find((x) => x.eventIds.some((id) => group.includes(id)));
        return { cluster: pick(group), theme: t?.theme, ready: t?.ready ?? false };
      });
    } catch (err) {
      if (err instanceof ModelAccountError) throw err;
      // Fall through to plain clustering.
    }
  }
  let groups: string[][];
  try {
    groups = mail.length === 1 ? [ids] : sanitizeClusters((await model.clusterEvents(mail.map((e) => toModelEvent(e, names)))).stories.map((s) => s.eventIds), ids);
  } catch (err) {
    if (err instanceof ModelAccountError) throw err;
    groups = groupBySharedRefs(mail);
  }
  return groups.map((group) => ({ cluster: pick(group), theme: undefined as string | undefined, ready: true }));
}

/**
 * A theme that's still building keeps its mail pending, so every scheduled run would send the
 * same mail to the model again, several times a day for up to MAIL_THEME_MAX_DAYS. The answer is
 * kept per person instead, and reused while the request would be the same: the same day (the
 * model is told the date, and a theme can turn ready as days pass) and the same records.
 */
async function rememberedThemes(partition: string, mail: EventWithSource[], now: Date, ask: () => Promise<ThemeOutput>): Promise<ThemeOutput> {
  const key = `pipeline.mailThemes.${partition}`;
  const inputs = sha256(
    [now.toISOString().slice(0, 10), ...mail.map((e) => `${e.id}:${e.contentHash}`).sort()].join("|"),
  );
  const row = await db.setting.findFirst({ where: { key } });
  const saved = row?.value as { inputs?: string; out?: ThemeOutput } | undefined;
  if (saved?.inputs === inputs && saved.out) return saved.out;
  const out = await ask();
  const value = { inputs, out } as unknown as Prisma.InputJsonValue;
  await db.setting.upsert({
    where: { workspaceId_key: { workspaceId: await requireWorkspaceId("pipeline"), key } },
    create: { key, value },
    update: { value },
  });
  return out;
}

/** Ensures every id appears in exactly one cluster and no unknown ids are introduced. */
export function sanitizeClusters(groups: string[][], allIds: string[]): string[][] {
  const known = new Set(allIds);
  const used = new Set<string>();
  const out: string[][] = [];
  for (const g of groups) {
    const ids = [...new Set(g)].filter((id) => known.has(id) && !used.has(id));
    ids.forEach((id) => used.add(id));
    if (ids.length) out.push(ids);
  }
  for (const id of allIds) if (!used.has(id)) out.push([id]);
  return out;
}

export async function markFailed(events: { id: string; attempts: number }[], err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  for (const e of events) {
    await db.sourceEvent.update({
      where: { id: e.id },
      data: { attempts: { increment: 1 }, lastError: message.slice(0, 500), status: e.attempts + 1 >= MAX_ATTEMPTS ? "FAILED" : "PENDING" },
    });
  }
}

function mostFrequent(ids: string[]): string | null {
  const counts = new Map<string, number>();
  for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

async function relatedPostsFor(events: EventWithSource[]) {
  const refs = [...new Set(events.flatMap((e) => e.entityRefs))];
  const since = new Date(Date.now() - 60 * 24 * 3600 * 1000);
  const contributorIds = [...new Set(events.flatMap((e) => e.actorIds))];
  // Only published posts are used as context, never private sources.
  const posts = await db.post.findMany({
    where: {
      publishedAt: { gte: since },
      hiddenAt: null, // hidden by an administrator or unshared by its owner; don't build on it
      OR: [
        refs.length ? { suggestion: { evidence: { some: { sourceEvent: { entityRefs: { hasSome: refs } } } } } } : {},
        contributorIds.length ? { contributors: { some: { userId: { in: contributorIds } } } } : {},
      ].filter((x) => Object.keys(x).length > 0),
    },
    orderBy: { publishedAt: "desc" },
    take: 6,
  });
  return posts.map((p) => ({ id: p.id, headline: p.headline, summary: p.summary, publishedAt: p.publishedAt.toISOString() }));
}

export type Outcome = "published" | "scheduled" | "needsApproval" | "rejected" | "covered";

/** Writes, checks and decides one story, start to finish. */
async function processCluster(
  cluster: EventWithSource[],
  partition: string,
  names: Map<string, string>,
  opts: PipelineOptions,
  now: Date,
  voice: Voice,
  theme?: string,
): Promise<Outcome> {
  const prepared = await prepareCluster(cluster, partition, names, voice, theme);
  if (typeof prepared === "string") return prepared;
  const story = await generateStory(opts.model, prepared.events, prepared.related, prepared.privateText, undefined, voice, prepared.extra);
  return finishCluster(prepared, story, opts, now);
}

export const clusterKeyFor = (eventIds: string[]) => sha256([...eventIds].sort().join("|"));

/**
 * Everything about a story except the writing: skips work already done or covered by a
 * teammate's story, and works out ownership, rules and what the writer is shown. Run again
 * when a batched draft comes back, so a story is decided on current settings, not on those
 * from when it was sent.
 */
export async function prepareCluster(cluster: EventWithSource[], partition: string, names: Map<string, string>, voice: Voice, theme?: string) {
  const eventIds = cluster.map((e) => e.id).sort();
  const clusterKey = clusterKeyFor(eventIds);
  const existing = await db.suggestion.findUnique({ where: { clusterKey } });
  if (existing) {
    await db.sourceEvent.updateMany({ where: { id: { in: eventIds } }, data: { status: "CLUSTERED" } });
    return "rejected" as const;
  }

  // The same email conversation can arrive from several people's mailboxes.
  // Only a cluster with nothing new at all is skipped; see shared-mail.ts.
  const coverage = await mailCoverage(cluster);
  if (nothingNew(cluster, coverage)) {
    await skipCovered(cluster, coverage);
    return "covered" as const;
  }

  // Ownership and attribution.
  const isUserPartition = partition.startsWith("user:");
  const providers = [...new Set(cluster.map((e) => e.provider))];
  // The people who did the work own the story: Slack authors, GitHub authors (listed first on each
  // pull request) and Linear/Jira assignees. Only work with nobody we know goes to the source's steward.
  const WORK = ["SLACK", "GITHUB", "LINEAR", "JIRA"];
  const workActors = cluster.filter((e) => WORK.includes(e.provider)).flatMap((e) => e.actorIds);
  let origin: "system" | "employee" = "employee";
  let ownerId: string | null = null;
  if (isUserPartition) ownerId = partition.slice(5);
  else if (workActors.length) ownerId = mostFrequent(workActors);
  else {
    origin = "system";
    ownerId = cluster.map((e) => e.source.stewardId).find(Boolean) ?? null;
  }
  const contributorIds = [...new Set(cluster.flatMap((e) => e.actorIds))];
  const sourceLabel =
    origin === "system"
      ? [...new Set(cluster.map((e) => e.source.name))].join(", ")
      : providers.map((p) => providerName(p)).join(", ");

  // Rules and detail come from the people involved: the owner, everyone credited,
  // and whoever's private sources the story draws on. Detail follows the most
  // cautious of those private-source owners.
  const isPrivate = (e: EventWithSource) => e.source.visibility === "PRIVATE" || e.source.visibility === "RESTRICTED";
  const privateOwners = [...new Set(cluster.filter(isPrivate).map((e) => e.ownerId ?? (e.accessDomain.startsWith("user:") ? e.accessDomain.slice(5) : null)).filter((x): x is string => Boolean(x)))];
  const people = await db.user.findMany({
    where: { id: { in: [...new Set([ownerId, ...contributorIds, ...privateOwners].filter((x): x is string => Boolean(x)))] } },
    select: { id: true, storyRules: true, privateDetail: true },
  });
  const rules = [...new Set([...(await getCompanyRules()), ...people.flatMap((p) => p.storyRules)])];
  const levels: Detail[] = ["light", "balanced", "full"];
  const chosen = people.filter((p) => privateOwners.includes(p.id)).map((p) => levels.indexOf(Detail.catch(DEFAULT_DETAIL).parse(p.privateDetail)));
  const detail = cluster.some(isPrivate) ? levels[chosen.length ? Math.min(...chosen) : levels.indexOf(DEFAULT_DETAIL)] : undefined;

  const related = await relatedPostsFor(cluster);
  for (const p of coveringPosts(coverage)) if (!related.some((r) => r.id === p.id)) related.push(p);
  const privateText = cluster.filter(isPrivate).map((e) => `${e.title}\n${e.body}`);
  // The writer sees colleagues with their @handles, and may only @mention the ones in these records.
  const { writerNames, mentions } = await storyPeople(contributorIds);
  const events = cluster.map((e) => {
    const ev = toModelEvent(e, new Map([...names, ...writerNames]));
    const note = coverageNote(e.id, coverage);
    return note ? { ...ev, body: `${note}\n\n${ev.body}` } : ev;
  });
  return {
    cluster,
    partition,
    eventIds,
    clusterKey,
    events,
    related,
    privateText,
    voice,
    extra: { theme, rules, detail, people: mentions },
    ownerId,
    origin,
    contributorIds,
    sourceLabel,
  };
}

export type Prepared = Exclude<Awaited<ReturnType<typeof prepareCluster>>, string>;

/** Decides what happens to a written story and stores it. */
export async function finishCluster(prepared: Prepared, story: Awaited<ReturnType<typeof generateStory>>, opts: Pick<PipelineOptions, "model" | "isDemo">, now: Date): Promise<Outcome> {
  const { cluster, partition, eventIds, clusterKey, related, ownerId, origin, contributorIds, sourceLabel } = prepared;
  const owner = ownerId ? await db.user.findUnique({ where: { id: ownerId } }) : null;
  const sources = [...new Map(cluster.map((e) => [e.source.id, e.source])).values()];
  const assessment = { relevance: story.relevance, grounding: story.grounding, sensitivity: story.sensitivity, ruleFlags: story.ruleFlags };
  const policy = effectivePolicy(
    sources.map((s) => ({ provider: s.provider as ProviderName, policy: s.policy as Policy, enabled: s.enabled })),
    assessment,
    owner && origin !== "system"
      ? { autoPublish: owner.autoPublish, autoPublishDisabledOn: owner.autoPublishDisabledOn as ProviderName[], activated: Boolean(owner.activatedAt && owner.welcomedAt) }
      : null,
  );

  let decision = decide(policy, assessment, now);
  if (story.redundantWithPostId && related.some((p) => p.id === story.redundantWithPostId)) {
    decision = { kind: "reject", reason: "Already covered by an existing post" };
  }
  // Restricted records with no identifiable owner always need a person to approve them.
  if (partition.startsWith("isolated:") && decision.kind !== "reject") {
    decision = { kind: "needs_approval", reason: "Restricted source with no identified owner" };
  }
  // Nobody to approve a system story that needs review: hold it back rather than publish.
  if (!ownerId && (decision.kind === "needs_approval" || decision.kind === "schedule")) {
    decision = { kind: "reject", reason: "Needs review but the source has no steward" };
  }

  const status =
    decision.kind === "reject" ? "REJECTED" : decision.kind === "schedule" ? "SCHEDULED" : decision.kind === "needs_approval" ? "NEEDS_APPROVAL" : "SCHEDULED";

  return db.$transaction(async (tx) => {
    const suggestion = await tx.suggestion.create({
      data: {
        clusterKey,
        ownerId,
        origin,
        status,
        headline: story.headline,
        summary: story.summary,
        body: story.body,
        whyItMatters: story.whyItMatters,
        visual: (story.visual ?? undefined) as Prisma.InputJsonValue | undefined,
        topics: story.topics,
        contributorIds,
        sourceLabel,
        relevance: story.relevance,
        grounding: story.grounding,
        sensitivity: story.sensitivity,
        sensitivityNotes: [...story.sensitivityNotes, ...story.validationNotes],
        ruleFlags: story.ruleFlags,
        basePolicy: policy.basePolicy,
        policy: policy.policy,
        approvalReason: decision.kind === "needs_approval" || decision.kind === "reject" ? decision.reason : null,
        publishAt: decision.kind === "schedule" ? decision.publishAt : null,
        isDemo: opts.isDemo ?? false,
        evidence: { create: eventIds.map((sourceEventId) => ({ sourceEventId })) },
      },
    });
    await tx.sourceEvent.updateMany({ where: { id: { in: eventIds } }, data: { status: "CLUSTERED" } });
    await tx.auditEvent.create({
      data: {
        action: "suggestion.created",
        suggestionId: suggestion.id,
        data: { decision: decision.kind, policy: policy.policy, model: opts.model.name, notes: story.validationNotes } as Prisma.InputJsonValue,
      },
    });
    if (decision.kind === "schedule") {
      await scheduleSuggestion(tx, suggestion);
      return "scheduled";
    }
    if (decision.kind === "publish_now") {
      await publishImmediately(tx, suggestion.id, now);
      return "published";
    }
    return decision.kind === "needs_approval" ? "needsApproval" : "rejected";
  });
}

