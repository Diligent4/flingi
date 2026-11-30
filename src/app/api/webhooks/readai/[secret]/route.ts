import { NextResponse } from "next/server";
import { db, rootDb } from "@/lib/db";
import { runInWorkspace } from "@/lib/tenant";
import { ReadAiPayload, readAiEvent } from "@/server/connectors/readai";
import { ingestEvents } from "@/server/pipeline/ingest";

/** Per-employee Read.ai webhook. The secret in the URL identifies the employee's connection. */
export async function POST(req: Request, { params }: { params: Promise<{ secret: string }> }) {
  const { secret } = await params;
  // The secret identifies the person's connection, and with it their workspace.
  const found = await rootDb.connection.findUnique({ where: { webhookSecret: secret }, select: { workspaceId: true } });
  if (!found) return NextResponse.json({ error: "unknown webhook" }, { status: 404 });
  return runInWorkspace(found.workspaceId, () => handle(req, secret));
}

async function handle(req: Request, secret: string) {
  const connection = await db.connection.findUnique({ where: { webhookSecret: secret }, include: { sources: true } });
  if (!connection || connection.provider !== "READAI" || connection.status !== "ACTIVE") {
    return NextResponse.json({ error: "unknown webhook" }, { status: 404 });
  }
  const source = connection.sources.find((s) => s.enabled && s.policy !== "EXCLUDED");
  if (!source) return NextResponse.json({ ok: true, ignored: "source disabled" });

  const raw = await req.json().catch(() => null);
  // Read.ai's "Send Test Call" posts a sample without a meeting. Answer it so the
  // test passes, but don't record it as an update.
  if (!raw || typeof raw !== "object" || !("session_id" in raw)) return NextResponse.json({ ok: true, test: true });
  const parsed = ReadAiPayload.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "unrecognised payload" }, { status: 400 });

  const result = await ingestEvents(source, [readAiEvent(parsed.data)]);
  await db.connection.update({ where: { id: connection.id }, data: { lastSyncedAt: new Date(), lastError: null } });
  return NextResponse.json({ ok: true, result });
}
