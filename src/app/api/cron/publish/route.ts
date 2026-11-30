import { NextResponse } from "next/server";
import { cronAuthorized } from "@/server/webhooks";
import { backfillAllWorkspaces, publishAllWorkspaces } from "@/server/run";

export const maxDuration = 300;

/**
 * Finishes stories whose Batch API results are back (up to 45 seconds) and publishes suggestions whose
 * review window has passed (idempotent and safe to run concurrently), then carries running Black Box
 * backfills forward. Backfill pieces only start if they can finish by 3.5 minutes in, and each read is cut
 * off after 90 seconds, plus up to 30 seconds of delivery.
 */
export async function GET(req: Request) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const started = Date.now();
  const published = await publishAllWorkspaces({ storiesBudgetMs: 45_000 });
  // Backfill work ends 3.5 minutes in however long the stories took, so it gets all of that when there were none.
  return NextResponse.json({ published, backfill: await backfillAllWorkspaces({ budgetMs: Math.max(0, 210_000 - (Date.now() - started)) }) });
}
