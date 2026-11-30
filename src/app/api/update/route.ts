import { NextResponse, after } from "next/server";
import { currentUser } from "@/server/session";
import { getRunStatus } from "@/server/run-status";
import { runScheduled } from "@/server/run";
import { requireWorkspaceId, runInWorkspace } from "@/lib/tenant";

export const maxDuration = 300;

/** Progress of the current or most recent update. Any signed-in person can see it. */
export async function GET() {
  if (!(await currentUser())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(await getRunStatus(), { headers: { "Cache-Control": "no-store" } });
}

/** Starts an update now. Administrators only, because each run spends model credits. */
export async function POST() {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (user.role !== "ADMIN") return NextResponse.json({ error: "Only administrators can start an update" }, { status: 403 });

  const status = await getRunStatus();
  if (status.state === "running") return NextResponse.json(status, { status: 409 });

  // Respond straight away; the run continues in the background and reports progress.
  const workspaceId = await requireWorkspaceId("manual update");
  after(async () => {
    try {
      await runInWorkspace(workspaceId, () => runScheduled({ budgetMs: 240_000, startedById: user.id }));
    } catch (err) {
      console.error("manual update failed", err);
    }
  });
  return NextResponse.json({ ...status, state: "running", phase: "Starting", progress: 0 }, { status: 202 });
}
