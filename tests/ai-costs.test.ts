import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { collapseQuietWeeks, costSummary, recordUsage, type CostWeek } from "@/server/ai-costs";
import { estimateCostUsd, modelCostUsd } from "@/server/ai/anthropic";
import { resetDb } from "./helpers";

beforeEach(resetDb);

const u = (input: number, output: number, cacheRead = 0, cacheWrite = 0, calls = 1) => ({ input, output, cacheRead, cacheWrite, calls });

describe("AI cost estimates", () => {
  it("prices each model's input, output and cache", () => {
    expect(modelCostUsd("claude-opus-5-5", u(1_000_000, 0))).toBeCloseTo(4);
    expect(modelCostUsd("claude-opus-5-5", u(0, 1_000_000))).toBeCloseTo(20);
    expect(modelCostUsd("claude-opus-5-5", u(0, 0, 1_000_000))).toBeCloseTo(0.2);
    expect(modelCostUsd("claude-opus-5-5", u(0, 0, 0, 1_000_000))).toBeCloseTo(5);
    expect(modelCostUsd("claude-sonnet-5-5", u(1_000_000, 1_000_000, 1_000_000))).toBeCloseTo(12.1);
    expect(modelCostUsd("claude-haiku-5-5", u(1_000_000, 1_000_000))).toBeCloseTo(0.6);
    // Unknown models are priced as Opus, so estimates err high.
    expect(modelCostUsd("claude-something-new", u(1_000_000, 0))).toBeCloseTo(4);
    expect(estimateCostUsd({ "claude-opus-5-5": u(100_000, 10_000), "claude-haiku-5-5": u(1_000_000, 0) })).toBe(0.7);
  });
});

describe("AI cost tracking", () => {
  it("records each run per model and adds it up by month, week, model and kind", async () => {
    await recordUsage("update", { "claude-opus-5-5": u(100_000, 10_000), "claude-haiku-5-5": u(1_000_000, 100_000, 0, 0, 20) });
    await recordUsage("update", { "claude-opus-5-5": u(100_000, 10_000) });
    await recordUsage("compose", { "claude-opus-5-5": u(50_000, 5_000) }, "user-1");
    await recordUsage("update", {}); // nothing spent: nothing recorded

    expect(await db.aiUsage.count()).toBe(4);
    const s = await costSummary();
    // 2 x 0.6 (opus) + 0.15 (haiku) + 0.3 (compose)
    expect(s.totalUsd).toBeCloseTo(1.65);
    expect(s.thisMonthUsd).toBeCloseTo(1.65);
    // Recording began this week, so earlier weeks aren't shown as $0.
    expect(s.weeks).toHaveLength(1);
    expect(s.weeks[0]).toMatchObject({ update: 1.35, compose: 0.3 });
    // Each run and draft, most recent first, with its models most expensive first.
    expect(s.recent.map((e) => [e.kind, e.usd])).toEqual([
      ["compose", 0.3],
      ["update", 0.6],
      ["update", 0.75],
    ]);
    expect(s.recent[2].models.map((m) => [m.model, m.usd, m.calls])).toEqual([
      ["claude-opus-5-5", 0.6, 1],
      ["claude-haiku-5-5", 0.15, 20],
    ]);
    expect(s.byModel.map((m) => m.model)).toEqual(["claude-opus-5-5", "claude-haiku-5-5"]);
    expect(s.updates).toEqual({ count: 2, averageUsd: 0.68 });
    expect(s.compose).toEqual({ count: 1, averageUsd: 0.3 });
  });

  it("shows weeks back to when recording began, up to the lookback", async () => {
    const day = 24 * 3600 * 1000;
    const now = new Date("2026-11-25T12:00:00Z"); // a Wednesday
    await db.aiUsage.create({ data: { kind: "update", model: "claude-opus-5-5", calls: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, estimatedUsd: 1, createdAt: new Date(now.getTime() - 15 * day) } });
    const s = await costSummary(now);
    expect(s.weeks.map((w) => w.start.slice(0, 10))).toEqual(["2026-11-23", "2026-11-16", "2026-11-09"]);
    expect(s.weeks.map((w) => w.usd)).toEqual([0, 0, 1]);
    expect((await costSummary(now, 2)).weeks).toHaveLength(2);
  });

  it("is empty before anything is recorded", async () => {
    expect(await costSummary()).toMatchObject({ since: null, totalUsd: 0 });
  });
});

describe("quiet weeks", () => {
  const w = (start: string, usd: number): CostWeek => ({ start, usd, update: usd, compose: 0 });

  it("folds two or more $0 weeks in a row and keeps a lone one", () => {
    const rows = collapseQuietWeeks([w("w8", 0), w("w7", 2), w("w6", 0), w("w5", 1), w("w4", 0), w("w3", 0), w("w2", 0), w("w1", 3)]);
    expect(rows.map((r) => (r.type === "quiet" ? `quiet ${r.weeks} ${r.from}-${r.to}` : r.start))).toEqual(["w8", "w7", "w6", "w5", "quiet 3 w2-w4", "w1"]);
  });

  it("folds a quiet stretch at either end", () => {
    const rows = collapseQuietWeeks([w("w4", 0), w("w3", 0), w("w2", 5), w("w1", 0), w("w0", 0)]);
    expect(rows.map((r) => r.type)).toEqual(["quiet", "week", "quiet"]);
  });
});
