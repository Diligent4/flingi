import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { encryptSecret } from "@/lib/crypto";
import { runInWorkspace } from "@/lib/tenant";
import { connectors } from "@/server/connectors";
import type { Connector, ReadWindow } from "@/server/connectors/types";
import { gmailConnector } from "@/server/connectors/gmail";
import { slackConnector } from "@/server/connectors/slack";
import { issueKind, type LinearIssue } from "@/server/connectors/linear";
import { jiraKind, type JiraIssue } from "@/server/connectors/jira";
import { BACKFILL_NOTE, ingestEvents } from "@/server/pipeline/ingest";
import { backfillStatus, cancelBackfill, dayWindow, planBackfill, processBackfills, readUpTo, startBackfill, windowEndFor } from "@/server/backfill";
import type { NormalizedEvent } from "@/server/pipeline/types";
import type { Provider } from "@/generated/prisma/client";
import { makeSource, makeUser, makeWorkspace, resetDb } from "./helpers";

const session = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/server/session", () => ({
  requireUserForAction: async () => {
    if (!session.user) throw new Error("Sign in required");
    return session.user;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
const { startBackfillAction } = await import("@/app/(app)/settings/actions");

const DAY = 24 * 3600 * 1000;
const saved = { ...connectors };

beforeEach(async () => {
  await resetDb();
  process.env.TOKEN_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
  session.user = null;
});
afterEach(() => {
  Object.assign(connectors, saved);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** A connector that serves records from a list, by occurredAt, and remembers each window it was asked for. */
function fakeConnector(provider: Provider, records: NormalizedEvent[], opts: { delayMs?: number; push?: boolean } = {}) {
  const windows: Array<{ sourceId: string; since: string; until: string }> = [];
  const sync = vi.fn(async () => ({ events: [], cursor: {} }));
  const c: Connector = {
    provider,
    requirements: [],
    configured: () => true,
    sync,
    ...(opts.push
      ? {}
      : {
          async readWindow(source, w: ReadWindow) {
            windows.push({ sourceId: source.id, since: w.since.toISOString(), until: w.until.toISOString() });
            if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
            return { events: records.filter((e) => e.occurredAt >= w.since && e.occurredAt < w.until) };
          },
        }),
  };
  connectors[provider] = c;
  return { windows, sync };
}

function record(provider: Provider, externalId: string, occurredAt: Date, over: Partial<NormalizedEvent> = {}): NormalizedEvent {
  return { provider, externalId, kind: "test.record", occurredAt, title: externalId, body: `body of ${externalId}`, url: null, actors: [], entityRefs: [], ...over };
}

/** Someone with their Black Box on, sending to their own vault. */
async function keeper(over: Parameters<typeof makeUser>[0] = {}) {
  const u = await makeUser({ blackBoxGrantedAt: new Date(), ...over });
  await db.blackBoxArchive.create({ data: { userId: u.id, enabled: true, endpoint: "https://vault.example.com", tokenEnc: encryptSecret("t".repeat(40)) } });
  return u;
}

/** A source whose own syncs have read up to `upTo`. */
async function syncedSource(opts: Parameters<typeof makeSource>[0], upTo = new Date()) {
  const s = await makeSource(opts);
  return db.source.update({ where: { id: s.id }, data: { syncCursor: { since: upTo.getTime() } } });
}

const allDone = () => processBackfills({ deadline: Date.now() + 60_000, unitMs: 5_000 });

describe("windows and cursors", () => {
  it("reads how far each kind of cursor got", () => {
    expect(readUpTo(null)).toBeNull();
    expect(readUpTo({})).toBeNull();
    expect(readUpTo({ since: "2026-11-20T10:00:00.000Z" })?.toISOString()).toBe("2026-11-20T10:00:00.000Z");
    expect(readUpTo({ since: Date.UTC(2026, 10, 20, 10) })?.toISOString()).toBe("2026-11-20T10:00:00.000Z");
    expect(readUpTo({ after: Date.UTC(2026, 10, 20, 10) / 1000 })?.toISOString()).toBe("2026-11-20T10:00:00.000Z");
    expect(readUpTo({ lastRun: "2026-11-20T10:00:00.000Z", conversations: 4 })?.toISOString()).toBe("2026-11-20T10:00:00.000Z");
  });

  it("days are whole UTC days, newest (today) first", () => {
    const end = windowEndFor(new Date("2026-11-23T09:30:00Z"));
    expect(end.toISOString()).toBe("2026-11-24T00:00:00.000Z");
    expect(dayWindow({ windowEnd: end }, 0)).toEqual({ since: new Date("2026-11-23T00:00:00Z"), until: new Date("2026-11-24T00:00:00Z") });
    expect(dayWindow({ windowEnd: end }, 13)).toEqual({ since: new Date("2026-11-10T00:00:00Z"), until: new Date("2026-11-11T00:00:00Z") });
  });

  it("Linear and Jira selection rules take an upper bound", () => {
    const since = Date.parse("2026-11-01T00:00:00Z");
    const until = Date.parse("2026-11-02T00:00:00Z");
    const issue = (completedAt: string) =>
      ({ id: "i", identifier: "ENG-1", title: "t", url: "u", priority: 1, createdAt: "2026-10-01T00:00:00Z", completedAt, state: { name: "Done", type: "completed" } }) as LinearIssue;
    expect(issueKind(issue("2026-11-01T12:00:00Z"), since, [], until)).toBe("linear.issue_completed");
    expect(issueKind(issue("2026-11-02T12:00:00Z"), since, [], until)).toBeNull();
    expect(issueKind(issue("2026-11-02T12:00:00Z"), since, [])).toBe("linear.issue_completed");
    const jira = (resolutiondate: string) =>
      ({ id: "1", key: "ENG-1", fields: { summary: "s", created: "2026-10-01T00:00:00Z", resolutiondate, status: { name: "Done", statusCategory: { key: "done" } }, issuetype: { name: "Epic", hierarchyLevel: 1 } } }) as JiraIssue;
    expect(jiraKind(jira("2026-11-01T12:00:00Z"), since, [], until)).toBe("jira.epic_done");
    expect(jiraKind(jira("2026-11-02T12:00:00Z"), since, [], until)).toBeNull();
  });
});

describe("starting a backfill", () => {
  it("needs the person's Black Box on", async () => {
    const ana = await makeUser({ blackBoxGrantedAt: new Date() });
    await syncedSource({ provider: "GMAIL", ownerId: ana.id });
    fakeConnector("GMAIL", []);
    await expect(startBackfill(ana, { days: 14, includeCompany: false })).rejects.toThrow("Switch your Black Box on first");
  });

  it("reads the person's own Black Box sources, and lists push-only ones as can't be filled in", async () => {
    const ana = await keeper();
    const gmail = await syncedSource({ provider: "GMAIL", ownerId: ana.id });
    const readai = await syncedSource({ provider: "READAI", ownerId: ana.id });
    const fresh = await makeSource({ provider: "GCAL", ownerId: ana.id }); // never synced
    const off = await syncedSource({ provider: "SLACK", ownerId: ana.id });
    await db.source.update({ where: { id: off.id }, data: { blackBox: false } });
    await syncedSource({ provider: "GITHUB" }); // company
    fakeConnector("GMAIL", []);
    fakeConnector("GCAL", []);
    fakeConnector("SLACK", []);
    fakeConnector("GITHUB", []);
    connectors.READAI = saved.READAI; // the real one: push-only

    const plan = await planBackfill(ana, false);
    expect(plan.sourceIds).toEqual([gmail.id]);
    expect(plan.skipped).toEqual(
      expect.arrayContaining([
        { name: readai.name, reason: "can't be filled in: it sends records as they happen" },
        { name: fresh.name, reason: "not read yet" },
      ]),
    );
    expect(plan.skipped).toHaveLength(2);

    const res = await startBackfill(ana, { days: 14, includeCompany: false });
    expect(res.started).toBe(true);
    expect(await backfillStatus(ana.id)).toMatchObject({ status: "running", days: 14, daysDone: 0 });
    expect(await db.auditEvent.count({ where: { actorId: ana.id, action: "blackbox.backfill.started" } })).toBe(1);
  });

  it("company sources only for administrators", async () => {
    const admin = await keeper({ role: "ADMIN" });
    const member = await keeper();
    const repo = await syncedSource({ provider: "GITHUB" });
    fakeConnector("GITHUB", []);
    await expect(startBackfill(member, { days: 7, includeCompany: true })).rejects.toThrow("Only administrators");
    expect((await planBackfill(member, true)).sourceIds).toEqual([]);
    expect((await planBackfill(admin, false)).sourceIds).toEqual([]);
    expect((await planBackfill(admin, true)).sourceIds).toEqual([repo.id]);

    // Through Settings too: a member asking for company sources is refused.
    session.user = member;
    const refused = await startBackfillAction(7, true);
    expect(refused.ok).toBe(false);
  });

  it("one at a time per person; days are capped at 30", async () => {
    const ana = await keeper();
    await syncedSource({ provider: "GMAIL", ownerId: ana.id });
    fakeConnector("GMAIL", []);
    await startBackfill(ana, { days: 90, includeCompany: false });
    expect((await backfillStatus(ana.id))?.days).toBe(30);
    await expect(startBackfill(ana, { days: 14, includeCompany: false })).rejects.toThrow("Already filling in");
    expect(await cancelBackfill(ana.id)).toBe(true);
    await startBackfill(ana, { days: 3, includeCompany: false });
    expect(await backfillStatus(ana.id)).toMatchObject({ status: "running", days: 3 });
  });
});

describe("running a backfill", () => {
  it("never enters the story pipeline, leaves records Flingi has alone, and doesn't move cursors", async () => {
    const ana = await keeper();
    const upTo = new Date();
    const gmail = await syncedSource({ provider: "GMAIL", ownerId: ana.id }, upTo);
    const before = await db.source.findUniqueOrThrow({ where: { id: gmail.id }, include: { connection: true } });
    const old = new Date(Date.now() - 5 * DAY);

    // Flingi already has two of these: one turned into a story, one waiting for the pipeline.
    const known = record("GMAIL", "gmail:known", old);
    await ingestEvents(gmail, [known]);
    await db.sourceEvent.updateMany({ where: { externalId: "gmail:known" }, data: { status: "CLUSTERED" } });
    const waiting = record("GMAIL", "gmail:waiting", old);
    await ingestEvents(gmail, [waiting]);
    const queuedBefore = await db.vaultDelivery.count();

    const { sync } = fakeConnector("GMAIL", [
      record("GMAIL", "gmail:new", old),
      { ...known, body: "the thread grew since" },
      { ...waiting, body: "changed too" },
    ]);
    await startBackfill(ana, { days: 14, includeCompany: false });
    const report = await allDone();
    expect(report.finished).toBe(1);

    const rows = Object.fromEntries((await db.sourceEvent.findMany()).map((r) => [r.externalId, r]));
    expect(rows["gmail:new"]).toMatchObject({ status: "IGNORED", relevanceNote: BACKFILL_NOTE });
    expect(rows["gmail:known"]).toMatchObject({ status: "CLUSTERED", body: "body of gmail:known" });
    expect(rows["gmail:waiting"]).toMatchObject({ status: "PENDING", body: "body of gmail:waiting" });
    // The vault still gets each copy it doesn't have: the new record and the two changed ones.
    expect(await db.vaultDelivery.count()).toBe(queuedBefore + 3);
    expect(await db.suggestion.count()).toBe(0);
    expect(await db.publishJob.count()).toBe(0);

    const after = await db.source.findUniqueOrThrow({ where: { id: gmail.id }, include: { connection: true } });
    expect(after.syncCursor).toEqual(before.syncCursor);
    expect(after.connection.lastSyncedAt).toEqual(before.connection.lastSyncedAt);
    expect(after.connection.lastError).toBeNull();
    expect(sync).not.toHaveBeenCalled();
    expect(await backfillStatus(ana.id)).toMatchObject({ status: "done", daysDone: 14, records: 3 });

    // Running it again sends nothing twice.
    await startBackfill(ana, { days: 14, includeCompany: false });
    await allDone();
    expect(await db.vaultDelivery.count()).toBe(queuedBefore + 3);
  });

  it("a later read that finds a backfilled record changed keeps it settled", async () => {
    const ana = await keeper();
    const gmail = await syncedSource({ provider: "GMAIL", ownerId: ana.id });
    const r = record("GMAIL", "gmail:old", new Date(Date.now() - 3 * DAY));
    await ingestEvents(gmail, [r], { backfill: true });
    await ingestEvents(gmail, [{ ...r, body: "more" }]);
    expect(await db.sourceEvent.findFirstOrThrow({ where: { externalId: "gmail:old" } })).toMatchObject({ status: "IGNORED", relevanceNote: BACKFILL_NOTE, body: "more" });
  });

  it("goes a day at a time, newest first, and reads each source only up to an hour before its last sync", async () => {
    const ana = await keeper();
    const upTo = new Date(Date.now() - 6 * 3600 * 1000);
    const gmail = await syncedSource({ provider: "GMAIL", ownerId: ana.id }, upTo);
    const cal = await syncedSource({ provider: "GCAL", ownerId: ana.id }, upTo);
    const recent = record("GMAIL", "gmail:after-its-sync", new Date(upTo.getTime() - 30 * 60_000));
    const gm = fakeConnector("GMAIL", [recent, record("GMAIL", "gmail:yesterday", new Date(Date.now() - DAY))]);
    const gc = fakeConnector("GCAL", []);
    await startBackfill(ana, { days: 3, includeCompany: false });
    await allDone();

    const end = windowEndFor(new Date()).getTime();
    const limit = new Date(upTo.getTime() - 3600_000).toISOString();
    const expected = (i: number) => ({ since: new Date(end - (i + 1) * DAY).toISOString(), until: new Date(Math.min(end - i * DAY, upTo.getTime() - 3600_000)).toISOString() });
    // Each source once per day, in day order; today's window stops before the source's own last sync.
    const days = [0, 1, 2].map(expected).filter((w) => w.until > w.since);
    expect(gm.windows.map(({ since, until }) => ({ since, until }))).toEqual(days);
    expect(gc.windows.map(({ since, until }) => ({ since, until }))).toEqual(days);
    expect(gm.windows.every((w) => w.sourceId === gmail.id) && gc.windows.every((w) => w.sourceId === cal.id)).toBe(true);
    expect(gm.windows.every((w) => w.until <= limit)).toBe(true);
    // A record newer than that is left for the source's own next sync, to become a story as usual.
    expect(await db.sourceEvent.count({ where: { externalId: "gmail:after-its-sync" } })).toBe(0);
    expect(await db.sourceEvent.count({ where: { externalId: "gmail:yesterday" } })).toBe(1);
  });

  it("stops at the deadline and carries on from the next (day, source) next time", async () => {
    const ana = await keeper();
    await syncedSource({ provider: "GMAIL", ownerId: ana.id });
    await syncedSource({ provider: "GCAL", ownerId: ana.id });
    const gm = fakeConnector("GMAIL", [], { delayMs: 40 });
    const gc = fakeConnector("GCAL", [], { delayMs: 40 });
    await startBackfill(ana, { days: 2, includeCompany: false });

    // Room for one 50 ms piece: the second wouldn't fit before the deadline.
    const first = await processBackfills({ deadline: Date.now() + 70, unitMs: 50 });
    expect(first.units).toBe(1);
    expect(await backfillStatus(ana.id)).toMatchObject({ status: "running", daysDone: 0 });
    const job = await db.blackBoxBackfill.findUniqueOrThrow({ where: { userId: ana.id } });
    expect(job.doneSourceIds).toHaveLength(1);
    expect(job.leaseUntil).toBeNull();

    expect((await processBackfills({ deadline: Date.now() + 1_000, unitMs: 5_000 })).units).toBe(0);
    await allDone();
    expect(await backfillStatus(ana.id)).toMatchObject({ status: "done", daysDone: 2 });
    // Every (day, source) exactly once.
    expect(gm.windows.length + gc.windows.length).toBe(4);
    expect(new Set([...gm.windows, ...gc.windows].map((w) => `${w.sourceId}:${w.since}`)).size).toBe(4);
  });

  it("a read that takes too long counts as failed, stores nothing, and the job moves on", async () => {
    const ana = await keeper();
    await syncedSource({ provider: "GMAIL", ownerId: ana.id });
    fakeConnector("GMAIL", [record("GMAIL", "gmail:slow", new Date(Date.now() - 2 * DAY))], { delayMs: 200 });
    await startBackfill(ana, { days: 3, includeCompany: false });
    await processBackfills({ deadline: Date.now() + 10_000, unitMs: 50 });
    expect(await backfillStatus(ana.id)).toMatchObject({ status: "done", daysDone: 3, failed: 3, records: 0 });
    expect((await backfillStatus(ana.id))?.lastError).toContain("took longer than");
    await new Promise((r) => setTimeout(r, 250));
    expect(await db.sourceEvent.count()).toBe(0);
  });

  it("an invocation still busy with a cancelled run never writes into the person's next run", async () => {
    const ana = await keeper();
    await syncedSource({ provider: "GMAIL", ownerId: ana.id });
    let restart: (() => Promise<void>) | null = null;
    const gm = fakeConnector("GMAIL", []);
    const read = connectors.GMAIL!.readWindow!;
    connectors.GMAIL!.readWindow = async (source, w) => {
      // While the first piece of the first run is being read, the person cancels and starts again.
      if (restart) {
        const r = restart;
        restart = null;
        await r();
      }
      return read(source, w);
    };
    await startBackfill(ana, { days: 5, includeCompany: false });
    restart = async () => {
      await cancelBackfill(ana.id);
      await startBackfill(ana, { days: 2, includeCompany: false });
    };
    const first = await processBackfills({ deadline: Date.now() + 60_000, unitMs: 5_000 });
    expect(first.units).toBe(1);
    // The new run is untouched by the old invocation: no days done, nothing marked, no lease left behind.
    const job = await db.blackBoxBackfill.findUniqueOrThrow({ where: { userId: ana.id } });
    expect(job).toMatchObject({ status: "running", days: 2, daysDone: 0, doneSourceIds: [], records: 0, leaseUntil: null });
    await allDone();
    expect(await backfillStatus(ana.id)).toMatchObject({ status: "done", days: 2, daysDone: 2 });
    expect(gm.windows).toHaveLength(3);
  });

  it("a job another invocation holds isn't picked up twice", async () => {
    const ana = await keeper();
    await syncedSource({ provider: "GMAIL", ownerId: ana.id });
    fakeConnector("GMAIL", []);
    await startBackfill(ana, { days: 1, includeCompany: false });
    await db.blackBoxBackfill.update({ where: { userId: ana.id }, data: { leaseUntil: new Date(Date.now() + 60_000) } });
    expect((await allDone()).units).toBe(0);
  });

  it("cancelling stops it; switching the Black Box off stops it", async () => {
    const ana = await keeper();
    await syncedSource({ provider: "GMAIL", ownerId: ana.id });
    fakeConnector("GMAIL", []);
    await startBackfill(ana, { days: 5, includeCompany: false });
    await cancelBackfill(ana.id);
    expect((await allDone()).units).toBe(0);
    expect(await backfillStatus(ana.id)).toMatchObject({ status: "cancelled", daysDone: 0 });

    await startBackfill(ana, { days: 5, includeCompany: false });
    await db.blackBoxArchive.update({ where: { userId: ana.id }, data: { enabled: false } });
    expect((await allDone()).units).toBe(0);
    expect(await backfillStatus(ana.id)).toMatchObject({ status: "stopped" });
  });

  it("a company source sends to every opted-in vault by the usual rules; a personal one only to its owner", async () => {
    const admin = await keeper({ role: "ADMIN" });
    const ben = await keeper();
    const cara = await keeper();
    await db.blackBoxArchive.update({ where: { userId: cara.id }, data: { includeTeam: false } });
    await db.providerIdentity.create({ data: { provider: "GITHUB", externalId: "ben-gh", userId: ben.id } });
    await db.providerIdentity.create({ data: { provider: "GITHUB", externalId: "cara-gh", userId: cara.id } });
    await syncedSource({ provider: "GITHUB" });
    await syncedSource({ provider: "GMAIL", ownerId: admin.id });
    const when = new Date(Date.now() - 2 * DAY);
    fakeConnector("GITHUB", [
      record("GITHUB", "github:pr/1", when, {
        actors: [
          { provider: "GITHUB", externalId: "ben-gh" },
          { provider: "GITHUB", externalId: "cara-gh" },
        ],
      }),
    ]);
    fakeConnector("GMAIL", [record("GMAIL", "gmail:admin", when)]);
    await startBackfill(admin, { days: 3, includeCompany: true });
    await allDone();
    const to = async (externalId: string) =>
      (await db.vaultDelivery.findMany({ where: { sourceRef: { endsWith: externalId } }, select: { userId: true } })).map((d) => d.userId).sort();
    // Ben takes part and keeps company records he's in; Cara keeps only her own.
    expect(await to("github:pr/1")).toEqual([ben.id]);
    expect(await to("gmail:admin")).toEqual([admin.id]);
    expect(await db.sourceEvent.findFirstOrThrow({ where: { externalId: "github:pr/1" } })).toMatchObject({ status: "IGNORED" });
  });

  it("only works on its own workspace's jobs", async () => {
    const other = await makeWorkspace("othercorp");
    await runInWorkspace(other.id, async () => {
      const theirs = await makeUser({ email: "x@othercorp.test", role: "ADMIN" });
      await db.blackBoxArchive.create({ data: { userId: theirs.id, enabled: true, endpoint: "https://v.example.com", tokenEnc: encryptSecret("t".repeat(40)) } });
      await db.blackBoxBackfill.create({ data: { userId: theirs.id, status: "running", days: 1, windowEnd: windowEndFor(new Date()), sourceIds: [] } });
    });
    expect((await allDone()).finished).toBe(0);
    await runInWorkspace(other.id, async () => {
      expect((await allDone()).finished).toBe(1);
    });
  });
});

describe("connector windows", () => {
  it("Gmail asks for threads between the window's two times, and leaves the cursor alone", async () => {
    const ana = await makeUser();
    const s = await makeSource({ provider: "GMAIL", ownerId: ana.id });
    await db.connection.update({ where: { id: s.connectionId }, data: { accessTokenEnc: encryptSecret("access"), tokenExpiresAt: new Date(Date.now() + 3600_000) } });
    vi.stubEnv("GMAIL_CLIENT_ID", "x");
    vi.stubEnv("GMAIL_CLIENT_SECRET", "y");
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url);
        return new Response(JSON.stringify({ threads: [] }));
      }),
    );
    const source = await db.source.findUniqueOrThrow({ where: { id: s.id }, include: { connection: true } });
    const res = await gmailConnector.readWindow!(source, { since: new Date("2026-11-10T00:00:00Z"), until: new Date("2026-11-11T00:00:00Z") });
    expect(res.events).toEqual([]);
    const q = new URL(urls[0]).searchParams.get("q")!;
    expect(q).toContain(`after:${Date.UTC(2026, 10, 10) / 1000}`);
    expect(q).toContain(`before:${Date.UTC(2026, 10, 11) / 1000}`);
    expect(q).toContain("-in:spam");
  });

  it("Slack channels read threads started inside the window", async () => {
    vi.stubEnv("SLACK_BOT_TOKEN", "xoxb-test");
    const s = await makeSource({ provider: "SLACK", externalId: "C123" });
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url);
        return new Response(JSON.stringify({ ok: true, messages: [] }));
      }),
    );
    const source = await db.source.findUniqueOrThrow({ where: { id: s.id }, include: { connection: true } });
    await slackConnector.readWindow!(source, { since: new Date("2026-11-10T00:00:00Z"), until: new Date("2026-11-11T00:00:00Z") });
    const p = new URL(urls[0]).searchParams;
    expect(p.get("oldest")).toBe(String(Date.UTC(2026, 10, 10) / 1000));
    expect(p.get("latest")).toBe(String(Date.UTC(2026, 10, 11) / 1000));
  });

  it("Read.ai is push-only: it has no window to read", () => {
    expect(saved.READAI?.readWindow).toBeUndefined();
    expect(typeof saved.GITHUB?.readWindow).toBe("function");
    for (const p of ["GMAIL", "GCAL", "SLACK", "HUBSPOT", "LINEAR", "JIRA"] as const) expect(typeof saved[p]?.readWindow).toBe("function");
  });
});

