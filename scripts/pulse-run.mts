/**
 * Runs the scheduled Pulse pass locally: people, sources, sync, stories, publishing.
 *
 *   pnpm pulse:run              one pass, now
 *   pnpm pulse:run --every 3h   keep running on an interval (m or h), during the workday only
 *
 * The workday comes from FLINGI_WORKDAYS (default "sun-thu"), FLINGI_WORK_HOURS
 * (default "8-19") and FLINGI_TIMEZONE (default "Asia/Jerusalem").
 */
import "dotenv/config";
import { runAllWorkspaces } from "@/server/run";
import { db } from "@/lib/db";
import { setting } from "@/lib/setting";

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

function workdays(): Set<number> {
  const [from, to] = (setting("WORKDAYS") ?? "sun-thu").toLowerCase().split("-");
  const a = DAYS.indexOf(from);
  const b = DAYS.indexOf(to ?? from);
  if (a < 0 || b < 0) throw new Error('FLINGI_WORKDAYS should look like "sun-thu"');
  const set = new Set<number>();
  for (let d = a; ; d = (d + 1) % 7) {
    set.add(d);
    if (d === b) break;
  }
  return set;
}

function workHours(): [number, number] {
  const [a, b] = (setting("WORK_HOURS") ?? "8-19").split("-").map(Number);
  if (!Number.isFinite(a) || !Number.isFinite(b)) throw new Error('FLINGI_WORK_HOURS should look like "8-19"');
  return [a, b];
}

/** Day of week and hour in the team's timezone. */
function localNow(date = new Date()) {
  const tz = setting("TIMEZONE") ?? "Asia/Jerusalem";
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "numeric", hourCycle: "h23" }).formatToParts(date);
  const day = DAYS.indexOf((parts.find((p) => p.type === "weekday")?.value ?? "").toLowerCase().slice(0, 3));
  const hour = Number(parts.find((p) => p.type === "hour")?.value);
  return { day, hour, tz };
}

export function isWorkTime(date = new Date()) {
  const { day, hour } = localNow(date);
  const [start, end] = workHours();
  return workdays().has(day) && hour >= start && hour < end;
}

function parseInterval(arg: string | undefined) {
  const m = arg?.match(/^(\d+)(m|h)$/);
  if (!m) return null;
  return Number(m[1]) * (m[2] === "h" ? 3600_000 : 60_000);
}

async function once() {
  const started = new Date();
  console.log(`\n[${started.toISOString()}] Pulse run`);
  const reports = await runAllWorkspaces({ budgetMs: 30 * 60_000, log: (m) => console.log(`  ${m}`) });
  for (const r of reports) {
    const report = (r.result ?? {}) as Record<string, unknown>;
    console.log(`  ${r.workspace}: ${r.error ? `failed: ${r.error}` : `published ${JSON.stringify(report.published)}, done in ${report.seconds}s`}`);
  }
}

async function tick() {
  if (!isWorkTime()) {
    const { tz } = localNow();
    console.log(`[${new Date().toISOString()}] Outside the workday (${setting("WORKDAYS") ?? "sun-thu"}, ${setting("WORK_HOURS") ?? "8-19"} ${tz}); skipping.`);
    return;
  }
  await once();
}

async function main() {
  const i = process.argv.indexOf("--every");
  const interval = i >= 0 ? parseInterval(process.argv[i + 1]) : null;
  if (i >= 0 && !interval) throw new Error("Use --every 30m or --every 3h");
  if (!interval) {
    await once();
    return db.$disconnect();
  }
  console.log(`Running every ${process.argv[i + 1]} during the workday. Stop with Ctrl-C.`);
  await tick();
  setInterval(() => void tick().catch((err) => console.error(err)), interval);
}

main().catch(async (err) => {
  console.error(err);
  await db.$disconnect();
  process.exit(1);
});
