import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, rootDb } from "@/lib/db";
import { addComment } from "@/server/social";
import { listComments } from "@/server/feed";
import { hidePost } from "@/server/moderation";
import { ensureEnvWorkspace, forgetEnvWorkspace, workspaceForEmail } from "@/server/workspaces";
import { makeUser, resetDb } from "./helpers";

beforeEach(resetDb);
afterEach(() => vi.unstubAllEnvs());

describe("comments on a hidden post", () => {
  it("reach only its owner and administrators", async () => {
    const [author, reader, admin] = [await makeUser(), await makeUser(), await makeUser({ role: "ADMIN" })];
    const post = await db.post.create({ data: { origin: "manual", sourceLabel: "Test", headline: "h", summary: "s", body: "", authorId: author.id } });
    await addComment(reader.id, post.id, "Before it was hidden");
    await hidePost(admin.id, post.id);

    expect(await listComments(reader.id, post.id)).toEqual([]);
    expect(await listComments(author.id, post.id)).toHaveLength(1);
    expect(await listComments(admin.id, post.id)).toHaveLength(1);
  });
});

describe("ALLOWED_EMAIL_DOMAINS", () => {
  it("a domain taken off the list stops mapping to the workspace", async () => {
    vi.stubEnv("ALLOWED_EMAIL_DOMAINS", "pulse.test,old.test");
    forgetEnvWorkspace();
    await ensureEnvWorkspace();
    expect(await workspaceForEmail("a@old.test")).toBe("ws_test");

    vi.stubEnv("ALLOWED_EMAIL_DOMAINS", "pulse.test");
    forgetEnvWorkspace();
    expect(await workspaceForEmail("a@old.test")).toBeNull();
    expect(await workspaceForEmail("a@pulse.test")).toBe("ws_test");
  });

  it("is left alone when the setting is missing", async () => {
    vi.stubEnv("ALLOWED_EMAIL_DOMAINS", "");
    forgetEnvWorkspace();
    await ensureEnvWorkspace();
    expect(await rootDb.workspaceDomain.count({ where: { workspaceId: "ws_test" } })).toBe(1);
  });
});
