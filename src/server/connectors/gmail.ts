import { createHmac } from "node:crypto";
import { db } from "@/lib/db";
import { workspaceDomains } from "@/server/workspaces";
import { decryptSecret, encryptSecret, safeEqual } from "@/lib/crypto";
import type { NormalizedEvent } from "@/server/pipeline/types";
import type { Connector, ReadWindow, SourceWithConnection, SyncResult, WindowResult } from "./types";
import { fetchJson, truncate } from "./http";

/**
 * Gmail connector: per-employee and opt-in, company accounts only. Reads the
 * whole mailbox except spam, trash, drafts, chats, the Promotions / Social /
 * Updates / Forums tabs and automated mail (newsletters, no-reply senders).
 * Attachments are never downloaded. Everything stays private to the owner
 * until they approve a post.
 *
 * OAuth: GMAIL_CLIENT_ID / GMAIL_CLIENT_SECRET (a Google OAuth client; can be
 * the same project as sign-in). Scope gmail.readonly is a restricted scope:
 * an Internal (Workspace-only) OAuth app needs no Google verification; an
 * External app needs Google's restricted-scope review.
 */

/** openid + email let Flingi confirm which Google account granted access. */
export const GMAIL_SCOPES = ["openid", "email", "https://www.googleapis.com/auth/gmail.readonly"];

/** Gmail is only for company accounts: the Flingi user and the Google account must both be in ALLOWED_EMAIL_DOMAINS. */
/** An address on one of the current workspace's company domains. */
export async function companyEmail(email: string | null | undefined): Promise<boolean> {
  const domain = email?.split("@")[1]?.toLowerCase();
  return Boolean(domain && (await workspaceDomains()).includes(domain));
}

/** The email of the Google account that granted the token. */
export async function grantedEmail(accessToken: string): Promise<{ email: string; verified: boolean } | null> {
  const res = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) return null;
  const info = (await res.json()) as { email?: string; email_verified?: boolean };
  return info.email ? { email: info.email.toLowerCase(), verified: Boolean(info.email_verified) } : null;
}
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API = "https://gmail.googleapis.com/gmail/v1/users/me";

export const gmailConfigured = () => Boolean(process.env.GMAIL_CLIENT_ID && process.env.GMAIL_CLIENT_SECRET);

function redirectUri() {
  return `${process.env.APP_URL ?? "http://localhost:3000"}/api/connect/gmail/callback`;
}

/** What a Google consent was for. Gmail, Google Calendar and the company directory share one OAuth client and one callback URL. */
export type GooglePurpose = "gmail" | "calendar" | "directory";
const PURPOSES: readonly string[] = ["gmail", "calendar", "directory"];

/** OAuth state binds the callback to the user who started it, and says what they were connecting. */
export function signState(userId: string, now = Date.now(), purpose: GooglePurpose = "gmail") {
  // Gmail keeps the original two-part payload, so states issued before Calendar existed still verify.
  const payload = purpose === "gmail" ? `${userId}.${now}` : `${userId}.${now}.${purpose}`;
  const sig = createHmac("sha256", process.env.AUTH_SECRET ?? "").update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function readState(state: string, maxAgeMs = 10 * 60 * 1000, now = Date.now()): { userId: string; purpose: GooglePurpose } | null {
  const parts = state.split(".");
  if (parts.length !== 3 && parts.length !== 4) return null;
  const sig = parts[parts.length - 1];
  const [userId, ts] = parts;
  const purpose = parts.length === 4 ? parts[2] : "gmail";
  if (!userId || !ts || !sig || !PURPOSES.includes(purpose)) return null;
  const expected = createHmac("sha256", process.env.AUTH_SECRET ?? "").update(parts.slice(0, -1).join(".")).digest("base64url");
  if (!safeEqual(expected, sig) || now - Number(ts) > maxAgeMs) return null;
  return { userId, purpose: purpose as GooglePurpose };
}

/** The user a Gmail consent state was issued to. */
export function verifyState(state: string, maxAgeMs = 10 * 60 * 1000, now = Date.now()): string | null {
  const r = readState(state, maxAgeMs, now);
  return r?.purpose === "gmail" ? r.userId : null;
}

export function googleAuthUrl(userId: string, email: string, scopes: string[], purpose: GooglePurpose) {
  const params = new URLSearchParams({
    client_id: process.env.GMAIL_CLIENT_ID ?? "",
    redirect_uri: redirectUri(),
    response_type: "code",
    access_type: "offline",
    prompt: "consent",
    // Each connection asks only for its own scopes, so one can be disconnected without touching the other's.
    include_granted_scopes: purpose === "gmail" ? "true" : "false",
    scope: scopes.join(" "),
    state: signState(userId, Date.now(), purpose),
    // Pre-select the person's own company account.
    login_hint: email,
    hd: email.split("@")[1] ?? "",
  });
  return `${AUTH_URL}?${params}`;
}

export function gmailAuthUrl(userId: string, email: string) {
  return googleAuthUrl(userId, email, GMAIL_SCOPES, "gmail");
}

export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope: string;
}

export async function exchangeGmailCode(code: string): Promise<TokenResponse> {
  return fetchJson<TokenResponse>(
    TOKEN_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: process.env.GMAIL_CLIENT_ID ?? "",
        client_secret: process.env.GMAIL_CLIENT_SECRET ?? "",
        redirect_uri: redirectUri(),
        grant_type: "authorization_code",
      }),
    },
    { label: "Google token exchange", retries: 1 },
  );
}

/** A fresh access token for a Google connection (Gmail or Calendar), refreshing and storing it when needed. */
export async function googleAccessToken(source: SourceWithConnection): Promise<string> {
  const c = source.connection;
  if (c.accessTokenEnc && c.tokenExpiresAt && c.tokenExpiresAt.getTime() > Date.now() + 60_000) return decryptSecret(c.accessTokenEnc);
  if (!c.refreshTokenEnc) throw new Error("Google connection has no refresh token; reconnect required");
  const res = await fetchJson<TokenResponse>(
    TOKEN_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: process.env.GMAIL_CLIENT_ID ?? "",
        client_secret: process.env.GMAIL_CLIENT_SECRET ?? "",
        refresh_token: decryptSecret(c.refreshTokenEnc),
        grant_type: "refresh_token",
      }),
    },
    { label: "Google token refresh", retries: 1 },
  );
  await db.connection.update({
    where: { id: c.id },
    data: { accessTokenEnc: encryptSecret(res.access_token), tokenExpiresAt: new Date(Date.now() + res.expires_in * 1000) },
  });
  return res.access_token;
}

/** Revokes the Google grant when an employee disconnects. */
export async function revokeGmail(refreshTokenEnc: string | null) {
  if (!refreshTokenEnc) return;
  await revokeToken(decryptSecret(refreshTokenEnc));
}

export async function revokeToken(token: string) {
  await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, { method: "POST" }).catch(() => undefined);
}

interface GmailPart {
  mimeType?: string;
  filename?: string;
  body?: { data?: string };
  parts?: GmailPart[];
}
export interface GmailMessage {
  id: string;
  internalDate: string;
  payload: GmailPart & { headers: Array<{ name: string; value: string }> };
}

function plainText(part: GmailPart): string {
  if (part.filename) return ""; // attachments are skipped
  if (part.mimeType === "text/plain" && part.body?.data) return Buffer.from(part.body.data, "base64url").toString("utf8");
  return (part.parts ?? []).map(plainText).find(Boolean) ?? "";
}

/** Drops quoted history so each message contributes only what it adds. */
function stripQuoted(text: string) {
  const cut = text.search(/\n(On .+ wrote:|-----Original Message-----|From: .+\nSent: )/);
  return (cut > 0 ? text.slice(0, cut) : text).trim();
}

/** "<CAF=abc@mail.gmail.com>" -> "caf=abc@mail.gmail.com". The same in every recipient's copy of a message. */
export function normalizeMessageId(v: string): string | null {
  const id = v.trim().replace(/^<|>$/g, "").trim().toLowerCase();
  return id.length >= 3 && id.includes("@") ? id : null;
}

const addresses = (v: string) => [...v.matchAll(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g)].map((m) => m[0].toLowerCase());

function withoutReadState(m: GmailMessage) {
  const copy: Record<string, unknown> = { ...m };
  delete copy.labelIds;
  delete copy.historyId;
  return copy;
}

export function threadToEvent(threadId: string, messages: GmailMessage[], ownerEmail: string): NormalizedEvent | null {
  if (messages.length === 0) return null;
  const header = (m: GmailMessage, name: string) => m.payload.headers.find((h) => h.name.toLowerCase() === name)?.value ?? "";
  const people = new Set<string>();
  const parts = messages.map((m) => {
    for (const h of ["from", "to", "cc"]) addresses(header(m, h)).forEach((a) => people.add(a));
    return `From: ${header(m, "from")}\nDate: ${header(m, "date")}\n\n${truncate(stripQuoted(plainText(m.payload)), 3000)}`;
  });
  const last = messages[messages.length - 1];
  return {
    provider: "GMAIL",
    externalId: `gmail:${ownerEmail}:${threadId}:${messages.length}`,
    kind: "gmail.thread",
    occurredAt: new Date(Number(last.internalDate)),
    title: header(messages[0], "subject") || "(no subject)",
    url: `https://mail.google.com/mail/u/0/#all/${threadId}`,
    body: truncate(parts.join("\n\n---\n\n"), 12000),
    actors: [...people].map((email) => ({ provider: "EMAIL" as const, externalId: email })),
    entityRefs: [],
    messageIds: [...new Set(messages.map((m) => normalizeMessageId(header(m, "message-id"))).filter((x): x is string => Boolean(x)))],
    payload: { threadId, messageCount: messages.length },
    // labelIds and historyId change whenever a message is read or labelled; they aren't part of the record.
    raw: { threadId, messages: messages.map(withoutReadState) },
  };
}

const MAX_THREADS_PER_SYNC = 200;

const MAILBOX_EXCLUSIONS = [
  "-in:spam",
  "-in:trash",
  "-in:drafts",
  "-in:chats",
  "-category:promotions",
  "-category:social",
  "-category:updates",
  "-category:forums",
];

/** Newsletters, notifications and no-reply senders are skipped before any model sees them. */
export function isAutomated(messages: GmailMessage[]): boolean {
  return messages.every((m) => {
    const h = (name: string) => m.payload.headers.find((x) => x.name.toLowerCase() === name)?.value ?? "";
    return Boolean(h("list-unsubscribe") || h("list-id")) || /\b(no-?reply|do-?not-?reply|notifications?|mailer-daemon|calendar-notification)@/i.test(h("from")) || /^auto-/i.test(h("auto-submitted"));
  });
}

export const gmailConnector: Connector = {
  provider: "GMAIL",
  requirements: ["GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET (Google OAuth client with the Gmail API enabled)"],
  configured: gmailConfigured,

  async sync(source: SourceWithConnection): Promise<SyncResult> {
    const cursor = (source.syncCursor as { after?: number } | null) ?? {};
    const after = cursor.after ?? Math.floor(Date.now() / 1000 - 3 * 24 * 3600);
    const startedAt = Math.floor(Date.now() / 1000);
    const { events } = await readThreads(source, [`after:${after}`]);
    return { events, cursor: { after: startedAt } };
  },

  async readWindow(source: SourceWithConnection, { since, until }: ReadWindow): Promise<WindowResult> {
    // Threads with a message in the window, read whole, under the same cap as one sync.
    return readThreads(source, [`after:${Math.floor(since.getTime() / 1000)}`, `before:${Math.floor(until.getTime() / 1000)}`]);
  },
};

/** The mailbox's threads matching a time query, minus places real work conversations don't live. */
async function readThreads(source: SourceWithConnection, time: string[]): Promise<WindowResult> {
  const owner = await db.user.findUnique({ where: { id: source.connection.userId ?? "" }, select: { email: true } });
  if (!(await companyEmail(owner?.email))) throw new Error("Gmail is only available for company accounts");
  const token = await googleAccessToken(source);
  const headers = { Authorization: `Bearer ${token}` };

  const q = [...time, ...MAILBOX_EXCLUSIONS].join(" ");
  const threadIds: string[] = [];
  let pageToken = "";
  do {
    const page = await fetchJson<{ threads?: Array<{ id: string }>; nextPageToken?: string }>(
      `${API}/threads?${new URLSearchParams({ q, maxResults: "100", ...(pageToken ? { pageToken } : {}) })}`,
      { headers },
      { label: "Gmail threads" },
    );
    threadIds.push(...(page.threads ?? []).map((t) => t.id));
    pageToken = page.nextPageToken ?? "";
  } while (pageToken && threadIds.length < MAX_THREADS_PER_SYNC);

  const events: NormalizedEvent[] = [];
  for (const id of threadIds.slice(0, MAX_THREADS_PER_SYNC)) {
    const thread = await fetchJson<{ messages: GmailMessage[] }>(`${API}/threads/${id}?format=full`, { headers }, { label: "Gmail thread" });
    if (isAutomated(thread.messages)) continue;
    const ev = threadToEvent(id, thread.messages, owner?.email ?? "me");
    if (ev) events.push(ev);
  }
  return { events, truncated: threadIds.length > MAX_THREADS_PER_SYNC || Boolean(pageToken) };
}
