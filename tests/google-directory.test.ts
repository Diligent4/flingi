import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { encryptSecret } from "@/lib/crypto";
import { readState, signState } from "@/server/connectors/gmail";
import { directoryPhoto, directoryStatus, finishDirectoryConnect, holdsDirectoryGrant, syncDirectoryPhotos } from "@/server/google-directory";
import { syncSlackDirectory } from "@/server/directory";
import { runInWorkspace } from "@/lib/tenant";
import { disconnectDirectory } from "@/server/google-directory";
import { makeUser, makeWorkspace, resetDb } from "./helpers";

process.env.TOKEN_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");

const slack = "https://avatars.slack-edge.com/2024-01-01/ada_192.jpg";
const photo = (n: string) => `https://lh3.googleusercontent.com/a-/${n}=s100`;

beforeEach(async () => {
  await resetDb();
  process.env.GMAIL_CLIENT_ID = "client";
  process.env.GMAIL_CLIENT_SECRET = "secret";
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function connect(adminId: string) {
  await db.setting.create({
    data: { key: "google-directory", value: { refreshTokenEnc: encryptSecret("refresh"), email: "admin@pulse.test", connectedById: adminId, connectedAt: new Date().toISOString() } },
  });
}

/** Google's token endpoint and a directory of the given people. */
function stubGoogle(people: unknown[], calls: string[] = []) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.startsWith("https://oauth2.googleapis.com/token")) return Response.json({ access_token: "access", expires_in: 3600, scope: "" });
      if (url.startsWith("https://people.googleapis.com/v1/people:listDirectoryPeople")) return Response.json({ people });
      if (url.startsWith("https://slack.com/api/users.list"))
        return Response.json({ ok: true, members: [{ id: "U1", profile: { email: "ada@pulse.test", real_name: "Ada", is_custom_image: true, image_192: slack } }] });
      return new Response("unexpected", { status: 500 });
    }),
  );
  return calls;
}

describe("Google Workspace directory photos", () => {
  it("reads a person's real photo and ignores Google's placeholder", () => {
    expect(directoryPhoto({ emailAddresses: [{ value: "Ada@Pulse.test" }], photos: [{ url: photo("ada"), default: false, metadata: { primary: true } }] })).toEqual({
      emails: ["ada@pulse.test"],
      primary: "ada@pulse.test",
      photo: photo("ada"),
    });
    expect(directoryPhoto({ emailAddresses: [{ value: "bo@pulse.test" }], photos: [{ url: photo("silhouette"), default: true }] }).photo).toBeNull();
    expect(directoryPhoto({ emailAddresses: [{ value: "cy@pulse.test" }] }).photo).toBeNull();
  });

  it("does nothing until an administrator connects it", async () => {
    const calls = stubGoogle([]);
    expect(await syncDirectoryPhotos()).toBeNull();
    expect(calls).toEqual([]);
  });

  it("gives people their Workspace photo, over Slack, without adding anyone", async () => {
    const admin = await makeUser({ role: "ADMIN" });
    const ada = await makeUser({ email: "ada@pulse.test", avatarUrl: slack, avatarSource: "SLACK" });
    const bo = await makeUser({ email: "bo@pulse.test", avatarUrl: slack });
    const alias = await makeUser({ email: "cy@pulse.test" });
    await connect(admin.id);
    const calls = stubGoogle([
      { emailAddresses: [{ value: "ada@pulse.test" }], photos: [{ url: photo("ada"), default: false }] },
      // Only the placeholder: Bo keeps the Slack photo.
      { emailAddresses: [{ value: "bo@pulse.test" }], photos: [{ url: photo("silhouette"), default: true }] },
      // Known by an alias.
      { emailAddresses: [{ value: "cyrus@pulse.test" }, { value: "cy@pulse.test" }], photos: [{ url: photo("cy"), default: false }] },
      // Not in Flingi, or not a company address: ignored.
      { emailAddresses: [{ value: "new@pulse.test" }], photos: [{ url: photo("new"), default: false }] },
      { emailAddresses: [{ value: "ada@elsewhere.com" }], photos: [{ url: photo("x"), default: false }] },
    ]);

    expect(await syncDirectoryPhotos()).toEqual({
      listed: 5,
      matched: 3,
      photos: 2,
      placeholders: 1,
      updated: 2,
      missing: [{ email: "bo@pulse.test", profileEmail: "bo@pulse.test", reason: "placeholder" }],
      adminPhotos: 0,
      adminError: null,
    });
    const list = calls.find((c) => c.includes("listDirectoryPeople"))!;
    expect(new URL(list).searchParams.get("sources")).toBe("DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE");
    expect(new URL(list).searchParams.get("readMask")).toBe("emailAddresses,photos");

    expect(await db.user.findUnique({ where: { id: ada.id }, select: { avatarUrl: true, avatarSource: true } })).toEqual({ avatarUrl: photo("ada"), avatarSource: "GOOGLE_DIRECTORY" });
    expect((await db.user.findUnique({ where: { id: bo.id } }))!.avatarUrl).toBe(slack);
    expect((await db.user.findUnique({ where: { id: alias.id } }))!.avatarUrl).toBe(photo("cy"));
    expect(await db.user.count({ where: { email: "new@pulse.test" } })).toBe(0);
    expect(await directoryStatus()).toMatchObject({ last: { photos: 2, matched: 3 }, lastError: null });

    // The next Slack sync doesn't take the Workspace photo back.
    vi.stubEnv("SLACK_BOT_TOKEN", "xoxb-test");
    await syncSlackDirectory();
    expect((await db.user.findUnique({ where: { id: ada.id } }))!.avatarUrl).toBe(photo("ada"));
  });

  it("asks the Admin SDK for photos the directory leaves out, and stores them itself", async () => {
    const admin = await makeUser({ role: "ADMIN" });
    const me = await makeUser({ email: "me@pulse.test" });
    const none = await makeUser({ email: "none@pulse.test" });
    await db.setting.create({
      data: {
        key: "google-directory",
        value: { refreshTokenEnc: encryptSecret("refresh"), email: "me@pulse.test", connectedById: admin.id, connectedAt: new Date().toISOString(), scopes: ["https://www.googleapis.com/auth/admin.directory.user.readonly"] },
      },
    });
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        calls.push(url);
        if (url.startsWith("https://oauth2.googleapis.com/token")) return Response.json({ access_token: "access", expires_in: 3600, scope: "" });
        if (url.includes("listDirectoryPeople"))
          return Response.json({ people: [{ emailAddresses: [{ value: "me@pulse.test" }] }, { emailAddresses: [{ value: "none@pulse.test" }], photos: [{ url: photo("x"), default: true }] }] });
        // Web-safe base64 from Google: "-" "_" and "*" padding.
        if (url.includes("/users/me%40pulse.test/photos/thumbnail")) return Response.json({ photoData: "ab-_cd**", mimeType: "JPEG" });
        if (url.includes("/users/none%40pulse.test/photos/thumbnail")) return Response.json({ error: { code: 404 } }, { status: 404 });
        return new Response("unexpected", { status: 500 });
      }),
    );

    const counts = await syncDirectoryPhotos();
    expect(counts).toMatchObject({ matched: 2, photos: 1, adminPhotos: 1, adminError: null, missing: [{ email: "none@pulse.test", reason: "placeholder", noAdminPhoto: true }] });
    expect(await db.user.findUnique({ where: { id: me.id }, select: { avatarUrl: true, avatarSource: true } })).toEqual({ avatarUrl: "data:image/jpeg;base64,ab+/cd==", avatarSource: "GOOGLE_DIRECTORY" });
    expect((await db.user.findUnique({ where: { id: none.id } }))!.avatarUrl).toBeNull();

    // Reading again changes nothing: the directory's silence doesn't take the Workspace photo back.
    expect((await syncDirectoryPhotos())!.updated).toBe(0);
    expect((await db.user.findUnique({ where: { id: me.id } }))!.avatarUrl).toBe("data:image/jpeg;base64,ab+/cd==");
  });

  it("records an Admin SDK refusal without failing the read, and skips it for older grants", async () => {
    const admin = await makeUser({ role: "ADMIN" });
    await makeUser({ email: "me@pulse.test" });
    const list = { people: [{ emailAddresses: [{ value: "me@pulse.test" }] }] };
    const stub = (adminStatus: number) => {
      const calls: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL) => {
          const url = String(input);
          calls.push(url);
          if (url.startsWith("https://oauth2.googleapis.com/token")) return Response.json({ access_token: "access", expires_in: 3600, scope: "" });
          if (url.includes("listDirectoryPeople")) return Response.json(list);
          return Response.json({ error: {} }, { status: adminStatus });
        }),
      );
      return calls;
    };

    // Granted before the Admin SDK was asked for: it isn't called.
    await connect(admin.id);
    let calls = stub(403);
    expect((await syncDirectoryPhotos())!.adminError).toBeNull();
    expect(calls.some((c) => c.includes("admin.googleapis.com"))).toBe(false);
    expect((await directoryStatus())!.adminPhotos).toBe(false);

    await db.setting.updateMany({ where: { key: "google-directory" }, data: { value: { refreshTokenEnc: encryptSecret("refresh"), email: "me@pulse.test", connectedById: admin.id, connectedAt: new Date().toISOString(), scopes: ["https://www.googleapis.com/auth/admin.directory.user.readonly"] } } });
    calls = stub(403);
    const counts = await syncDirectoryPhotos();
    expect(counts!.adminError).toMatch(/403.*Admin SDK API/);
    expect(counts!.missing).toEqual([{ email: "me@pulse.test", profileEmail: "me@pulse.test", reason: "none" }]);
    expect(await directoryStatus()).toMatchObject({ lastError: null, adminPhotos: true });
  });

  it("keeps a failed read for Settings to show", async () => {
    const admin = await makeUser({ role: "ADMIN" });
    await connect(admin.id);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "invalid_grant" }, { status: 400 })));
    await expect(syncDirectoryPhotos()).rejects.toThrow();
    expect((await directoryStatus())!.lastError).toBeTruthy();
  });

  it("only lets an administrator connect it, and has its own consent purpose", async () => {
    const member = await makeUser({ email: "member@pulse.test" });
    expect(await finishDirectoryConnect(member, "code")).toBe("/settings?error=google_directory_admins_only");
    expect(readState(signState(member.id, Date.now(), "directory"))).toEqual({ userId: member.id, purpose: "directory" });
    expect(await holdsDirectoryGrant(member.id)).toBe(false);
    const admin = await makeUser({ role: "ADMIN" });
    await connect(admin.id);
    expect(await holdsDirectoryGrant(admin.id)).toBe(true);
  });

  it("disconnects one company's directory without touching another's", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("")));
    const admin = await makeUser({ role: "ADMIN" });
    await connect(admin.id);
    const other = await makeWorkspace("other");
    const otherAdmin = await runInWorkspace(other.id, () => makeUser({ email: "boss@other.test", role: "ADMIN" }));
    await runInWorkspace(other.id, () => connect(otherAdmin.id));

    await disconnectDirectory(admin.id);
    expect(await directoryStatus()).toBeNull();
    expect(await runInWorkspace(other.id, () => directoryStatus())).not.toBeNull();
  });
});
