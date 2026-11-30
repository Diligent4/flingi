/**
 * Demo seed. Builds the fictional Northbeam workspace and runs its raw source
 * records through the real pipeline with recorded model outputs, wave by wave,
 * so the feed has history, digests have pending suggestions, and every post
 * was produced by the same code path as live data.
 *
 * Idempotent: removes previous demo rows (isDemo) and rebuilds them. Never
 * touches non-demo data. Everything lives in its own demo workspace.
 */
import "dotenv/config";
import { db, rootDb } from "@/lib/db";
import { runInWorkspace } from "@/lib/tenant";
import { ingestEvents } from "@/server/pipeline/ingest";
import { runPipeline } from "@/server/pipeline/process";
import { runDueJobs } from "@/server/publishing";
import { RecordedStoryModel } from "@/server/ai/recorded";
import { AnthropicStoryModel } from "@/server/ai/anthropic";
import type { StoryModel } from "@/server/ai/model";
import { demoRecordings } from "@/demo/recordings";
import { demoConversation, demoSources, demoUsers, demoWaves, emailOf, type DemoSourceKey, type DemoUserKey } from "@/demo/data";
import { DEFAULT_REACTIONS } from "@/components/reactions/reaction-set";
import { setting } from "@/lib/setting";

const REACTION_BY_NAME = {
  thumbs: DEFAULT_REACTIONS[0].emoji,
  heart: DEFAULT_REACTIONS[1].emoji,
  celebrate: DEFAULT_REACTIONS[2].emoji,
  insight: DEFAULT_REACTIONS[3].emoji,
  eyes: DEFAULT_REACTIONS[4].emoji,
  thanks: DEFAULT_REACTIONS[5].emoji,
} as const;

async function main() {
  if (process.env.DEMO_MODE !== "true" && !process.argv.includes("--force")) {
    throw new Error("Refusing to seed demo data unless DEMO_MODE=true (or pass --force).");
  }
  const demoDomain = emailOf("sam").split("@")[1];
  const workspace = await rootDb.workspace.upsert({
    where: { slug: "demo" },
    create: { name: "Northbeam (demo)", slug: "demo", isDemo: true },
    update: { isDemo: true },
  });
  await rootDb.workspaceDomain.upsert({ where: { domain: demoDomain }, create: { domain: demoDomain, workspaceId: workspace.id }, update: { workspaceId: workspace.id } });
  await runInWorkspace(workspace.id, () => seedDemo(workspace.id));
}

async function seedDemo(workspaceId: string) {
  const now = new Date();

  // 1. Remove previous demo data.
  await db.post.deleteMany({ where: { isDemo: true } });
  await db.suggestion.deleteMany({ where: { isDemo: true } });
  await db.connection.deleteMany({ where: { isDemo: true } });

  // 2. People, team and provider identities.
  const team = await db.team.upsert({ where: { workspaceId_slug: { workspaceId, slug: "northbeam" } }, create: { name: "Northbeam", slug: "northbeam" }, update: {} });
  const userIds = {} as Record<DemoUserKey, string>;
  for (const u of demoUsers) {
    const user = await db.user.upsert({
      where: { email: emailOf(u.key) },
      create: { email: emailOf(u.key), name: u.name, title: u.title, avatarHue: u.hue, role: u.role, isDemo: true, activatedAt: now, welcomedAt: now },
      update: { name: u.name, title: u.title, avatarHue: u.hue, role: u.role, isDemo: true, autoPublish: true, autoPublishDisabledOn: [], activatedAt: now, welcomedAt: now },
    });
    userIds[u.key] = user.id;
    await db.teamMembership.upsert({ where: { userId_teamId: { userId: user.id, teamId: team.id } }, create: { userId: user.id, teamId: team.id }, update: {} });
    for (const [provider, externalId] of [
      ["GITHUB", u.github],
      ["SLACK", u.slack],
    ] as const) {
      if (!externalId) continue;
      await db.providerIdentity.upsert({
        where: { workspaceId_provider_externalId: { workspaceId, provider, externalId } },
        create: { provider, externalId, userId: user.id },
        update: { userId: user.id },
      });
    }
  }

  // 3. Connections and sources (demo connections carry no credentials).
  const connectionIds = new Map<string, string>();
  const sources = {} as Record<DemoSourceKey, Awaited<ReturnType<typeof db.source.create>>>;
  for (const [key, s] of Object.entries(demoSources) as [DemoSourceKey, (typeof demoSources)[DemoSourceKey]][]) {
    let connectionId = connectionIds.get(s.connection);
    if (!connectionId) {
      const conn = await db.connection.create({
        data: {
          provider: s.provider,
          userId: s.owner ? userIds[s.owner] : null,
          label: `${s.name} (demo)`,
          isDemo: true,
          lastSyncedAt: now,
        },
      });
      connectionId = conn.id;
      connectionIds.set(s.connection, connectionId);
    }
    sources[key] = await db.source.create({
      data: {
        connectionId,
        provider: s.provider,
        externalId: s.externalId,
        name: s.name,
        url: s.url,
        policy: s.policy,
        visibility: s.visibility,
        accessDomain: s.owner ? `user:${userIds[s.owner]}` : s.visibility === "RESTRICTED" ? "crm" : "company",
        stewardId: s.steward ? userIds[s.steward] : null,
      },
    });
  }

  // 4. Run each wave through the pipeline at its own point in time.
  // --live runs the same raw records through Claude instead of the recorded outputs.
  const live = process.argv.includes("--live");
  if (live && !process.env.ANTHROPIC_API_KEY) throw new Error("--live needs ANTHROPIC_API_KEY");
  const model: StoryModel = live
    ? new AnthropicStoryModel({ apiKey: process.env.ANTHROPIC_API_KEY!, model: setting("MODEL") ?? "claude-opus-5-5" })
    : new RecordedStoryModel(demoRecordings);
  console.log(`model: ${model.name}`);
  for (const [i, wave] of demoWaves(now).entries()) {
    const bySource = new Map<DemoSourceKey, typeof wave.events>();
    for (const e of wave.events) bySource.set(e.source, [...(bySource.get(e.source) ?? []), e]);
    for (const [key, events] of bySource) await ingestEvents(sources[key], events.map((e) => e.event));

    const report = await runPipeline({ model, now: wave.processAt, isDemo: true, settleMinutes: 0 });
    console.log(`wave ${i + 1}:`, JSON.stringify(report));
    if (wave.publishCheckAt) {
      const published = await runDueJobs(wave.publishCheckAt);
      console.log(`  review windows elapsed: ${published.map((p) => p.outcome).join(", ") || "none"}`);
    }
  }

  // 5. Conversations on published posts.
  for (const convo of demoConversation) {
    const post = await db.post.findFirst({
      where: { isDemo: true, suggestion: { evidence: { some: { sourceEvent: { externalId: convo.eventExternalId } } } } },
    });
    if (!post) {
      console.warn(`  no post found for ${convo.eventExternalId}`);
      continue;
    }
    for (const c of convo.comments) {
      await db.comment.create({
        data: { postId: post.id, authorId: userIds[c.by], body: c.body, createdAt: new Date(post.publishedAt.getTime() + c.hoursAfter * 3600 * 1000) },
      });
    }
    for (const r of convo.reactions) {
      await db.reaction.create({ data: { postId: post.id, userId: userIds[r.by], emoji: REACTION_BY_NAME[r.emoji] } });
    }
  }

  const [posts, pending] = await Promise.all([
    db.post.count({ where: { isDemo: true } }),
    db.suggestion.groupBy({ by: ["status"], where: { isDemo: true }, _count: true }),
  ]);
  console.log(`demo posts: ${posts}`);
  console.log(`demo suggestions by status: ${pending.map((p) => `${p.status}=${p._count}`).join(", ")}`);
}

main()
  .then(() => db.$disconnect())
  .catch(async (err) => {
    console.error(err);
    await db.$disconnect();
    process.exit(1);
  });
