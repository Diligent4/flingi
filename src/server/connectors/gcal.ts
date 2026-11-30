import { db } from "@/lib/db";
import { encryptSecret } from "@/lib/crypto";
import { workspaceDomains } from "@/server/workspaces";
import { FREEMAIL } from "@/server/pipeline/enrich";
import type { NormalizedEvent } from "@/server/pipeline/types";
import type { Connector, ReadWindow, SourceWithConnection, SyncResult, WindowResult } from "./types";
import { fetchJson, truncate } from "./http";
import { holdsDirectoryGrant } from "@/server/google-directory";
import { companyEmail, exchangeGmailCode, gmailConfigured, googleAccessToken, googleAuthUrl, grantedEmail, revokeToken, type TokenResponse } from "./gmail";

/**
 * Google Calendar connector: per-employee and opt-in, company accounts only,
 * like Gmail (and through the same Google OAuth client and callback URL).
 *
 * Collected: meetings that have already happened on the person's primary
 * calendar, that they organised or didn't decline, and that included at
 * least one person from outside the company. Internal meetings, private or
 * confidential events, focus time, out-of-office, working location and
 * instances of recurring series are skipped: the point is "who we met", not
 * the person's day. Everything stays private to the owner until they approve
 * a post; meeting notes from Read.ai about the same customer join the same
 * story through the shared customer domain.
 *
 * Setup: enable the Google Calendar API in the OAuth client's Cloud project
 * and add the calendar.events.readonly scope to its consent screen.
 */

export const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.events.readonly";
export const CALENDAR_SCOPES = ["openid", "email", CALENDAR_SCOPE];

const API = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
/** The first sync looks back this far. */
const FIRST_LOOKBACK_MS = 14 * 24 * 3600 * 1000;
/** Each sync re-reads a little before the last one, for meetings that started before it and ended after. */
const OVERLAP_MS = 12 * 3600 * 1000;

export const calendarConfigured = gmailConfigured;

export function calendarAuthUrl(userId: string, email: string) {
  return googleAuthUrl(userId, email, CALENDAR_SCOPES, "calendar");
}

export interface CalendarAttendee {
  email?: string;
  displayName?: string;
  self?: boolean;
  organizer?: boolean;
  resource?: boolean;
  responseStatus?: "needsAction" | "declined" | "tentative" | "accepted";
}

export interface CalendarEvent {
  id: string;
  iCalUID?: string;
  status?: "confirmed" | "tentative" | "cancelled";
  summary?: string;
  description?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  attendees?: CalendarAttendee[];
  organizer?: { email?: string; displayName?: string; self?: boolean };
  visibility?: "default" | "public" | "private" | "confidential";
  eventType?: string;
  recurringEventId?: string;
}

const domainOf = (email: string) => email.split("@")[1]?.toLowerCase() ?? "";
const isRoom = (a: CalendarAttendee) => Boolean(a.resource) || /@resource\.calendar\.google\.com$|@group\.calendar\.google\.com$/i.test(a.email ?? "");
const plain = (html: string) =>
  html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();

/**
 * One past meeting as a record, or null when it isn't one Flingi should read.
 * Pure, so the filtering rules are tested without Google.
 */
export function meetingToEvent(ev: CalendarEvent, ctx: { ownerUserId: string; ownerEmail: string; companyDomains: string[]; now: number }): NormalizedEvent | null {
  if (ev.status === "cancelled") return null;
  if (ev.eventType && ev.eventType !== "default") return null;
  if (ev.visibility === "private" || ev.visibility === "confidential") return null;
  if (ev.recurringEventId) return null;
  // All-day entries are reminders and travel, not meetings.
  const start = ev.start?.dateTime;
  const end = ev.end?.dateTime;
  if (!start || !end) return null;
  if (Date.parse(end) > ctx.now) return null;

  const people = (ev.attendees ?? []).filter((a) => a.email && !isRoom(a));
  const me = people.find((a) => a.self) ?? people.find((a) => a.email!.toLowerCase() === ctx.ownerEmail.toLowerCase());
  const organisedByMe = Boolean(ev.organizer?.self) || ev.organizer?.email?.toLowerCase() === ctx.ownerEmail.toLowerCase();
  if (me?.responseStatus === "declined") return null;
  if (!me && !organisedByMe) return null;

  const company = new Set(ctx.companyDomains.map((d) => d.toLowerCase()));
  const external = people.filter((a) => !company.has(domainOf(a.email!)));
  // Someone from another company, not a friend's personal address: a dinner invite isn't a customer meeting.
  if (!external.some((a) => !FREEMAIL.has(domainOf(a.email!)))) return null;
  const externalDomains = [...new Set(external.map((a) => domainOf(a.email!)))].sort();

  const minutes = Math.round((Date.parse(end) - Date.parse(start)) / 60_000);
  const who = (a: CalendarAttendee) => `${a.displayName ? `${a.displayName} <${a.email}>` : a.email}${a.responseStatus === "declined" ? " (declined)" : ""}`;
  const title = ev.summary?.trim() || "Meeting";
  const body = [
    `Meeting: ${title}`,
    `When: ${start} (${minutes} minutes)`,
    ev.organizer?.email ? `Organiser: ${ev.organizer.displayName ? `${ev.organizer.displayName} <${ev.organizer.email}>` : ev.organizer.email}` : "",
    `From outside the company (${externalDomains.join(", ")}):\n${external.map((a) => `- ${who(a)}`).join("\n")}`,
    `From the company:\n${people.filter((a) => !external.includes(a)).map((a) => `- ${who(a)}`).join("\n") || "- (just the owner)"}`,
    ev.description ? `Agenda / description:\n${truncate(plain(ev.description), 2000)}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  return {
    provider: "GCAL",
    // Per person: two colleagues in the same meeting each have their own private record.
    externalId: `gcal:${ctx.ownerUserId}:${ev.id}`,
    kind: "gcal.meeting",
    occurredAt: new Date(start),
    title: `Meeting: ${title}`,
    // The event link only opens for people on the invite.
    url: null,
    body,
    // External attendees' domains become customer refs in enrichment.
    actors: people.filter((a) => a.responseStatus !== "declined").map((a) => ({ provider: "EMAIL" as const, externalId: a.email!.toLowerCase() })),
    owner: { provider: "EMAIL", externalId: ctx.ownerEmail.toLowerCase() },
    entityRefs: ev.iCalUID ? [`gcal:ical:${ev.iCalUID}`] : [],
    payload: { start, end, minutes, externalDomains, attendees: people.length },
    raw: ev,
  };
}

export const calendarConnector: Connector = {
  provider: "GCAL",
  requirements: ["GMAIL_CLIENT_ID / GMAIL_CLIENT_SECRET (the Google OAuth client), with the Google Calendar API enabled and calendar.events.readonly on its consent screen"],
  configured: calendarConfigured,

  async sync(source: SourceWithConnection): Promise<SyncResult> {
    const cursor = (source.syncCursor as { since?: number } | null) ?? {};
    const now = Date.now();
    const since = cursor.since ?? now - FIRST_LOOKBACK_MS;
    const { events } = await readMeetings(source, since, now);
    return { events, cursor: { since: now } };
  },

  async readWindow(source: SourceWithConnection, { since, until }: ReadWindow): Promise<WindowResult> {
    // Meetings over by the window's end, as if a sync had run then.
    return readMeetings(source, since.getTime(), Math.min(until.getTime(), Date.now()));
  },
};

/** Meetings worth a record between since (less the overlap) and `now`, which also counts as the present. */
async function readMeetings(source: SourceWithConnection, since: number, now: number): Promise<WindowResult> {
  const ownerUserId = source.accessDomain.startsWith("user:") ? source.accessDomain.slice(5) : null;
  if (!ownerUserId) throw new Error("Calendar source has no owner");
  const owner = await db.user.findUnique({ where: { id: ownerUserId }, select: { email: true } });
  if (!owner) throw new Error("Calendar owner not found");
  const token = await googleAccessToken(source);
  const companyDomains = await workspaceDomains();

  const events: NormalizedEvent[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 10; page++) {
    const params = new URLSearchParams({
      singleEvents: "true",
      orderBy: "startTime",
      timeMin: new Date(since - OVERLAP_MS).toISOString(),
      timeMax: new Date(now).toISOString(),
      maxResults: "250",
    });
    if (pageToken) params.set("pageToken", pageToken);
    const res = await fetchJson<{ items?: CalendarEvent[]; nextPageToken?: string }>(`${API}?${params}`, { headers: { Authorization: `Bearer ${token}` } }, { label: "Google Calendar" });
    for (const ev of res.items ?? []) {
      const e = meetingToEvent(ev, { ownerUserId, ownerEmail: owner.email, companyDomains, now });
      if (e) events.push(e);
    }
    pageToken = res.nextPageToken;
    if (!pageToken) break;
  }
  return { events, truncated: Boolean(pageToken) };
}

/**
 * The OAuth callback for Calendar (Google sends both Gmail and Calendar consents to one URL).
 * Returns where to send the person next.
 */
export async function finishCalendarConnect(user: { id: string; email: string; name: string }, code: string): Promise<string> {
  if (!(await companyEmail(user.email))) return "/settings?error=calendar_company_accounts_only";
  const tokens: TokenResponse = await exchangeGmailCode(code);
  // Google revokes a person's whole grant to the project at once, Gmail included: never revoke while Gmail is connected.
  const hasGmail = Boolean(await db.connection.findFirst({ where: { provider: "GMAIL", userId: user.id, isDemo: false } }));
  const granted = await grantedEmail(tokens.access_token);
  if (!granted?.verified || granted.email !== user.email.toLowerCase() || !(await companyEmail(granted.email))) {
    // A different Google account has its own grant, so giving it back can't touch this person's Gmail.
    await revokeToken(tokens.refresh_token ?? tokens.access_token);
    return "/settings?error=calendar_use_your_company_account";
  }
  // With granular consent a person can untick Calendar and still finish; without the scope there's nothing to read.
  if (!tokens.scope.split(" ").includes(CALENDAR_SCOPE)) {
    if (!hasGmail && !(await holdsDirectoryGrant(user.id))) await revokeToken(tokens.refresh_token ?? tokens.access_token);
    return "/settings?error=calendar_access_not_granted";
  }
  const existing = await db.connection.findFirst({ where: { provider: "GCAL", userId: user.id } });
  const data = {
    status: "ACTIVE" as const,
    accessTokenEnc: encryptSecret(tokens.access_token),
    refreshTokenEnc: tokens.refresh_token ? encryptSecret(tokens.refresh_token) : (existing?.refreshTokenEnc ?? null),
    tokenExpiresAt: new Date(Date.now() + tokens.expires_in * 1000),
    scopes: tokens.scope.split(" "),
    lastError: null,
  };
  const connection = existing
    ? await db.connection.update({ where: { id: existing.id }, data })
    : await db.connection.create({ data: { ...data, provider: "GCAL", userId: user.id, label: `Google Calendar (${user.email})` } });
  await db.source.upsert({
    where: { connectionId_externalId: { connectionId: connection.id, externalId: "calendar:primary" } },
    create: {
      connectionId: connection.id,
      provider: "GCAL",
      externalId: "calendar:primary",
      name: "Google Calendar",
      policy: "REVIEW_WINDOW",
      visibility: "PRIVATE",
      accessDomain: `user:${user.id}`,
    },
    update: {},
  });
  await db.auditEvent.create({ data: { actorId: user.id, action: "connection.calendar.connected" } });
  return "/settings?connected=Google%20Calendar";
}
