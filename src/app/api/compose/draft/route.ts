import { z } from "zod";
import { NextResponse } from "next/server";
import { currentUser } from "@/server/session";
import { runInWorkspace } from "@/lib/tenant";
import { draftManualPost, type ManualDraft, type ManualReference } from "@/server/manual";

export const maxDuration = 300;

/** One line of the newline-delimited JSON this route streams back. */
export type DraftEvent = { type: "found"; references: ManualReference[]; scope: string | null } | { type: "draft"; draft: ManualDraft } | { type: "error"; error: string };

const Body = z.object({ intent: z.string().trim().min(3).max(300) });

/**
 * Drafts a post for the composer. A route handler rather than a server action: the client runs
 * server actions one at a time, so a draft that takes a minute would hold up every reaction,
 * share and swipe in the tab until it finished. Streams the records found first, then the draft.
 */
export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Please describe the post in a few words" }, { status: 400 });

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: DraftEvent) => {
        // The person may have stopped or left; the draft still finishes (and is billed) server-side.
        try {
          controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
        } catch {}
      };
      try {
        // Pinned to the person's workspace, so the stream doesn't depend on reading the session again.
        const draft = await runInWorkspace(user.workspaceId, () => draftManualPost(user.id, parsed.data.intent, (references, scope) => send({ type: "found", references, scope })));
        send({ type: "draft", draft });
      } catch (err) {
        console.error(err);
        send({ type: "error", error: "Something went wrong while drafting. Please try again." });
      } finally {
        try {
          controller.close();
        } catch {}
      }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" } });
}
