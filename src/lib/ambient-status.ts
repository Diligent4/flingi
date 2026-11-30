/**
 * What Settings says about a computer running Diligent4 Ambient, from its latest status ping.
 * Pure (takes `now`), so the states are tested without a clock.
 */

export interface AmbientDeviceState {
  name: string | null;
  lastPingAt: Date;
  lastBundleAt: Date | null;
  errors: number;
  lastError: string | null;
}

export interface AmbientStatus {
  tone: "good" | "attention";
  /** The device's main line. */
  line: string;
  /** A second, shorter line when the last sweep had errors. */
  problem: string | null;
}

/** Older than this, a computer counts as not heard from (the sweep runs every 15 minutes). */
export const AMBIENT_STALE_MS = 60 * 60 * 1000;

export function ago(then: Date, now: Date): string {
  const minutes = Math.max(0, Math.round((now.getTime() - then.getTime()) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.round(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

/** "14:05" today, "21 Nov, 14:05" otherwise, in the workspace's time zone. */
export function clockTime(then: Date, now: Date, timeZone: string): string {
  const day = (d: Date) => d.toLocaleDateString("en-GB", { timeZone, day: "numeric", month: "short", year: "numeric" });
  const time = then.toLocaleTimeString("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false });
  if (day(then) === day(now)) return time;
  return `${then.toLocaleDateString("en-GB", { timeZone, day: "numeric", month: "short" })}, ${time}`;
}

export function ambientStatus(d: AmbientDeviceState, now: Date, timeZone = "UTC"): AmbientStatus {
  const stale = now.getTime() - d.lastPingAt.getTime() > AMBIENT_STALE_MS;
  const line = stale
    ? `Not heard from ${d.name || "this computer"} since ${clockTime(d.lastPingAt, now, timeZone)}`
    : d.lastBundleAt
      ? `Sending to your Black Box · last capture ${ago(d.lastBundleAt, now)}`
      : "No captures yet";
  const brief = d.lastError ? d.lastError.replace(/\s+/g, " ").trim().slice(0, 120) : "";
  const problem = d.errors > 0 ? `${d.errors} ${d.errors === 1 ? "error" : "errors"} on the last sweep${brief ? `: ${brief}` : ""}` : null;
  return { tone: stale || d.errors > 0 ? "attention" : "good", line, problem };
}
