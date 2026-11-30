import "server-only";
import { db } from "@/lib/db";
import { connectors } from "@/server/connectors";
import { companyEmail } from "@/server/connectors/gmail";
import { slackDmsConfigured } from "@/server/connectors/slack-dms";
import { reconcileOwnerSuggestions } from "@/server/publishing";
import { Detail } from "@/server/rules";
import type { User } from "@/generated/prisma/client";

/** Everything the first-login walkthrough shows, from the person's real situation rather than generic copy. */
export interface WelcomeData {
  firstName: string;
  isAdmin: boolean;
  /** Whether they've finished it before (a replay from Settings) or this is their first time. */
  replay: boolean;
  /** Company sources Flingi reads, by provider ("GITHUB", "SLACK", ...), with how many of each. */
  companySources: Array<{ provider: string; count: number }>;
  /** Stories about their work waiting in their Digest, and how many of those are held only until they finish this. */
  digest: { pending: number; heldForWelcome: number };
  autoPublish: boolean;
  privateDetail: Detail;
  github: { logins: string[]; unlinkedAuthors: number };
  personal: { gmailAvailable: boolean; gmailConnected: boolean; readaiConnected: boolean; slackDmsAvailable: boolean; slackDmsConnected: boolean };
}

export async function welcomeData(user: Pick<User, "id" | "name" | "email" | "role" | "welcomedAt" | "autoPublish" | "privateDetail">): Promise<WelcomeData> {
  const [sources, pending, logins, connections, gmailAvailable] = await Promise.all([
    db.source.groupBy({ by: ["provider"], where: { enabled: true, connection: { userId: null, isDemo: false } }, _count: { _all: true } }),
    db.suggestion.findMany({ where: { ownerId: user.id, status: { in: ["SCHEDULED", "NEEDS_APPROVAL"] } }, select: { status: true, policy: true, basePolicy: true } }),
    db.providerIdentity.findMany({ where: { provider: "GITHUB", userId: user.id }, select: { externalId: true } }),
    db.connection.findMany({ where: { userId: user.id, isDemo: false }, select: { provider: true } }),
    connectors.GMAIL?.configured() ? companyEmail(user.email) : Promise.resolve(false),
  ]);
  const unlinkedAuthors = user.role === "ADMIN" ? await countUnlinkedAuthors() : 0;
  return {
    firstName: user.name.split(/\s+/)[0] || user.name,
    isAdmin: user.role === "ADMIN",
    replay: Boolean(user.welcomedAt),
    companySources: sources.map((s) => ({ provider: s.provider, count: s._count._all })).sort((a, b) => b.count - a.count),
    digest: {
      pending: pending.length,
      // Held by a setting, not by content: these go back on the automatic track when they finish.
      heldForWelcome: user.welcomedAt ? 0 : pending.filter((s) => s.status === "NEEDS_APPROVAL" && s.policy === "MANUAL" && s.basePolicy !== "MANUAL").length,
    },
    autoPublish: user.autoPublish,
    privateDetail: Detail.catch("balanced").parse(user.privateDetail),
    github: { logins: logins.map((l) => l.externalId), unlinkedAuthors },
    personal: {
      gmailAvailable,
      gmailConnected: connections.some((c) => c.provider === "GMAIL"),
      readaiConnected: connections.some((c) => c.provider === "READAI"),
      slackDmsAvailable: slackDmsConfigured(),
      slackDmsConnected: connections.some((c) => c.provider === "SLACK"),
    },
  };
}

async function countUnlinkedAuthors() {
  const { githubDirectory } = await import("@/server/github-people");
  return (await githubDirectory()).unlinked.length;
}

/**
 * Finishes the walkthrough with the choices made in it. The first time, this
 * is what lets stories about the person share automatically (if they chose
 * that): held stories go back on the automatic track with a fresh review
 * window, starting now, when they've seen how it works.
 */
export async function completeWelcome(userId: string, choices: { autoPublish: boolean; privateDetail: Detail }) {
  const user = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { welcomedAt: true } });
  await db.user.update({
    where: { id: userId },
    data: { autoPublish: choices.autoPublish, privateDetail: choices.privateDetail, welcomedAt: user.welcomedAt ?? new Date() },
  });
  await db.auditEvent.create({ data: { actorId: userId, action: user.welcomedAt ? "welcome.replayed" : "welcome.completed", data: choices } });
  await reconcileOwnerSuggestions(userId);
  const pending = await db.suggestion.groupBy({ by: ["status"], where: { ownerId: userId, status: { in: ["SCHEDULED", "NEEDS_APPROVAL"] } }, _count: { _all: true } });
  const count = (s: string) => pending.find((p) => p.status === s)?._count._all ?? 0;
  return { scheduled: count("SCHEDULED"), waiting: count("NEEDS_APPROVAL") };
}
