import { db } from "@/lib/db";
import { activeArchiveWhere } from "./blackbox";

export type RosterSource = { provider: string; state: "sending" | "held" };
export type RosterEntry = { id: string; name: string; avatarUrl: string | null; avatarHue: number; includeTeam: boolean; sources: RosterSource[] };

/**
 * Everyone whose Black Box is on and who may keep one (an administrator, or granted by one) (so their vault
 * actually receives records), with the channels they have connected and
 * whether each one is sent to their vault ("sending") or switched off for it
 * ("held"). This mirrors recipients() in ./blackbox: only the shape of each person's archive,
 * never its address, token, counts or errors, and never anything from a vault.
 */
export async function blackBoxRoster(): Promise<RosterEntry[]> {
  const archives = await db.blackBoxArchive.findMany({
    where: await activeArchiveWhere(),
    select: {
      includeTeam: true,
      excludedProviders: true,
      user: {
        select: {
          id: true,
          name: true,
          avatarUrl: true,
          avatarHue: true,
          connections: { where: { status: { not: "REVOKED" } }, select: { provider: true } },
        },
      },
    },
    orderBy: { createdAt: "asc" },
  });
  return archives.map(({ user, includeTeam, excludedProviders }) => {
    const providers = [...new Set(user.connections.map((c) => c.provider))].filter((p) => p !== "MANUAL").sort();
    return {
      id: user.id,
      name: user.name,
      avatarUrl: user.avatarUrl,
      avatarHue: user.avatarHue,
      includeTeam,
      sources: providers.map((provider) => ({ provider, state: excludedProviders.includes(provider) ? "held" : "sending" })),
    };
  });
}
