import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { claimRun, failRun, finishRun, getRunStatus, progressReporter, updateSummary } from "@/server/run-status";
import { resetDb } from "./helpers";

beforeEach(resetDb);

describe("update progress", () => {
  it("lets only one update run at a time", async () => {
    const claims = await Promise.all([claimRun(null), claimRun(null), claimRun(null)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect((await getRunStatus()).state).toBe("running");
  });

  it("reports progress, then finishes and allows the next run", async () => {
    expect(await claimRun(null)).toBe(true);
    await progressReporter()("Reading sources", 0.3, "#general");
    expect(await getRunStatus()).toMatchObject({ state: "running", phase: "Reading sources", progress: 0.3, message: "#general" });
    await finishRun({ ok: true }, "2 new updates");
    expect(await getRunStatus()).toMatchObject({ state: "done", progress: 1, message: "2 new updates" });
    expect(await claimRun(null)).toBe(true);
    await failRun(new Error("boom"));
    expect((await getRunStatus()).state).toBe("failed");
  });

  it("takes over a run that stopped reporting", async () => {
    expect(await claimRun(null)).toBe(true);
    await db.$executeRaw`UPDATE "RunStatus" SET "updatedAt" = ${new Date(Date.now() - 3600_000)}`;
    expect((await getRunStatus()).state).toBe("failed");
    expect(await claimRun(null)).toBe(true);
  });
});

describe("update summary", () => {
  it("separates what reached the feed from what waits for review", () => {
    expect(updateSummary({ posted: 0, waiting: 0 })).toBe("Up to date. Nothing new worth sharing.");
    expect(updateSummary({ posted: 1, waiting: 0 })).toBe("1 new post");
    expect(updateSummary({ posted: 2, waiting: 3 })).toBe("2 new posts · 3 waiting for review");
    expect(updateSummary({ posted: 0, waiting: 5 })).toBe("5 stories waiting for review");
    expect(updateSummary({ posted: 0, waiting: 1 })).toBe("1 story waiting for review");
  });
});
