import { db } from "@/lib/db";
import type { Provider } from "@/generated/prisma/client";

/** True if this delivery was already processed. Processing is idempotent regardless; this just skips work. */
export async function alreadyDelivered(provider: Provider, deliveryId: string | null) {
  if (!deliveryId) return false;
  const found = await db.webhookDelivery.findUnique({ where: { provider_deliveryId: { provider, deliveryId } } });
  return Boolean(found);
}

/** Recorded only after successful processing, so a failed delivery can be retried by the provider. */
export async function recordDelivery(provider: Provider, deliveryId: string | null) {
  if (!deliveryId) return;
  try {
    await db.webhookDelivery.create({ data: { provider, deliveryId } });
  } catch (err) {
    if ((err as { code?: string }).code !== "P2002") throw err;
  }
}

export async function findSource(provider: Provider, externalId: string) {
  return db.source.findFirst({
    where: { provider, externalId, enabled: true, policy: { not: "EXCLUDED" }, connection: { status: "ACTIVE" } },
  });
}

export function cronAuthorized(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  return req.headers.get("authorization") === `Bearer ${secret}`;
}
