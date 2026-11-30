import { db } from "@/lib/db";
import type { Policy } from "@/lib/policy";
import { syncSlackDirectory } from "./directory";
import { syncDirectoryPhotos } from "./google-directory";
import { discoverSlackChannels, slackToken } from "./connectors/slack";
import { resolveGithubRepos } from "./connectors/github";
import { syncAllSources } from "./connectors";
import { runPipeline } from "./pipeline/process";
import { advanceStoryJobs } from "./pipeline/batch";
import { runDueJobs } from "./publishing";
import { sendDigestPings } from "./digest-pings";
import { purgeExpiredSourceContent } from "./retention";
import { deliverToBlackBox } from "./blackbox";
import { getStoryModel } from "./ai";
import { AnthropicStoryModel, estimateCostUsd } from "./ai/anthropic";
import { recordUsage } from "./ai-costs";
import { claimRun, failRun, finishRun, progressReporter, updateRunning, updateSummary } from "./run-status";
import { processBackfills, UNIT_MS } from "./backfill";
import { forEachWorkspace, usesEnvCredentials } from "./workspaces";

/**
 * The scheduled heartbeat for every workspace, one after another, sharing the
 * time budget. Used by the cron route and `pnpm pulse:run`.
 */
export async function runAllWorkspaces(opts: { budgetMs?: number; log?: (msg: string) => void } = {}) {
  const deadline = Date.now() + (opts.budgetMs ?? 240_000);
  return forEachWorkspace(async (ws) => {
    const budgetMs = deadline - Date.now();
    if (budgetMs < 15_000) return { skipped: "Out of time; this workspace runs next time" };
    opts.log?.(`workspace ${ws.name}`);
    return runScheduled({ ...opts, budgetMs });
  });
}

/**
 * Finishes stories whose batch is back (see pipeline/batch.ts), within its own short budget,
 * then publishes due suggestions, in every workspace.
 */
export async function publishAllWorkspaces(opts: { storiesBudgetMs?: number } = {}) {
  const deadline = Date.now() + (opts.storiesBudgetMs ?? 45_000);
  return forEachWorkspace(async () => {
    const stories = await finishBatchedStories(deadline);
    const report: Record<string, unknown> = { stories, published: await runDueJobs() };
    // Stories finished here can share before the next update would ping their owners (the review
    // window is 3 hours, updates are 3 hours apart, and the last one is mid-afternoon): ping now.
    const finished = stories && "finished" in stories ? stories.scheduled + stories.needsApproval : 0;
    if (finished > 0 && (await usesEnvCredentials()) && slackToken()) {
      try {
        report.digestPings = await sendDigestPings({ deadline: Date.now() + 20_000 });
      } catch (err) {
        report.digestPings = { error: err instanceof Error ? err.message : String(err) };
      }
    }
    return report;
  });
}

/** Collects batch results with the configured model, recording what they cost. A problem never stops publishing. */
async function finishBatchedStories(deadline: number) {
  const model = getStoryModel();
  if (!model || model.name === "recorded" || Date.now() > deadline) return null;
  try {
    return await advanceStoryJobs({ model, deadline });
  } catch (err) {
    console.error("finishBatchedStories", err);
    return { error: err instanceof Error ? err.message : String(err) };
  } finally {
    if (model instanceof AnthropicStoryModel) await recordUsage("update", model.usage, null, model.batchUsage);
  }
}

/**
 * Carries Black Box backfills forward in every workspace (see backfill.ts), sharing the time budget, then
 * delivers what they queued, unless an update is running there (it delivers on its own). Updates themselves
 * don't take backfill work: one slow read would eat into the story pipeline's time.
 */
export async function backfillAllWorkspaces(opts: { budgetMs: number }) {
  const deadline = Date.now() + opts.budgetMs;
  return forEachWorkspace(async () => {
    if (Date.now() + UNIT_MS > deadline) return { skipped: "Out of time; carries on next time" };
    const report: Record<string, unknown> = { ...(await processBackfills({ deadline })) };
    if ((report.units as number) > 0 && !(await updateRunning())) report.blackBox = await deliverToBlackBox({ deadline: Date.now() + 30_000 });
    return report;
  });
}

/**
 * One scheduled pass for the current workspace: refresh people, discover
 * sources, pull new activity, turn it into stories, publish what's due, apply
 * retention. Flingi runs on a schedule, not in real time, so this is the
 * whole heartbeat.
 */
export async function runScheduled(opts: { budgetMs?: number; log?: (msg: string) => void; startedById?: string | null } = {}) {
  if (!(await claimRun(opts.startedById ?? null))) {
    return { skipped: "Another update is already running" } as Record<string, unknown>;
  }
  const report = progressReporter();
  try {
    const result = await runSteps(opts, report);
    const p = result.pipeline as { needsApproval?: number; scheduled?: number; published?: number } | undefined;
    const b = result.batches as { needsApproval?: number; scheduled?: number; published?: number } | undefined;
    const due = (result.published as Array<{ outcome: string }> | undefined) ?? [];
    await finishRun(
      result,
      updateSummary({
        posted: (p?.published ?? 0) + (b?.published ?? 0) + due.filter((j) => j.outcome === "published").length,
        waiting: (p?.needsApproval ?? 0) + (p?.scheduled ?? 0) + (b?.needsApproval ?? 0) + (b?.scheduled ?? 0),
      }),
    );
    return result;
  } catch (err) {
    await failRun(err);
    throw err;
  }
}

async function runSteps(
  opts: { budgetMs?: number; log?: (msg: string) => void; startedById?: string | null },
  progress: (phase: string, value: number, message?: string) => Promise<void>,
) {
  const started = Date.now();
  const deadline = started + (opts.budgetMs ?? 240_000);
  const log = opts.log ?? (() => undefined);
  const report: Record<string, unknown> = {};

  // Progress weights: people and sources 10%, sync 30%, stories 55%, publishing 5%.
  // Token-based connectors from the environment belong to one workspace only.
  const envCredentials = await usesEnvCredentials();
  if (envCredentials && slackToken()) {
    await progress("Checking people", 0.02);
    report.people = await syncSlackDirectory();
    log(`people: ${JSON.stringify(report.people)}`);
    await progress("Finding channels", 0.06);
    report.slackChannels = await ensureSlackSources();
    log(`slack channels: ${JSON.stringify(report.slackChannels)}`);
  }

  // Google Workspace photos, once an administrator has connected the directory. After Slack, though the
  // order doesn't change who gets which picture; a revoked grant shows in Settings and never stops the run.
  try {
    const photos = await syncDirectoryPhotos();
    if (photos) {
      report.googlePhotos = photos;
      log(`google photos: ${JSON.stringify(photos)}`);
    }
  } catch (err) {
    report.googlePhotos = { error: err instanceof Error ? err.message : String(err) };
  }

  if (envCredentials && process.env.HUBSPOT_TOKEN && process.env.HUBSPOT_PIPELINES) {
    report.hubspotPipelines = await ensureHubspotSources();
    log(`hubspot pipelines: ${JSON.stringify(report.hubspotPipelines)}`);
  }

  if (envCredentials && process.env.GITHUB_TOKEN && process.env.GITHUB_REPOS) {
    await progress("Finding repositories", 0.08);
    report.githubRepos = await ensureGithubSources();
    log(`github repos: ${JSON.stringify(report.githubRepos)}`);
  }

  report.sync = await syncAllSources((done, total, name) => progress("Reading sources", 0.1 + 0.3 * (done / Math.max(1, total)), name));
  log(`sync: ${JSON.stringify(report.sync)}`);

  // Raw copies go to opted-in people's vaults before story work, in their own short slice,
  // and a vault problem never stops the run.
  try {
    report.blackBox = await deliverToBlackBox({ deadline: Math.min(deadline, Date.now() + 30_000) });
  } catch (err) {
    report.blackBox = { error: err instanceof Error ? err.message : String(err) };
  }
  log(`black box: ${JSON.stringify(report.blackBox)}`);

  const model = getStoryModel();
  if (model && model.name !== "recorded") {
    try {
      // Stories written through the Batch API that are back since the last run finish first.
      // A problem there is reported, never a reason to skip this run's own stories.
      try {
        const batches = await advanceStoryJobs({ model, deadline: Math.min(deadline, Date.now() + 60_000) });
        if (batches) report.batches = batches;
      } catch (err) {
        report.batches = { error: err instanceof Error ? err.message : String(err) };
      }
      // A scheduled run nobody is watching sends its stories off to be written at half price;
      // an update someone started writes them while they wait.
      report.pipeline = await runPipeline({
        model,
        deadline,
        batch: !opts.startedById,
        onProgress: (phase, value, message) => progress(phase, 0.4 + 0.55 * value, message),
      });
    } finally {
      // Recorded even when the run fails part-way: the tokens were spent either way.
      if (model instanceof AnthropicStoryModel) await recordUsage("update", model.usage, null, model.batchUsage);
    }
  } else {
    report.pipeline = { skipped: "ANTHROPIC_API_KEY is not set" };
  }
  log(`pipeline: ${JSON.stringify(report.pipeline)}`);
  if (model instanceof AnthropicStoryModel) {
    const claude = { usage: model.usage, batchUsage: model.batchUsage, estimatedUsd: estimateCostUsd(model.usage, model.batchUsage) };
    report.claude = claude;
    log(`claude: about ${claude.estimatedUsd} USD ${JSON.stringify(model.usage)}`);
  }

  await progress("Publishing", 0.97);
  report.published = await runDueJobs();

  // One Slack message per person with new suggestions waiting. Uses the environment bot token, so only in
  // that workspace, and a Slack problem never stops the run.
  if (envCredentials && slackToken()) {
    try {
      report.digestPings = await sendDigestPings({ deadline: Math.min(deadline, Date.now() + 20_000) });
    } catch (err) {
      report.digestPings = { error: err instanceof Error ? err.message : String(err) };
    }
    log(`digest pings: ${JSON.stringify(report.digestPings)}`);
  }
  report.purged = await purgeExpiredSourceContent();
  report.seconds = Math.round((Date.now() - started) / 1000);
  return report;
}

/**
 * Repositories named by GITHUB_REPOS ("Diligent4/*" for every active repository
 * in the organisation) become sources. Code work is visible to everyone in the
 * company already, so new repositories publish straight to the feed
 * (GITHUB_POLICY, default IMMEDIATE). Stories that trip a sensitivity check,
 * are weakly grounded or only borderline relevant still wait for approval, and
 * an administrator can change any repository's policy in Settings.
 */
function githubPolicy(): Policy {
  const p = (process.env.GITHUB_POLICY ?? "IMMEDIATE").toUpperCase();
  return (["IMMEDIATE", "REVIEW_WINDOW", "MANUAL", "EXCLUDED"] as const).find((x) => x === p) ?? "IMMEDIATE";
}

async function ensureGithubSources() {
  const repos = await resolveGithubRepos(process.env.GITHUB_REPOS ?? "");
  let connection = await db.connection.findFirst({ where: { provider: "GITHUB", userId: null, isDemo: false } });
  connection ??= await db.connection.create({ data: { provider: "GITHUB", label: "GitHub (token)" } });
  const steward = await db.user.findFirst({ where: { role: "ADMIN", isDemo: false }, orderBy: { createdAt: "asc" } });
  let added = 0;
  for (const r of repos) {
    const existing = await db.source.findUnique({ where: { connectionId_externalId: { connectionId: connection.id, externalId: r.fullName } } });
    if (existing) continue;
    await db.source.create({
      data: {
        connectionId: connection.id,
        provider: "GITHUB",
        externalId: r.fullName,
        name: r.fullName,
        url: r.url,
        policy: githubPolicy(),
        visibility: r.isPrivate ? "COMPANY" : "PUBLIC",
        accessDomain: r.isPrivate ? "company" : "public",
        stewardId: steward?.id ?? null,
      },
    });
    added++;
  }
  return { found: repos.length, added };
}

/**
 * HubSpot pipelines listed in HUBSPOT_PIPELINES (comma-separated pipeline IDs,
 * e.g. "default" for the Sales Pipeline) become sources. CRM records are
 * restricted: posts never link to them, and each deal goes to its owner's digest.
 */
async function ensureHubspotSources() {
  const ids = (process.env.HUBSPOT_PIPELINES ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  let connection = await db.connection.findFirst({ where: { provider: "HUBSPOT", userId: null, isDemo: false } });
  connection ??= await db.connection.create({ data: { provider: "HUBSPOT", label: "HubSpot (private app)" } });
  const steward = await db.user.findFirst({ where: { role: "ADMIN", isDemo: false }, orderBy: { createdAt: "asc" } });
  let added = 0;
  for (const id of ids) {
    const externalId = `pipeline:${id}`;
    const existing = await db.source.findUnique({ where: { connectionId_externalId: { connectionId: connection.id, externalId } } });
    if (existing) continue;
    await db.source.create({
      data: {
        connectionId: connection.id,
        provider: "HUBSPOT",
        externalId,
        name: id === "default" ? "HubSpot: Sales Pipeline" : `HubSpot pipeline ${id}`,
        policy: "MANUAL",
        visibility: "RESTRICTED",
        accessDomain: "crm",
        stewardId: steward?.id ?? null,
      },
    });
    added++;
  }
  return { configured: ids, added };
}

/**
 * Every public channel the bot can read becomes a source automatically.
 * New channels start at SLACK_CHANNEL_POLICY (default: manual approval), and an
 * administrator can change any channel in Settings afterwards.
 */
async function ensureSlackSources() {
  const { readable, unreadable, canJoin } = await discoverSlackChannels();
  let connection = await db.connection.findFirst({ where: { provider: "SLACK", userId: null, isDemo: false } });
  connection ??= await db.connection.create({ data: { provider: "SLACK", label: "Slack (bot token)" } });
  const steward = await db.user.findFirst({ where: { role: "ADMIN", isDemo: false }, orderBy: { createdAt: "asc" } });
  const policy = (["IMMEDIATE", "REVIEW_WINDOW", "MANUAL", "EXCLUDED"].includes(process.env.SLACK_CHANNEL_POLICY ?? "")
    ? process.env.SLACK_CHANNEL_POLICY
    : "MANUAL") as Policy;

  let added = 0;
  for (const c of readable) {
    const existing = await db.source.findUnique({ where: { connectionId_externalId: { connectionId: connection.id, externalId: c.id } } });
    if (existing) {
      if (existing.name !== `#${c.name}`) await db.source.update({ where: { id: existing.id }, data: { name: `#${c.name}` } });
      continue;
    }
    await db.source.create({
      data: {
        connectionId: connection.id,
        provider: "SLACK",
        externalId: c.id,
        name: `#${c.name}`,
        policy: policy === "IMMEDIATE" ? "REVIEW_WINDOW" : policy,
        visibility: "COMPANY",
        accessDomain: "company",
        stewardId: steward?.id ?? null,
      },
    });
    added++;
  }
  return { readable: readable.length, added, notJoined: unreadable.map((c) => `#${c.name}`), canJoin };
}
