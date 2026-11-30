import { db } from "@/lib/db";
import { slackToken } from "./connectors/slack";
import { fetchJson } from "./connectors/http";

/**
 * Slack pings for the digest: after an update, everyone with new suggestions waiting gets one direct message
 * from the Flingi bot saying how many, whether any share on their own and when, and a link to the digest.
 *
 * The message never carries a suggestion's text: drafts can come from mail, meetings and CRM, and Slack is
 * not where those should travel. People switch pings off in Settings. Only people who have signed in are
 * pinged, and only from a deployed app, so a local run never messages colleagues with a localhost link.
 *
 * Needs the bot's chat:write scope; without it the first attempt reports missing_scope and the rest wait.
 */

/** The first ping someone gets covers at most this much backlog. */
const FIRST_LOOKBACK_MS = 24 * 3600 * 1000;

/** Slack errors that would hit everyone the same way: stop instead of trying each person. */
const FATAL = new Set(["missing_scope", "not_authed", "invalid_auth", "account_inactive", "token_revoked", "token_expired", "ratelimited", "no_permission"]);

class SlackError extends Error {
  constructor(public code: string) {
    super(`Slack chat.postMessage: ${code}`);
  }
}

/** Where the digest lives, or null when the app's address is local and nobody else could open it. */
export function digestLink(): string | null {
  const base = process.env.APP_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "");
  if (!base) return null;
  try {
    const host = new URL(base).hostname;
    if (host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost")) return null;
  } catch {
    return null;
  }
  return `${base.replace(/\/+$/, "")}/digest`;
}

/** Slack shows <!date> in each reader's own time zone; the fallback is for clients that can't. */
function slackTime(at: Date) {
  return `<!date^${Math.floor(at.getTime() / 1000)}^{date_short_pretty} at {time}|${at.toISOString().slice(0, 16).replace("T", " ")} UTC>`;
}

export function pingText(opts: { count: number; scheduled: number; firstShareAt: Date | null; link: string }) {
  const { count, scheduled, firstShareAt, link } = opts;
  const lead = count === 1 ? "A new update from your work is waiting in your Flingi digest." : `${count} new updates from your work are waiting in your Flingi digest.`;
  let detail: string;
  if (scheduled === 0) detail = count === 1 ? "It waits for your OK." : "They wait for your OK.";
  else {
    const when = firstShareAt ? ` ${scheduled === 1 ? "at" : "from"} ${slackTime(firstShareAt)}` : "";
    const who = scheduled === count ? (count === 1 ? "It shares" : "They share") : scheduled === 1 ? "One shares" : `${scheduled} share`;
    detail = `${who} on ${scheduled === 1 ? "its" : "their"} own${when} unless you step in.`;
  }
  return `${lead} ${detail} <${link}|Open your digest>`;
}

async function postDm(token: string, channel: string, text: string) {
  const res = await fetchJson<{ ok: boolean; error?: string }>(
    "https://slack.com/api/chat.postMessage",
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ channel, text, unfurl_links: false, unfurl_media: false }),
    },
    { label: "Slack chat.postMessage", retries: 1 },
  );
  if (!res.ok) throw new SlackError(res.error ?? "unknown_error");
}

export interface DigestPingReport {
  sent: number;
  failed: number;
  skipped?: string;
  error?: string;
}

/** Pings everyone in the current workspace who has new suggestions in their digest. Never throws for Slack trouble. */
export async function sendDigestPings(opts: { deadline: number; now?: Date }): Promise<DigestPingReport> {
  const token = slackToken();
  if (!token) return { sent: 0, failed: 0, skipped: "No Slack bot token" };
  const link = digestLink();
  if (!link) return { sent: 0, failed: 0, skipped: "APP_URL is local; pings only go out from a deployed app" };

  const now = opts.now ?? new Date();
  const floor = new Date(now.getTime() - FIRST_LOOKBACK_MS);
  const people = await db.user.findMany({
    where: { isDemo: false, digestPings: true, activatedAt: { not: null }, identities: { some: { provider: "SLACK" } } },
    select: { id: true, digestPingedAt: true, identities: { where: { provider: "SLACK" }, select: { externalId: true }, take: 1 } },
  });

  const report: DigestPingReport = { sent: 0, failed: 0 };
  for (const p of people) {
    if (Date.now() > opts.deadline) {
      report.skipped = "Out of time; the rest are pinged next update";
      break;
    }
    const since = p.digestPingedAt && p.digestPingedAt > floor ? p.digestPingedAt : floor;
    const fresh = await db.suggestion.findMany({
      where: { ownerId: p.id, isDemo: false, status: { in: ["SCHEDULED", "NEEDS_APPROVAL"] }, createdAt: { gt: since } },
      select: { status: true, publishAt: true, createdAt: true },
    });
    if (fresh.length === 0) continue;

    const shareTimes = fresh.filter((s) => s.status === "SCHEDULED").map((s) => s.publishAt?.getTime() ?? Infinity);
    const first = Math.min(...shareTimes);
    const text = pingText({ count: fresh.length, scheduled: shareTimes.length, firstShareAt: Number.isFinite(first) ? new Date(first) : null, link });
    try {
      await postDm(token, p.identities[0].externalId, text);
    } catch (err) {
      const code = err instanceof SlackError ? err.code : err instanceof Error ? err.message : String(err);
      if (err instanceof SlackError && FATAL.has(code)) {
        report.error = code === "missing_scope" ? "missing_scope: add chat:write to the Slack app and reinstall it" : code;
        break;
      }
      report.failed++;
      continue;
    }
    // The newest suggestion covered, not the clock: one created while this ran is still news next time.
    const covered = new Date(Math.max(...fresh.map((s) => s.createdAt.getTime())));
    await db.user.update({ where: { id: p.id }, data: { digestPingedAt: covered } });
    report.sent++;
  }
  return report;
}
