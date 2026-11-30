/**
 * One-off: re-attributes unpublished GitHub stories that went to the source's
 * steward because their authors weren't linked yet.
 *
 * For each such draft it re-reads the pull requests (linking GitHub usernames
 * to people on the way), and when someone is now known it discards the draft
 * and lets the pipeline write it again for the right person. Drafts whose
 * authors are still unknown are left as they are.
 *
 *   pnpm tsx scripts/reattribute-github.mts           # dry run
 *   pnpm tsx scripts/reattribute-github.mts --apply
 */
import "dotenv/config";
import { db } from "@/lib/db";
import { enterWorkspaceForScript } from "@/lib/tenant";
import { scriptWorkspace } from "@/server/workspaces";
import { fetchPullRequestEvent, githubClient } from "@/server/connectors/github";
import { ingestEvents } from "@/server/pipeline/ingest";
import { runPipeline } from "@/server/pipeline/process";
import { getStoryModel } from "@/server/ai";

// Acts for one workspace: FLINGI_WORKSPACE=<slug>, or the environment-configured one.
const workspace = await scriptWorkspace();
enterWorkspaceForScript(workspace.id);
console.log(`Workspace: ${workspace.name}`);

const apply = process.argv.includes("--apply");

const drafts = await db.suggestion.findMany({
  where: { origin: "system", status: { in: ["NEEDS_APPROVAL", "SCHEDULED"] }, post: null, isDemo: false, evidence: { some: { sourceEvent: { provider: "GITHUB" } } } },
  include: { owner: { select: { name: true } }, evidence: { include: { sourceEvent: { include: { source: true } } } } },
});
console.log(`${drafts.length} unpublished GitHub drafts owned by a steward`);

const gh = await githubClient();
const redo: string[] = [];
for (const s of drafts) {
  const people = new Set<string>();
  for (const { sourceEvent: e } of s.evidence) {
    const m = e.externalId.match(/^github:(.+)#pr\/(\d+)$/);
    if (!m) continue;
    const ev = await fetchPullRequestEvent(gh, m[1], Number(m[2]));
    if (!ev) continue;
    await ingestEvents(e.source, [ev]);
    const fresh = await db.sourceEvent.findUnique({ where: { id: e.id }, select: { actorIds: true } });
    for (const id of fresh?.actorIds ?? []) people.add(id);
  }
  const names = people.size ? (await db.user.findMany({ where: { id: { in: [...people] } }, select: { name: true } })).map((u) => u.name) : [];
  console.log(`- ${s.headline}\n    now: ${s.owner?.name ?? "nobody"}; people found: ${names.join(", ") || "none"}`);
  if (people.size) redo.push(s.id);
}

if (!apply) {
  console.log(`\nDry run. ${redo.length} drafts would be rewritten. Re-run with --apply.`);
  process.exit(0);
}

for (const id of redo) {
  const s = drafts.find((d) => d.id === id)!;
  const eventIds = s.evidence.map((e) => e.sourceEventId);
  await db.$transaction([
    db.suggestion.delete({ where: { id } }),
    db.sourceEvent.updateMany({ where: { id: { in: eventIds } }, data: { status: "PENDING", attempts: 0, lastError: null } }),
  ]);
}
console.log(`\nDiscarded ${redo.length} drafts; writing them again.`);

const model = getStoryModel();
if (!model) throw new Error("No story model configured");
const report = await runPipeline({ model, settleMinutes: 0, deadline: Date.now() + 25 * 60_000 });
console.log(JSON.stringify(report));

const rewritten = await db.suggestion.findMany({
  where: { evidence: { some: { sourceEventId: { in: drafts.filter((d) => redo.includes(d.id)).flatMap((d) => d.evidence.map((e) => e.sourceEventId)) } } } },
  select: { headline: true, summary: true, ruleFlags: true, status: true, owner: { select: { name: true } } },
});
for (const r of rewritten) console.log(`* ${r.owner?.name}: ${r.headline}\n    ${r.summary}\n    ${r.status}${r.ruleFlags.length ? ` flags: ${r.ruleFlags.join(", ")}` : ""}`);
await db.$disconnect();
