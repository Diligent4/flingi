import { z } from "zod";
import type { NormalizedEvent } from "@/server/pipeline/types";
import type { Connector, SyncResult } from "./types";
import { truncate } from "./http";

/**
 * Read.ai connector (webhook based).
 *
 * Each employee gets a personal webhook URL (Settings > Connections) to add
 * in Read.ai's webhook settings. Read.ai posts a meeting report when a meeting
 * ends. The URL contains a per-connection secret; the meeting is attributed to
 * that employee and is private to them until they approve a post.
 *
 * The payload schema below follows Read.ai's documented webhook report fields
 * and parses leniently. It has NOT been verified against live Read.ai traffic.
 * Transcripts are ignored unless READAI_INCLUDE_TRANSCRIPT=true.
 */

const Person = z.object({ name: z.string().nullish(), email: z.string().nullish() }).passthrough();
const TextItem = z.union([z.string(), z.object({ text: z.string() }).passthrough()]);

export const ReadAiPayload = z
  .object({
    session_id: z.string(),
    trigger: z.string().nullish(),
    title: z.string().nullish(),
    start_time: z.string().nullish(),
    end_time: z.string().nullish(),
    participants: z.array(Person).nullish(),
    owner: Person.nullish(),
    summary: z.string().nullish(),
    action_items: z.array(TextItem).nullish(),
    key_questions: z.array(TextItem).nullish(),
    topics: z.array(TextItem).nullish(),
    chapter_summaries: z.array(z.object({ title: z.string().nullish(), description: z.string().nullish() }).passthrough()).nullish(),
    report_url: z.string().nullish(),
    transcript: z.unknown().optional(),
  })
  .passthrough();

const text = (t: z.infer<typeof TextItem>) => (typeof t === "string" ? t : t.text);

export function readAiEvent(payload: z.infer<typeof ReadAiPayload>): NormalizedEvent {
  const participants = (payload.participants ?? []).filter((p) => p.name || p.email);
  const sections = [
    payload.summary ? `Summary\n${payload.summary}` : "",
    payload.topics?.length ? `Topics\n${payload.topics.map((t) => `- ${text(t)}`).join("\n")}` : "",
    payload.chapter_summaries?.length
      ? `Discussion\n${payload.chapter_summaries.map((c) => `- ${c.title ?? ""}: ${c.description ?? ""}`).join("\n")}`
      : "",
    payload.key_questions?.length ? `Key questions\n${payload.key_questions.map((t) => `- ${text(t)}`).join("\n")}` : "",
    payload.action_items?.length ? `Action items\n${payload.action_items.map((t) => `- ${text(t)}`).join("\n")}` : "",
    participants.length ? `Participants: ${participants.map((p) => p.name ?? p.email).join(", ")}` : "",
  ];
  if (process.env.READAI_INCLUDE_TRANSCRIPT === "true" && payload.transcript) {
    sections.push(`Transcript excerpt\n${truncate(JSON.stringify(payload.transcript), 6000)}`);
  }
  return {
    provider: "READAI",
    externalId: `readai:${payload.session_id}`,
    kind: "readai.meeting",
    occurredAt: new Date(payload.end_time ?? payload.start_time ?? Date.now()),
    title: payload.title ?? "Meeting",
    url: payload.report_url ?? null,
    body: truncate(sections.filter(Boolean).join("\n\n"), 14000),
    actors: participants.filter((p) => p.email).map((p) => ({ provider: "EMAIL" as const, externalId: p.email!.toLowerCase() })),
    entityRefs: [],
    payload: { sessionId: payload.session_id, trigger: payload.trigger ?? null },
    raw: payload,
  };
}

export const readAiConnector: Connector = {
  provider: "READAI",
  requirements: ["No server credentials. Each employee adds their personal webhook URL in Read.ai."],
  configured: () => true,
  // Read.ai pushes reports to the webhook; there is nothing to poll.
  pushOnly: true,
  async sync(): Promise<SyncResult> {
    return { events: [], cursor: {} };
  },
};
