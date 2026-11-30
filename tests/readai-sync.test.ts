import { beforeEach, expect, it } from "vitest";
import { db } from "@/lib/db";
import { syncAllSources } from "@/server/connectors";
import { makeSource, makeUser, resetDb } from "./helpers";

beforeEach(resetDb);

it("leaves a Read.ai connection unsynced until a meeting actually arrives", async () => {
  const me = await makeUser();
  const source = await makeSource({ provider: "READAI", ownerId: me.id });
  await syncAllSources();
  const connection = await db.connection.findUniqueOrThrow({ where: { id: source.connectionId } });
  expect(connection.lastSyncedAt).toBeNull();
});
