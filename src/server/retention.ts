import { db } from "@/lib/db";
import { requireWorkspaceId } from "@/lib/tenant";

/**
 * Deletes private source content older than RETENTION_DAYS (default 90),
 * except records still backing a pending suggestion. Published posts keep
 * their own approved text, so they are unaffected.
 */
export async function purgeExpiredSourceContent(now = new Date()) {
  const days = Number(process.env.RETENTION_DAYS ?? 90);
  if (!Number.isFinite(days) || days <= 0) return 0;
  const cutoff = new Date(now.getTime() - days * 24 * 3600 * 1000);
  const res = await db.sourceEvent.deleteMany({
    where: {
      occurredAt: { lt: cutoff },
      evidence: { none: { suggestion: { status: { in: ["SCHEDULED", "NEEDS_APPROVAL"] } } } },
    },
  });
  await db.webhookDelivery.deleteMany({ where: { receivedAt: { lt: cutoff } } });
  // Remembered mail themes are rewritten every day while their mail is waiting; one that hasn't
  // been touched for two days has nothing waiting behind it.
  await db.setting.deleteMany({ where: { key: { startsWith: "pipeline.mailThemes." }, updatedAt: { lt: new Date(now.getTime() - 2 * 24 * 3600 * 1000) } } });
  // Black Box outbox: receipts, refused copies and copies a vault never accepted don't outlive the same window.
  await db.vaultDelivery.deleteMany({ where: { createdAt: { lt: cutoff }, user: { workspaceId: await requireWorkspaceId("Black Box retention") } } });
  return res.count;
}
