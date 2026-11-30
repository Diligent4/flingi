import { NextResponse } from "next/server";
import { runInWorkspace } from "@/lib/tenant";
import { ensureEnvWorkspace } from "@/server/workspaces";
import { db } from "@/lib/db";
import { hubspotConnector, verifyHubspotSignature } from "@/server/connectors/hubspot";
import { ingestEvents } from "@/server/pipeline/ingest";
import type { Prisma } from "@/generated/prisma/client";

/**
 * HubSpot webhook (v3 signatures). Notifications only say that a deal changed,
 * so this triggers an incremental sync of the HubSpot sources rather than
 * trusting payload contents.
 */
/** Verified with the environment's signing secret, so it belongs to the environment-configured workspace. */
export async function POST(req: Request) {
  return runInWorkspace(await ensureEnvWorkspace(), () => handle(req));
}

async function handle(req: Request) {
  const raw = await req.text();
  const url = new URL(req.url);
  const uri = `${process.env.APP_URL ?? url.origin}${url.pathname}${url.search}`;
  if (!verifyHubspotSignature("POST", uri, raw, req.headers.get("x-hubspot-request-timestamp"), req.headers.get("x-hubspot-signature-v3"))) {
    return NextResponse.json({ error: "invalid signature" }, { status: 401 });
  }
  const sources = await db.source.findMany({
    where: { provider: "HUBSPOT", enabled: true, policy: { not: "EXCLUDED" }, connection: { status: "ACTIVE", isDemo: false } },
    include: { connection: true },
  });
  for (const source of sources) {
    const { events, cursor } = await hubspotConnector.sync(source);
    await ingestEvents(source, events);
    await db.source.update({ where: { id: source.id }, data: { syncCursor: cursor as Prisma.InputJsonValue } });
  }
  return NextResponse.json({ ok: true });
}
