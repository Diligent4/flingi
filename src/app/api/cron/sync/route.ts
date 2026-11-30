import { NextResponse } from "next/server";
import { cronAuthorized } from "@/server/webhooks";
import { runAllWorkspaces } from "@/server/run";

export const maxDuration = 300;

/** Scheduled by vercel.json: the whole Flingi heartbeat (people, sources, sync, stories, publishing). */
export async function GET(req: Request) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(await runAllWorkspaces({ budgetMs: 240_000 }));
}
