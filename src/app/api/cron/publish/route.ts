import { NextResponse } from "next/server";
import { cronAuthorized } from "@/server/webhooks";
import { backfillAllWorkspaces, publishAllWorkspaces } from "@/server/run";

export const maxDuration = 300;

/**
 * Publishes suggestions whose review window has passed (idempotent and safe to run concurrently), then
 * carries running Black Box backfills forward. Pieces start in the first two minutes and each read is cut
 * off after 90 seconds, so backfill work ends by 3.5 minutes, plus up to 30 seconds of delivery.
 */
export async function GET(req: Request) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const published = await publishAllWorkspaces();
  return NextResponse.json({ published, backfill: await backfillAllWorkspaces({ budgetMs: 210_000 }) });
}
