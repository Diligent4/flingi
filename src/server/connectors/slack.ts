import { createHmac } from "node:crypto";
import { safeEqual } from "@/lib/crypto";
import type { NormalizedEvent } from "@/server/pipeline/types";
import type { Connector, ReadWindow, SourceWithConnection, SyncResult, WindowResult } from "./types";
import { fetchJson, truncate } from "./http";
import { readDirectMessages, slackDmsConfigured, syncDirectMessages } from "./slack-dms";

/**
 * Slack connector for explicitly approved public channels only.
 *
 * Auth: SLACK_BOT_TOKEN with channels:history, channels:read, users:read,
 * users:read.email, and chat:write for digest pings (see digest-pings.ts). The bot reads only channels that an administrator added
 * as sources (and that the bot was invited to). Private channels and DMs are
 * never requested with the bot token. Events API: SLACK_SIGNING_SECRET.
 *
 * Direct messages are a separate, personal source: each person connects their
 * own Slack account (see slack-dms.ts), and only they see what comes of it.
 */

export interface SlackMessage {
  ts: string;
  user?: string;
  bot_id?: string;
  subtype?: string;
  text?: string;
  thread_ts?: string;
  reply_count?: number;
}

/** The bot token. Either name works; Slack labels it "Bot User OAuth Token". */
export function slackToken(): string | undefined {
  return process.env.SLACK_BOT_TOKEN || process.env.SLACK_BOT_OAUTH_TOKEN || undefined;
}

/** Calls a Slack Web API method, with the bot token unless a person's own token is given. */
export async function slackApi<T>(method: string, params: Record<string, string>, token: string | undefined = slackToken()): Promise<T> {
  if (!token) throw new Error("SLACK_BOT_TOKEN is not set");
  const url = `https://slack.com/api/${method}?${new URLSearchParams(params)}`;
  const res = await fetchJson<{ ok: boolean; error?: string } & T>(url, { headers: { Authorization: `Bearer ${token}` } }, { label: `Slack ${method}` });
  if (!res.ok) throw new Error(`Slack ${method}: ${res.error}`);
  return res;
}

/** Verifies an Events API request (v0 signing, 5 minute replay window). */
export function verifySlackSignature(rawBody: string, timestamp: string | null, signature: string | null, now = Date.now()): boolean {
  const secret = process.env.SLACK_SIGNING_SECRET;
  if (!secret || !timestamp || !signature) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(now / 1000 - ts) > 300) return false;
  const expected = `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${rawBody}`).digest("hex")}`;
  return safeEqual(expected, signature);
}

export interface SlackPerson {
  name: string;
  email?: string;
  bot?: boolean;
}
const nameCache = new Map<string, SlackPerson>();
export async function userInfo(id: string, token?: string): Promise<SlackPerson> {
  if (nameCache.has(id)) return nameCache.get(id)!;
  try {
    const res = await slackApi<{
      user: {
        real_name?: string;
        name: string;
        is_bot?: boolean;
        profile?: { email?: string; real_name?: string };
      };
    }>("users.info", { user: id }, token ?? slackToken());
    const u = res.user;
    const info: SlackPerson = {
      name: u.profile?.real_name || u.real_name || u.name,
      email: u.profile?.email,
      bot: Boolean(u.is_bot),
    };
    nameCache.set(id, info);
    return info;
  } catch {
    return { name: "Someone" };
  }
}

export function isNoiseMessage(m: SlackMessage) {
  return Boolean(m.bot_id) || (m.subtype !== undefined && m.subtype !== "thread_broadcast");
}

/** Normalises a thread (or a single message) into one event. Slack mentions are rendered as names. */
export async function threadEvent(channelId: string, channelName: string, messages: SlackMessage[]): Promise<NormalizedEvent | null> {
  const real = messages.filter((m) => !isNoiseMessage(m) && m.text?.trim());
  if (real.length === 0) return null;
  const root = real[0];
  const lines: string[] = [];
  const actors: NormalizedEvent["actors"] = [];
  for (const m of real) {
    const who = m.user ? await userInfo(m.user) : { name: "Someone" };
    if (m.user) {
      actors.push({ provider: "SLACK", externalId: m.user });
      if (who.email) actors.push({ provider: "EMAIL", externalId: who.email });
    }
    let text = m.text ?? "";
    for (const mention of text.matchAll(/<@([A-Z0-9]+)>/g)) text = text.replace(mention[0], `@${(await userInfo(mention[1])).name}`);
    lines.push(`${who.name}: ${text.replace(/<(https?:[^|>]+)\|([^>]+)>/g, "$2 ($1)")}`);
  }
  const threadTs = root.thread_ts ?? root.ts;
  // The first line, with mentions and links already resolved to readable text.
  const first = (lines[0] ?? "").replace(/^[^:]+:\s*/, "").split("\n")[0].slice(0, 90);
  return {
    provider: "SLACK",
    externalId: `slack:${channelId}:${threadTs}`,
    kind: real.length > 1 ? "slack.thread" : "slack.message",
    occurredAt: new Date(Number(real[real.length - 1].ts) * 1000),
    title: `${channelName}: ${first}`,
    url: null,
    body: truncate(lines.join("\n"), 12000),
    actors,
    entityRefs: [],
    payload: { channel: channelId, threadTs, replies: real.length - 1 },
    raw: { channel: channelId, channelName, messages },
  };
}

export async function fetchThread(channelId: string, threadTs: string, token?: string) {
  const res = await slackApi<{ messages: SlackMessage[] }>("conversations.replies", { channel: channelId, ts: threadTs, limit: "200" }, token ?? slackToken());
  return res.messages;
}

/** How far back each scheduled sync re-reads, so replies to recent threads are picked up. */
const WINDOW_HOURS = Number(process.env.SLACK_WINDOW_HOURS ?? 72);

interface SlackChannel {
  id: string;
  name: string;
  is_member: boolean;
  is_private: boolean;
  is_archived: boolean;
  num_members?: number;
}

async function slackScopes(): Promise<string[]> {
  const res = await fetch("https://slack.com/api/auth.test", { headers: { Authorization: `Bearer ${slackToken()}` } });
  return (res.headers.get("x-oauth-scopes") ?? "").split(",").map((x) => x.trim());
}

/**
 * Finds every public channel. With the channels:join scope the bot joins
 * channels it isn't in yet; without it, only channels the bot was invited to
 * can be read. Private channels and DMs are never read.
 */
export async function discoverSlackChannels(): Promise<{ readable: SlackChannel[]; unreadable: SlackChannel[]; canJoin: boolean }> {
  const scopes = await slackScopes();
  const canJoin = scopes.includes("channels:join");
  const channels: SlackChannel[] = [];
  let cursor = "";
  do {
    const page = await slackApi<{ channels: SlackChannel[]; response_metadata?: { next_cursor?: string } }>("conversations.list", {
      types: "public_channel",
      exclude_archived: "true",
      limit: "200",
      ...(cursor ? { cursor } : {}),
    });
    channels.push(...page.channels);
    cursor = page.response_metadata?.next_cursor ?? "";
  } while (cursor);

  const readable: SlackChannel[] = [];
  const unreadable: SlackChannel[] = [];
  for (const c of channels) {
    if (c.is_private || c.is_archived) continue;
    if (!c.is_member && canJoin) {
      try {
        await slackApi("conversations.join", { channel: c.id });
        c.is_member = true;
      } catch {
        // leave it unreadable
      }
    }
    (c.is_member ? readable : unreadable).push(c);
  }
  return { readable, unreadable, canJoin };
}

export const slackConnector: Connector = {
  provider: "SLACK",
  requirements: [
    "SLACK_BOT_TOKEN (scopes: channels:history, channels:read, channels:join, users:read, users:read.email)",
    "For people's own direct messages: SLACK_CLIENT_ID and SLACK_CLIENT_SECRET (see slack-dms.ts)",
  ],
  configured: () => Boolean(slackToken() || slackDmsConfigured()),

  async sync(source: SourceWithConnection): Promise<SyncResult> {
    // A person's own connection: their direct messages, with their own token.
    if (source.connection.userId) return syncDirectMessages(source);

    // Re-read a rolling window every time. Unchanged threads are no-ops (content hash),
    // changed threads are updated, so replies to recent threads are never missed.
    const events = await readChannel(source, { oldest: String(Math.floor(Date.now() / 1000 - WINDOW_HOURS * 3600)) });
    return { events, cursor: { lastRun: new Date().toISOString() } };
  },

  async readWindow(source: SourceWithConnection, { since, until }: ReadWindow): Promise<WindowResult> {
    if (source.connection.userId) return readDirectMessages(source, since, until);
    // Threads started in the window, with all their replies.
    return { events: await readChannel(source, { oldest: String(since.getTime() / 1000), latest: String(until.getTime() / 1000) }) };
  },
};

/** One record per thread (or lone message) started between oldest and latest (now when left out). */
async function readChannel(source: SourceWithConnection, range: { oldest: string; latest?: string }): Promise<NormalizedEvent[]> {
  const roots: SlackMessage[] = [];
  let cursor = "";
  do {
    const page = await slackApi<{ messages: SlackMessage[]; response_metadata?: { next_cursor?: string } }>("conversations.history", {
      channel: source.externalId,
      ...range,
      limit: "200",
      ...(cursor ? { cursor } : {}),
    });
    roots.push(...page.messages);
    cursor = page.response_metadata?.next_cursor ?? "";
  } while (cursor);

  const events: NormalizedEvent[] = [];
  const seen = new Set<string>();
  for (const m of roots) {
    const threadTs = m.thread_ts ?? m.ts;
    if (seen.has(threadTs)) continue;
    seen.add(threadTs);
    const messages = m.reply_count ? await fetchThread(source.externalId, threadTs) : [m];
    const ev = await threadEvent(source.externalId, source.name, messages);
    if (ev) events.push(ev);
  }
  return events;
}
