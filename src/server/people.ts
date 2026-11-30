import { db, type Tx } from "@/lib/db";
import { assignHandles, findMentions, plainMentions } from "@/lib/mentions";
import type { MentionablePersonDTO } from "@/lib/dto";

/** Everyone in the current workspace with their @handle, for mentions. */
export async function mentionablePeople(client: Tx | typeof db = db): Promise<MentionablePersonDTO[]> {
  const users = await client.user.findMany({
    select: { id: true, email: true, createdAt: true, name: true, title: true, avatarUrl: true, avatarHue: true },
    orderBy: { name: "asc" },
  });
  const handles = assignHandles(users);
  return users.map((u) => ({ id: u.id, name: u.name, title: u.title, avatarUrl: u.avatarUrl, avatarHue: u.avatarHue, handle: handles.get(u.id)! }));
}

/** Handle to person, for resolving and rendering mentions. */
export async function handleIndex(client: Tx | typeof db = db): Promise<Map<string, MentionablePersonDTO>> {
  return new Map((await mentionablePeople(client)).map((p) => [p.handle, p]));
}

/**
 * For the story writer: names with handles ("Dana Levi (@dana.levi)") to show it in the records, and who the
 * story may @mention: only the people its records name.
 */
export async function storyPeople(actorIds: string[]) {
  const people = await mentionablePeople();
  const byId = new Map(people.map((p) => [p.id, p]));
  return {
    writerNames: new Map(people.map((p) => [p.id, `${p.name} (@${p.handle})`])),
    mentions: {
      allowed: new Set(actorIds.map((id) => byId.get(id)?.handle).filter((h): h is string => Boolean(h))),
      known: new Map(people.map((p) => [p.handle, p])),
    },
  };
}

/** The people these texts @mention, by id. Handles resolve within the current workspace only. Pass the transaction when inside one. */
export async function mentionedIds(texts: string[], client: Tx | typeof db = db): Promise<string[]> {
  const found = texts.flatMap((t) => findMentions(t));
  if (found.length === 0) return [];
  const index = await handleIndex(client);
  return [...new Set(found.map((m) => index.get(m.handle)?.id).filter((id): id is string => Boolean(id)))];
}

/**
 * Texts plus the same texts with @handles written as names, for checks that look for names (a rule like "never
 * mention Dana Levi" has to catch "@dana.levi" too).
 */
export function withNames(texts: string[], known: Map<string, { name: string }>): string[] {
  return texts.some((t) => t.includes("@")) ? [...texts, ...texts.map((t) => plainMentions(t, known))] : texts;
}
