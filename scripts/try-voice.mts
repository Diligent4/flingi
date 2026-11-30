/**
 * Rewrites a few stories from the current database with the house voice and
 * prints them, without saving anything. For tuning the voice.
 *   DATABASE_URL=... tsx scripts/try-voice.mts [count]
 */
import "dotenv/config";
import { db } from "@/lib/db";
import { enterWorkspaceForScript } from "@/lib/tenant";
import { scriptWorkspace } from "@/server/workspaces";
import { getStoryModel } from "@/server/ai";
import { generateStory } from "@/server/pipeline/generate";
import { getVoice } from "@/server/voice";
import { providerName } from "@/server/evidence";

// Acts for one workspace: FLINGI_WORKSPACE=<slug>, or the environment-configured one.
const workspace = await scriptWorkspace();
enterWorkspaceForScript(workspace.id);
console.log(`Workspace: ${workspace.name}`);

const count = Number(process.argv[2] ?? 3);
const model = getStoryModel();
if (!model || model.name === "recorded") throw new Error("Needs ANTHROPIC_API_KEY");
const voice = await getVoice();
const users = new Map((await db.user.findMany({ select: { id: true, name: true } })).map((u) => [u.id, u.name]));
const suggestions = await db.suggestion.findMany({
  where: { status: { in: ["NEEDS_APPROVAL", "SCHEDULED", "PUBLISHED"] } },
  include: { evidence: { include: { sourceEvent: true } } },
  orderBy: { relevance: "desc" },
  take: count,
});
for (const s of suggestions) {
  const events = s.evidence.map(({ sourceEvent: e }) => ({
    id: e.id,
    externalId: e.externalId,
    provider: providerName(e.provider),
    kind: e.kind,
    occurredAt: e.occurredAt.toISOString(),
    title: e.title,
    body: e.body,
    people: e.actorIds.map((id) => users.get(id) ?? "a colleague"),
    entityRefs: e.entityRefs,
    url: e.url,
  }));
  const v = await generateStory(model, events, [], [], undefined, voice);
  console.log(`\nBEFORE: ${s.headline}\n        ${s.summary}`);
  console.log(`AFTER:  ${v.headline}\n        ${v.summary}\n        why: ${v.whyItMatters}\n        grounding ${v.grounding.toFixed(2)}${v.validationNotes.length ? " | " + v.validationNotes.join("; ") : ""}`);
}
await db.$disconnect();
