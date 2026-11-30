import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { runInWorkspace } from "@/lib/tenant";
import { connectors, syncAllSources } from "@/server/connectors";
import type { Connector } from "@/server/connectors/types";
import { suggestCredit } from "@/server/credits";
import { listNotifications, unreadNotificationCount } from "@/server/notifications";
import { makeSource, makeUser, makeWorkspace, resetDb } from "./helpers";

const session = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/server/session", () => ({
  requireUserForAction: async () => {
    if (!session.user) throw new Error("Sign in required");
    return session.user;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
const { addSourceAction } = await import("@/app/(app)/settings/actions");

const saved = { ...connectors };

beforeEach(async () => {
  await resetDb();
  session.user = null;
});
afterEach(() => {
  Object.assign(connectors, saved);
});

/** A GitHub connector that records which sources it was asked to read, without calling GitHub. */
function fakeGithub() {
  const read: string[] = [];
  const fake: Connector = {
    ...saved.GITHUB!,
    configured: () => true,
    async sync(source) {
      read.push(source.id);
      return { events: [], cursor: {} };
    },
  };
  connectors.GITHUB = fake;
  return read;
}

describe("the server's own tokens belong to the environment-configured workspace", () => {
  it("an administrator of another workspace can't add a source read with them", async () => {
    const other = await makeWorkspace("acme");
    await runInWorkspace(other.id, async () => {
      session.user = await makeUser({ email: "dana@acme.test", role: "ADMIN" });
      const res = await addSourceAction({ provider: "GITHUB", externalId: "operator/private-repo", visibility: "COMPANY" });
      expect(res).toMatchObject({ ok: false });
      expect(await db.source.count()).toBe(0);
    });
  });

  it("the environment workspace's administrator still can", async () => {
    session.user = await makeUser({ role: "ADMIN" });
    const res = await addSourceAction({ provider: "GITHUB", externalId: "operator/repo", visibility: "COMPANY" });
    expect(res).toMatchObject({ ok: true });
    expect(await db.source.count()).toBe(1);
  });

  it("a scheduled sync never reads such a source for another workspace", async () => {
    const read = fakeGithub();
    const ours = await makeSource({ provider: "GITHUB" });
    const other = await makeWorkspace("acme");
    const theirs = await runInWorkspace(other.id, async () => {
      const s = await makeSource({ provider: "GITHUB" });
      await syncAllSources();
      return s;
    });
    await syncAllSources();
    expect(read).toEqual([ours.id]);
    expect(read).not.toContain(theirs.id);
  });
});

describe("credit requests for administrators", () => {
  it("only reach administrators of the post's own workspace", async () => {
    const other = await makeWorkspace("acme");
    await runInWorkspace(other.id, async () => {
      const [reader, dana] = [await makeUser({ email: "r@acme.test" }), await makeUser({ email: "d@acme.test" })];
      const post = await db.post.create({ data: { origin: "system", sourceLabel: "GitHub", headline: "Acme's secret launch", summary: "s", body: "" } });
      expect(await suggestCredit(reader.id, post.id, dana.id)).toBe("suggested");
    });
    const admin = await makeUser({ role: "ADMIN" });
    expect((await listNotifications(admin.id)).items).toEqual([]);
    expect(await unreadNotificationCount(admin.id)).toBe(0);

    const acmeAdmin = await runInWorkspace(other.id, () => makeUser({ email: "admin@acme.test", role: "ADMIN" }));
    const theirs = await runInWorkspace(other.id, () => listNotifications(acmeAdmin.id));
    expect(theirs.items).toMatchObject([{ kind: "credit_request" }]);
  });
});
