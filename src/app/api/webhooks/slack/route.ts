import { NextResponse } from "next/server";
import { runInWorkspace } from "@/lib/tenant";
import { ensureEnvWorkspace } from "@/server/workspaces";
import { verifySlackSignature, fetchThread, threadEvent } from "@/server/connectors/slack";
import { alreadyDelivered, findSource, recordDelivery } from "@/server/webhooks";
import { ingestEvents } from "@/server/pipeline/ingest";

/** Slack Events API. Only message events in approved public channels are used. */
/** Verified with the environment's signing secret, so it belongs to the environment-configured workspace. */
export async function POST(req: Request) {
  return runInWorkspace(await ensureEnvWorkspace(), () => handle(req));
}

async function handle(req: Request) {
  const raw = await req.text();
  if (!verifySlackSignature(raw, req.headers.get("x-slack-request-timestamp"), req.headers.get("x-slack-signature"))) {
    return NextResponse.json({ error: "invalid signature" }, { status: 401 });
  }
  const body = JSON.parse(raw);
  if (body.type === "url_verification") return NextResponse.json({ challenge: body.challenge });
  if (body.type !== "event_callback") return NextResponse.json({ ok: true });

  const eventId: string | null = body.event_id ?? null;
  if (await alreadyDelivered("SLACK", eventId)) return NextResponse.json({ ok: true, duplicate: true });

  const e = body.event ?? {};
  if (e.type === "message" && e.channel_type === "channel" && !e.bot_id) {
    const source = await findSource("SLACK", e.channel);
    if (source) {
      const threadTs = e.thread_ts ?? e.ts;
      const messages = await fetchThread(e.channel, threadTs);
      const ev = await threadEvent(e.channel, source.name, messages);
      if (ev) await ingestEvents(source, [ev]);
    }
  }
  await recordDelivery("SLACK", eventId);
  return NextResponse.json({ ok: true });
}
