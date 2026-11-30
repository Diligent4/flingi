import { NextResponse } from "next/server";
import { currentUser } from "@/server/session";
import { latestPublishedAt } from "@/server/feed";

/** When the newest post was published, so an open feed can offer to show new posts. */
export async function GET() {
  if (!(await currentUser())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ latest: await latestPublishedAt() }, { headers: { "Cache-Control": "no-store" } });
}
