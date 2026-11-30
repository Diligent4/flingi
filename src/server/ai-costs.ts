import "server-only";
import { db } from "@/lib/db";
import type { ModelUsage } from "@/server/ai/model";
import { modelCostUsd } from "@/server/ai/anthropic";

export type UsageKind = "update" | "compose";

const EMPTY = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0 };

/**
 * Stores what a run or a drafted post spent, one row per model. Batch usage is added to the same
 * row and priced at the batch discount. Never throws: cost tracking mustn't break the work.
 */
export async function recordUsage(kind: UsageKind, usage: ModelUsage, userId: string | null = null, batchUsage: ModelUsage = {}) {
  const models = [...new Set([...Object.keys(usage), ...Object.keys(batchUsage)])];
  const rows = models
    .map((model) => {
      const direct = usage[model] ?? EMPTY;
      const batch = batchUsage[model] ?? EMPTY;
      const sum = {
        calls: direct.calls + batch.calls,
        input: direct.input + batch.input,
        output: direct.output + batch.output,
        cacheRead: direct.cacheRead + batch.cacheRead,
        cacheWrite: direct.cacheWrite + batch.cacheWrite,
      };
      return { model, sum, estimatedUsd: modelCostUsd(model, direct, batch) };
    })
    .filter((r) => r.sum.calls > 0);
  if (rows.length === 0) return;
  const createdAt = new Date(); // the same for every row of one run, which groups them back together
  try {
    await db.aiUsage.createMany({
      data: rows.map(({ model, sum, estimatedUsd }) => ({ kind, model, userId, createdAt, ...sum, estimatedUsd })),
    });
  } catch (err) {
    console.error("recordUsage", err);
  }
}

export interface CostSummary {
  since: string | null;
  totalUsd: number;
  thisMonthUsd: number;
  lastMonthUsd: number;
  /** Most recent first, back to the week recording began (at most the requested number of weeks). */
  weeks: CostWeek[];
  /** The latest updates and drafted posts, most recent first, each with what every model cost. */
  recent: CostEvent[];
  byModel: Array<{ model: string; usd: number; calls: number; input: number; output: number; cacheRead: number }>;
  updates: { count: number; averageUsd: number };
  compose: { count: number; averageUsd: number };
}

export interface CostWeek {
  start: string;
  usd: number;
  update: number;
  compose: number;
}

export interface CostEvent {
  at: string;
  kind: UsageKind;
  usd: number;
  /** Most expensive first. */
  models: Array<{ model: string; usd: number; calls: number }>;
}

/** A week row, or a stretch of two or more weeks in a row that cost nothing. */
export type WeekRow = ({ type: "week" } & CostWeek) | { type: "quiet"; weeks: number; from: string; to: string };

/**
 * Folds every run of two or more $0 weeks into one "quiet" row, so a long
 * stretch of nothing doesn't push the weeks that matter off the list. A
 * single quiet week between busy ones stays, as it reads better than a fold.
 * Takes and returns weeks most recent first; from/to are the earliest and
 * latest week starts in the fold.
 */
export function collapseQuietWeeks(weeks: CostWeek[]): WeekRow[] {
  const rows: WeekRow[] = [];
  let run: CostWeek[] = [];
  const flush = () => {
    if (run.length >= 2) rows.push({ type: "quiet", weeks: run.length, from: run[run.length - 1].start, to: run[0].start });
    else rows.push(...run.map((w) => ({ type: "week" as const, ...w })));
    run = [];
  };
  for (const w of weeks) {
    if (w.usd > 0) {
      flush();
      rows.push({ type: "week", ...w });
    } else run.push(w);
  }
  flush();
  return rows;
}

const DAY = 24 * 3600 * 1000;
const round = (n: number) => Math.round(n * 100) / 100;
/** Like round, but a sub-cent amount keeps enough precision to show it wasn't nothing. */
const roundSmall = (n: number) => (n > 0 && n < 0.01 ? Math.round(n * 10_000) / 10_000 : round(n));

/** Monday 00:00 UTC of the week containing d. */
function weekStart(d: Date) {
  const day = (d.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day));
}

/** What Claude has cost, from the usage Flingi recorded. */
export async function costSummary(now = new Date(), weeks = 8, recentCount = 8): Promise<CostSummary> {
  const rows = await db.aiUsage.findMany({ orderBy: { createdAt: "asc" } });
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const lastMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const sum = (rs: typeof rows) => rs.reduce((n, r) => n + r.estimatedUsd, 0);

  // Weeks before recording began weren't $0, they weren't measured: leave them out.
  const lookback = weekStart(new Date(now.getTime() - (weeks - 1) * 7 * DAY));
  const firstWeek = rows.length ? new Date(Math.max(lookback.getTime(), weekStart(rows[0].createdAt).getTime())) : lookback;
  const thisWeek = weekStart(now).getTime();
  const byWeek = new Map<number, { usd: number; update: number; compose: number }>();
  for (let t = firstWeek.getTime(); t <= thisWeek; t += 7 * DAY) byWeek.set(t, { usd: 0, update: 0, compose: 0 });
  for (const r of rows) {
    const w = byWeek.get(weekStart(r.createdAt).getTime());
    if (!w) continue;
    w.usd += r.estimatedUsd;
    w[r.kind === "compose" ? "compose" : "update"] += r.estimatedUsd;
  }

  const models = new Map<string, CostSummary["byModel"][number]>();
  for (const r of rows) {
    const m = models.get(r.model) ?? { model: r.model, usd: 0, calls: 0, input: 0, output: 0, cacheRead: 0 };
    m.usd += r.estimatedUsd;
    m.calls += r.calls;
    m.input += r.input + r.cacheWrite;
    m.output += r.output;
    m.cacheRead += r.cacheRead;
    models.set(r.model, m);
  }

  // A run or a draft records one row per model at the same moment: group them back into one.
  const events = new Map<string, CostEvent>();
  for (const r of rows) {
    const key = `${r.kind}:${r.createdAt.getTime()}:${r.userId ?? ""}`;
    const e = events.get(key) ?? { at: r.createdAt.toISOString(), kind: r.kind === "compose" ? "compose" : "update", usd: 0, models: [] };
    e.usd += r.estimatedUsd;
    e.models.push({ model: r.model, usd: r.estimatedUsd, calls: r.calls });
    events.set(key, e);
  }
  const perEvent = (kind: UsageKind) => {
    const list = [...events.values()].filter((e) => e.kind === kind);
    const total = list.reduce((n, e) => n + e.usd, 0);
    return { count: list.length, averageUsd: list.length ? round(total / list.length) : 0 };
  };
  const recent = [...events.values()]
    .reverse()
    .slice(0, recentCount)
    .map((e) => ({
      ...e,
      usd: round(e.usd),
      models: e.models.map((m) => ({ ...m, usd: roundSmall(m.usd) })).sort((a, b) => b.usd - a.usd),
    }));

  return {
    since: rows[0]?.createdAt.toISOString() ?? null,
    totalUsd: round(sum(rows)),
    thisMonthUsd: round(sum(rows.filter((r) => r.createdAt >= monthStart))),
    lastMonthUsd: round(sum(rows.filter((r) => r.createdAt >= lastMonthStart && r.createdAt < monthStart))),
    weeks: [...byWeek.entries()]
      .map(([start, w]) => ({ start: new Date(start).toISOString(), usd: round(w.usd), update: round(w.update), compose: round(w.compose) }))
      .reverse(),
    recent,
    byModel: [...models.values()].map((m) => ({ ...m, usd: roundSmall(m.usd) })).sort((a, b) => b.usd - a.usd),
    updates: perEvent("update"),
    compose: perEvent("compose"),
  };
}
