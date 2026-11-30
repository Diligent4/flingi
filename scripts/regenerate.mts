/**
 * Rewrites every story from the stored records, after drafts have been cleared
 * and events reset to PENDING. First links GitHub pull-request authors to
 * people, so each story is attributed to whoever did the work.
 *
 *   pnpm tsx scripts/regenerate.mts
 */
import "dotenv/config";
import { db } from "@/lib/db";
import { enterWorkspaceForScript } from "@/lib/tenant";
import { scriptWorkspace } from "@/server/workspaces";
import { linkGithubLogins } from "@/server/github-people";
import { runPipeline } from "@/server/pipeline/process";
import { runDueJobs } from "@/server/publishing";
import { getStoryModel } from "@/server/ai";

// Acts for one workspace: FLINGI_WORKSPACE=<slug>, or the environment-configured one.
const workspace = await scriptWorkspace();
enterWorkspaceForScript(workspace.id);
console.log(`Workspace: ${workspace.name}`);

const events = await db.sourceEvent.findMany({ where: { provider: "GITHUB" }, select: { id: true, actorIds: true, payload: true } });
const authorOf = (p: unknown) => ((p as { author?: string | null } | null)?.author ?? null);
const logins = [...new Set(events.map((e) => authorOf(e.payload)).filter((x): x is string => Boolean(x)))];
console.log(`GitHub authors: ${logins.length}; newly linked: ${await linkGithubLogins(logins)}`);

const identities = await db.providerIdentity.findMany({ where: { provider: "GITHUB" }, select: { externalId: true, userId: true } });
const byLogin = new Map(identities.map((i) => [i.externalId, i.userId]));
let patched = 0;
for (const e of events) {
  const userId = byLogin.get(authorOf(e.payload) ?? "");
  if (userId && !e.actorIds.includes(userId)) {
    // The author goes first: the first person on a pull request owns the story.
    await db.sourceEvent.update({ where: { id: e.id }, data: { actorIds: [userId, ...e.actorIds] } });
    patched++;
  }
}
console.log(`Pull requests attributed to their author: ${patched}`);

const model = getStoryModel();
if (!model) throw new Error("No story model configured");
const started = Date.now();
const total = { stories: 0, published: 0, needsApproval: 0, scheduled: 0, ignored: 0, rejected: 0, covered: 0, failed: 0 };
for (let round = 1; round <= 12; round++) {
  const report = (await runPipeline({ model, settleMinutes: 0, deadline: Date.now() + 9 * 60_000 })) as unknown as Record<string, unknown>;
  for (const k of Object.keys(total) as Array<keyof typeof total>) { const v = report[k]; total[k] += Array.isArray(v) ? v.length : Number(v ?? 0); }
  console.log(`round ${round}: ${JSON.stringify(report)}`);
  if (!report.skipped || String(report.skipped).startsWith("Another")) break;
}
await runDueJobs(new Date());
console.log(`done in ${Math.round((Date.now() - started) / 1000)}s: ${JSON.stringify(total)}`);

const rows = await db.suggestion.findMany({
  orderBy: { createdAt: "asc" },
  select: { headline: true, status: true, ruleFlags: true, sourceLabel: true, owner: { select: { name: true } } },
});
for (const r of rows) console.log(`${r.status.padEnd(14)} ${(r.owner?.name ?? "-").padEnd(18)} ${r.headline}${r.ruleFlags.length ? `  [${r.ruleFlags.join(", ")}]` : ""}`);
await db.$disconnect();
