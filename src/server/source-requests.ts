import "server-only";
import { db } from "@/lib/db";

/** Channels this person has asked for and not withdrawn: the latest event per channel wins. */
export async function requestedSourceKeys(userId: string): Promise<Set<string>> {
  const events = await db.auditEvent.findMany({
    where: { actorId: userId, action: { in: ["source.requested", "source.request_withdrawn"] } },
    orderBy: { createdAt: "asc" },
    select: { action: true, data: true },
  });
  const keys = new Set<string>();
  for (const e of events) {
    const k = (e.data as { key?: string } | null)?.key;
    if (!k) continue;
    if (e.action === "source.requested") keys.add(k);
    else keys.delete(k);
  }
  return keys;
}
