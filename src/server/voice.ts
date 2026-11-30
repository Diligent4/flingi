import { z } from "zod";
import { requireWorkspaceId } from "@/lib/tenant";
import { db } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";

/**
 * The house voice: how playful posts are, and the company's inside jokes.
 * Edited by administrators in Settings and stored in the database, so real
 * names and in-jokes never live in the code.
 */
export const Tone = z.enum(["straight", "light", "playful"]);
export type Tone = z.infer<typeof Tone>;

export const Voice = z.object({
  tone: Tone,
  /** One inside joke or piece of company lore per entry. */
  lore: z.array(z.string().trim().min(1).max(300)).max(40),
});
export type Voice = z.infer<typeof Voice>;

export const DEFAULT_VOICE: Voice = { tone: "light", lore: [] };
const KEY = "voice";

export async function getVoice(): Promise<Voice> {
  const row = await db.setting.findFirst({ where: { key: KEY } });
  const parsed = Voice.safeParse(row?.value);
  return parsed.success ? parsed.data : DEFAULT_VOICE;
}

export async function setVoice(voice: Voice, updatedById: string | null) {
  const value = Voice.parse(voice) as unknown as Prisma.InputJsonValue;
  await db.setting.upsert({ where: { workspaceId_key: { workspaceId: await requireWorkspaceId("settings"), key: KEY } }, create: { key: KEY, value, updatedById }, update: { value, updatedById } });
}
