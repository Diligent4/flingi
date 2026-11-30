import { createHmac } from "node:crypto";
import { decryptSecret, safeEqual } from "@/lib/crypto";
import type { NormalizedEvent } from "@/server/pipeline/types";
import type { SourceWithConnection, SyncResult, WindowResult } from "./types";
import { fetchJson, truncate } from "./http";
import { fetchThread, isNoiseMessage, slackApi, userInfo, type SlackMessage } from "./slack";

/**
 * A person's own Slack direct messages, one-to-one and group.
 *
 * Each person connects their own Slack account ("Sign in with Slack" user
 * token), so Flingi reads only conversations they're in, with their consent.
 * The source is private to them, and stories from it always wait for their
 * OK (the source policy is MANUAL and nobody can change it), whatever their
 * automatic-sharing setting: these are things colleagues wrote to them
 * privately.
 *
 * Left out: conversations with bots, and notes to yourself.
 *
 * Group DMs: everyone in one can connect, so each message carries an id that
 * is the same in every member's copy (conversation + timestamp). The shared
 * coverage check (pipeline/shared-mail.ts) then keeps one story per
 * conversation instead of one per member.
 *
 * Setup, once, on the Slack app: add the redirect URL
 * ${APP_URL}/api/connect/slack/callback, the user token scopes below, and set
 * SLACK_CLIENT_ID and SLACK_CLIENT_SECRET.
 */

export const SLACK_USER_SCOPES = ["im:history", "im:read", "mpim:history", "mpim:read", "users:read", "users:read.email"];

/** How far back each sync re-reads, so late replies are picked up. */
const WINDOW_HOURS = Number(process.env.SLACK_DM_WINDOW_HOURS ?? 72);
/** At most this many conversations per sync, most recently active first. */
const MAX_CONVERSATIONS = 60;

export const slackDmsConfigured = () => Boolean(process.env.SLACK_CLIENT_ID && process.env.SLACK_CLIENT_SECRET);

const redirectUri = () => `${process.env.APP_URL ?? "http://localhost:3000"}/api/connect/slack/callback`;

/** OAuth state binds the callback to the person who started it. */
export function signSlackState(userId: string, now = Date.now()) {
  const payload = `${userId}.${now}`;
  const sig = createHmac("sha256", process.env.AUTH_SECRET ?? "").update(`slack:${payload}`).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifySlackState(state: string, maxAgeMs = 10 * 60 * 1000, now = Date.now()): string | null {
  const [userId, ts, sig] = state.split(".");
  if (!userId || !ts || !sig) return null;
  const expected = createHmac("sha256", process.env.AUTH_SECRET ?? "").update(`slack:${userId}.${ts}`).digest("base64url");
  if (!safeEqual(expected, sig) || now - Number(ts) > maxAgeMs) return null;
  return userId;
}

export function slackAuthUrl(userId: string) {
  const params = new URLSearchParams({
    client_id: process.env.SLACK_CLIENT_ID ?? "",
    user_scope: SLACK_USER_SCOPES.join(","),
    redirect_uri: redirectUri(),
    state: signSlackState(userId),
  });
  return `https://slack.com/oauth/v2/authorize?${params}`;
}

export async function exchangeSlackCode(code: string) {
  const res = await fetchJson<{
    ok: boolean;
    error?: string;
    team?: { id: string };
    authed_user?: { id: string; access_token?: string; scope?: string };
  }>(
    "https://slack.com/api/oauth.v2.access",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: process.env.SLACK_CLIENT_ID ?? "",
        client_secret: process.env.SLACK_CLIENT_SECRET ?? "",
        code,
        redirect_uri: redirectUri(),
      }),
    },
    { label: "Slack oauth.v2.access" },
  );
  const user = res.authed_user;
  if (!res.ok || !user?.access_token) throw new Error(`Slack sign-in failed: ${res.error ?? "no user token"}`);
  return { slackUserId: user.id, token: user.access_token, scopes: (user.scope ?? "").split(",").filter(Boolean) };
}

/** The email on the Slack account that granted the token: it must be the person's own. */
export async function slackAccountEmail(slackUserId: string, token: string) {
  const res = await slackApi<{ user: { profile?: { email?: string } } }>("users.info", { user: slackUserId }, token);
  return res.user.profile?.email?.toLowerCase() ?? null;
}

export async function revokeSlackToken(tokenEnc: string | null) {
  if (!tokenEnc) return;
  try {
    await slackApi("auth.revoke", {}, decryptSecret(tokenEnc));
  } catch {
    // already revoked, or Slack is unreachable: the connection is deleted either way
  }
}

interface Conversation {
  id: string;
  is_im?: boolean;
  is_mpim?: boolean;
  user?: string; // the other person, for a one-to-one DM
  is_user_deleted?: boolean;
  updated?: number;
}

/** The members of a conversation other than the person themselves. */
async function othersIn(c: Conversation, self: string, token: string): Promise<string[]> {
  if (c.is_im) return c.user && c.user !== self ? [c.user] : [];
  const res = await slackApi<{ members: string[] }>("conversations.members", { channel: c.id, limit: "200" }, token);
  return res.members.filter((m) => m !== self);
}

/** Day key (UTC) for a Slack timestamp. */
const dayOf = (ts: string) => new Date(Number(ts) * 1000).toISOString().slice(0, 10);

export async function syncDirectMessages(source: SourceWithConnection): Promise<SyncResult> {
  const { events, conversations, skipped } = await dmsBetween(source, { oldest: String(Math.floor(Date.now() / 1000 - WINDOW_HOURS * 3600)) });
  return { events, cursor: { lastRun: new Date().toISOString(), conversations, ...skipped } };
}

/**
 * One window of direct messages (Black Box backfill), with the same rules as a sync. Records are one per
 * conversation per UTC day, so a window that runs midnight to midnight (UTC) gives whole-day records.
 * Like a sync, only the most recently active conversations are read.
 */
export async function readDirectMessages(source: SourceWithConnection, since: Date, until: Date): Promise<WindowResult> {
  // Not marked truncated for the conversation cap: most people have more than it, and recent windows are covered.
  const { events } = await dmsBetween(source, { oldest: String(since.getTime() / 1000), latest: String(until.getTime() / 1000) });
  return { events };
}

async function dmsBetween(source: SourceWithConnection, range: { oldest: string; latest?: string }) {
  const token = source.connection.accessTokenEnc ? decryptSecret(source.connection.accessTokenEnc) : null;
  if (!token) throw new Error("Slack isn't connected. Connect it again in Settings.");
  const self = source.externalId.replace(/^slack-dms:/, "");

  const conversations: Conversation[] = [];
  let cursor = "";
  do {
    const page = await slackApi<{ channels: Conversation[]; response_metadata?: { next_cursor?: string } }>(
      "conversations.list",
      { types: "im,mpim", exclude_archived: "true", limit: "200", ...(cursor ? { cursor } : {}) },
      token,
    );
    conversations.push(...page.channels);
    cursor = page.response_metadata?.next_cursor ?? "";
  } while (cursor && conversations.length < 1000);

  const live = conversations.filter((c) => !c.is_user_deleted);
  const recent = live.sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0)).slice(0, MAX_CONVERSATIONS);

  const events: NormalizedEvent[] = [];
  const skipped = { bots: 0, empty: 0, unreadable: 0 };
  let lastUnreadable = "";
  for (const c of recent) {
    try {
      events.push(...(await conversationEvents(c, self, range, token, skipped)));
    } catch (err) {
      // conversations.list can return conversations the token can't open, such as a
      // Slack Connect DM or one in another workspace of an Enterprise Grid. Skip
      // those rather than losing every other conversation.
      if (!isUnreadableConversation(err)) throw err;
      skipped.unreadable++;
      lastUnreadable = (err as Error).message;
    }
  }
  if (recent.length > 0 && skipped.unreadable === recent.length) {
    throw new Error(`Slack couldn't open any of your ${recent.length} direct-message conversations (${lastUnreadable}). Connect Slack again in Settings.`);
  }
  return { events, conversations: recent.length, skipped };
}

/** Slack errors that mean this one conversation can't be read with this token. */
const UNREADABLE = /: (channel_not_found|not_in_channel|is_archived|method_not_supported_for_channel_type)$/;
const isUnreadableConversation = (err: unknown) => err instanceof Error && UNREADABLE.test(err.message);

/** The records for one conversation in the window: one per day, none for bots or notes to yourself. */
async function conversationEvents(
  c: Conversation,
  self: string,
  range: { oldest: string; latest?: string },
  token: string,
  skipped: { bots: number; empty: number },
): Promise<NormalizedEvent[]> {
  const events: NormalizedEvent[] = [];
  const history = await slackApi<{ messages: SlackMessage[] }>("conversations.history", { channel: c.id, ...range, limit: "200" }, token);
  const top = history.messages.filter((m) => !isNoiseMessage(m) && m.text?.trim());
  if (top.length === 0) {
    skipped.empty++;
    return events;
  }

  // Not notes to yourself, and not conversations with only bots.
  const others = await othersIn(c, self, token);
  if (others.length === 0) {
    skipped.empty++;
    return events;
  }
  const people = await Promise.all(others.map((id) => userInfo(id, token)));
  if (people.every((p) => p.bot)) {
    skipped.bots++;
    return events;
  }

  // Replies in threads belong with the day they started.
  const messages: SlackMessage[] = [];
  for (const m of top) {
    messages.push(m);
    if (m.reply_count) messages.push(...(await fetchThread(c.id, m.ts, token)).filter((r) => r.ts !== m.ts));
  }
  const byDay = new Map<string, SlackMessage[]>();
  for (const m of messages) {
    const day = dayOf(m.thread_ts && m.thread_ts !== m.ts ? m.thread_ts : m.ts);
    byDay.set(day, [...(byDay.get(day) ?? []), m]);
  }

  const names = people.map((p) => p.name.split(" ")[0]);
  const title = c.is_mpim ? `Group DM with ${names.join(", ")}` : `DM with ${people[0]?.name ?? "a colleague"}`;
  for (const [day, dayMessages] of byDay) {
    const ev = await dmEvent(c, title, day, dayMessages.sort((a, b) => Number(a.ts) - Number(b.ts)), token);
    if (ev) events.push(ev);
  }
  return events;
}

/** One day of one conversation as one record. Every message carries an id shared by all members' copies. */
async function dmEvent(c: Conversation, title: string, day: string, messages: SlackMessage[], token: string): Promise<NormalizedEvent | null> {
  const real = messages.filter((m) => !isNoiseMessage(m) && m.text?.trim());
  if (real.length === 0) return null;
  const lines: string[] = [];
  const actors: NormalizedEvent["actors"] = [];
  for (const m of real) {
    const who = m.user ? await userInfo(m.user, token) : { name: "Someone" };
    if (m.user) {
      actors.push({ provider: "SLACK", externalId: m.user });
      if (who.email) actors.push({ provider: "EMAIL", externalId: who.email });
    }
    let text = m.text ?? "";
    for (const mention of text.matchAll(/<@([A-Z0-9]+)>/g)) text = text.replace(mention[0], `@${(await userInfo(mention[1], token)).name}`);
    lines.push(`${who.name}: ${text.replace(/<(https?:[^|>]+)\|([^>]+)>/g, "$2 ($1)")}`);
  }
  return {
    provider: "SLACK",
    externalId: `slack:${c.id}:day:${day}`,
    kind: c.is_mpim ? "slack.group_dm" : "slack.dm",
    occurredAt: new Date(Number(real[real.length - 1].ts) * 1000),
    title: `${title} (${day})`,
    url: null,
    body: truncate(lines.join("\n"), 12000),
    actors,
    entityRefs: [],
    messageIds: real.map((m) => `slack:${c.id}:${m.ts}`),
    payload: { channel: c.id, day, group: Boolean(c.is_mpim), messages: real.length },
  };
}
