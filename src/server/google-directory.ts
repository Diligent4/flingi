import { db } from "@/lib/db";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { requireWorkspaceId } from "@/lib/tenant";
import { avatarChanged, nextAvatar } from "@/lib/avatars";
import { workspaceDomains } from "@/server/workspaces";
import { fetchJson, HttpError } from "@/server/connectors/http";
import { companyEmail, exchangeGmailCode, gmailConfigured, googleAuthUrl, grantedEmail, revokeToken, type TokenResponse } from "@/server/connectors/gmail";

/**
 * People's pictures from the Google Workspace directory. An administrator
 * grants read access to the company directory once; every update then reads
 * everyone's profile photo, so people have their picture before they ever
 * sign in. Only people Flingi already knows are updated: the directory never
 * adds anyone.
 *
 * Google's directory leaves some photos out (the connecting administrator's
 * own, for one). For people it sends no photo for, Flingi asks the Admin SDK
 * for the photo Workspace keeps on their account, and stores that 96x96
 * thumbnail itself: the Admin SDK's photo links may be private.
 *
 * Setup: in the Google OAuth client's Cloud project (GMAIL_CLIENT_ID), enable
 * the People API and the Admin SDK API, and add directory.readonly and
 * admin.directory.user.readonly to its consent screen. If the directory comes
 * back empty, check the Workspace's directory sharing settings in the Google
 * Admin console.
 */

export const DIRECTORY_SCOPE = "https://www.googleapis.com/auth/directory.readonly";
/** Optional: without it, people the directory sends no photo for keep their initials. */
export const ADMIN_PHOTO_SCOPE = "https://www.googleapis.com/auth/admin.directory.user.readonly";
export const DIRECTORY_SCOPES = ["openid", "email", DIRECTORY_SCOPE, ADMIN_PHOTO_SCOPE];

const ADMIN_PHOTO_API = "https://admin.googleapis.com/admin/directory/v1/users";
/** Admin SDK photo lookups per read, for people the directory sent no photo for. */
const MAX_ADMIN_PHOTOS = 25;

const API = "https://people.googleapis.com/v1/people:listDirectoryPeople";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const KEY = "google-directory";

export const directoryConfigured = gmailConfigured;

/** Stored in the workspace's settings. The token never leaves the server. */
interface DirectoryGrant {
  refreshTokenEnc: string;
  email: string;
  connectedById: string;
  connectedAt: string;
  /** What the administrator granted; older grants have none recorded. */
  scopes?: string[];
  lastSyncedAt?: string | null;
  lastError?: string | null;
  last?: DirectoryCounts;
  photos?: number;
}

/** What the last read found, so an empty result says why. */
export interface DirectoryCounts {
  /** Profiles the directory returned. */
  listed: number;
  /** Of those, people Flingi knows. */
  matched: number;
  /** Matched people with a real photo. */
  photos: number;
  /** Matched people with only Google's placeholder. */
  placeholders: number;
  /** Pictures that changed. */
  updated: number;
  /** Matched people who got no photo, and why: so a single missing picture can be explained. */
  missing?: MissingPhoto[];
  /** Of the photos, how many came from the Admin SDK. */
  adminPhotos?: number;
  /** Why the Admin SDK couldn't be asked, when it couldn't. */
  adminError?: string | null;
}

export interface MissingPhoto {
  /** Their address in Flingi. */
  email: string;
  /** The directory profile's own primary address, in case they matched someone else's profile. */
  profileEmail: string | null;
  /** "none": the profile had no photo at all; "placeholder": only Google's grey silhouette. */
  reason: "none" | "placeholder";
  /** Workspace had no photo for them either (Admin SDK). */
  noAdminPhoto?: boolean;
}

/** What Settings shows: who connected it and how the last read went, never the token. */
export interface DirectoryStatus {
  email: string;
  connectedAt: string;
  lastSyncedAt: string | null;
  lastError: string | null;
  last: DirectoryCounts | null;
  /** Whether the grant lets Flingi ask the Admin SDK for photos the directory leaves out. */
  adminPhotos: boolean;
}

async function readGrant(): Promise<DirectoryGrant | null> {
  const row = await db.setting.findFirst({ where: { key: KEY } });
  const v = row?.value as unknown as DirectoryGrant | undefined;
  return v?.refreshTokenEnc ? v : null;
}

async function writeGrant(grant: DirectoryGrant, updatedById?: string) {
  const value = grant as unknown as object;
  await db.setting.upsert({
    where: { workspaceId_key: { workspaceId: await requireWorkspaceId("Google directory"), key: KEY } },
    create: { key: KEY, value, updatedById },
    update: { value, ...(updatedById ? { updatedById } : {}) },
  });
}

export async function directoryStatus(): Promise<DirectoryStatus | null> {
  const g = await readGrant();
  const last = g?.last ?? (g?.lastSyncedAt ? { listed: 0, matched: 0, photos: g.photos ?? 0, placeholders: 0, updated: 0 } : null);
  return g
    ? { email: g.email, connectedAt: g.connectedAt, lastSyncedAt: g.lastSyncedAt ?? null, lastError: g.lastError ?? null, last, adminPhotos: Boolean(g.scopes?.includes(ADMIN_PHOTO_SCOPE)) }
    : null;
}

/** Whether this person's Google grant also carries the directory, so disconnecting Gmail or Calendar must not revoke it. */
export async function holdsDirectoryGrant(userId: string | null) {
  return Boolean(userId && (await readGrant())?.connectedById === userId);
}

export function directoryAuthUrl(userId: string, email: string) {
  return googleAuthUrl(userId, email, DIRECTORY_SCOPES, "directory");
}

/**
 * The OAuth callback for the directory (Google sends Gmail, Calendar and directory consents to one URL).
 * Returns where to send the administrator next.
 */
export async function finishDirectoryConnect(user: { id: string; email: string; role: string }, code: string): Promise<string> {
  // The signed state only binds the person; being an administrator is checked again here.
  if (user.role !== "ADMIN") return "/settings?error=google_directory_admins_only";
  if (!(await companyEmail(user.email))) return "/settings?error=google_directory_company_accounts_only";
  const tokens: TokenResponse = await exchangeGmailCode(code);
  // Google revokes a person's whole grant to the project at once: never revoke while their Gmail or Calendar uses it.
  const hasOtherGoogle = Boolean(await db.connection.findFirst({ where: { provider: { in: ["GMAIL", "GCAL"] }, userId: user.id, isDemo: false } }));
  const granted = await grantedEmail(tokens.access_token);
  if (!granted?.verified || granted.email !== user.email.toLowerCase() || !(await companyEmail(granted.email))) {
    await revokeToken(tokens.refresh_token ?? tokens.access_token);
    return "/settings?error=google_directory_use_your_company_account";
  }
  if (!tokens.scope.split(" ").includes(DIRECTORY_SCOPE)) {
    if (!hasOtherGoogle) await revokeToken(tokens.refresh_token ?? tokens.access_token);
    return "/settings?error=google_directory_access_not_granted";
  }
  const previous = await readGrant();
  const refreshTokenEnc = tokens.refresh_token ? encryptSecret(tokens.refresh_token) : previous?.connectedById === user.id ? previous.refreshTokenEnc : null;
  if (!refreshTokenEnc) return "/settings?error=google_directory_no_refresh_token";
  await writeGrant({ refreshTokenEnc, email: granted.email, connectedById: user.id, connectedAt: new Date().toISOString(), scopes: tokens.scope.split(" ") }, user.id);
  await db.auditEvent.create({ data: { actorId: user.id, action: "connection.google_directory.connected" } });
  // Pictures show straight away rather than at the next update; a failure here is kept for Settings to show.
  await syncDirectoryPhotos().catch(() => undefined);
  return "/settings?connected=Google%20directory";
}

/** Disconnects the directory. Pictures already stored stay until Slack or a sign-in replaces them. */
export async function disconnectDirectory(actorId: string) {
  const g = await readGrant();
  if (!g) return;
  const sharesGrant = await db.connection.findFirst({ where: { provider: { in: ["GMAIL", "GCAL"] }, userId: g.connectedById, isDemo: false } });
  // A token that can't be read any more (a rotated key) can't be revoked either; disconnecting still goes ahead.
  if (!sharesGrant) await Promise.resolve().then(() => revokeToken(decryptSecret(g.refreshTokenEnc))).catch(() => undefined);
  await db.setting.deleteMany({ where: { key: KEY } });
  await db.auditEvent.create({ data: { actorId, action: "connection.google_directory.disconnected" } });
}

async function accessToken(g: DirectoryGrant): Promise<string> {
  const res = await fetchJson<TokenResponse>(
    TOKEN_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: process.env.GMAIL_CLIENT_ID ?? "",
        client_secret: process.env.GMAIL_CLIENT_SECRET ?? "",
        refresh_token: decryptSecret(g.refreshTokenEnc),
        grant_type: "refresh_token",
      }),
    },
    { label: "Google token refresh", retries: 1 },
  );
  return res.access_token;
}

export interface DirectoryPerson {
  emailAddresses?: Array<{ value?: string; metadata?: { primary?: boolean } }>;
  photos?: Array<{ url?: string; default?: boolean; metadata?: { primary?: boolean } }>;
}

/**
 * A directory person's addresses and real photo: null when they have only
 * Google's placeholder. Pure, so the rules are tested without Google.
 */
export function directoryPhoto(p: DirectoryPerson): { emails: string[]; primary: string | null; photo: string | null } {
  const emails = (p.emailAddresses ?? []).map((e) => e.value?.trim().toLowerCase()).filter((e): e is string => Boolean(e));
  const photos = p.photos ?? [];
  const photo = photos.find((x) => x.metadata?.primary) ?? photos[0];
  const primary = (p.emailAddresses?.find((e) => e.metadata?.primary) ?? p.emailAddresses?.[0])?.value?.trim().toLowerCase() ?? null;
  return { emails, primary, photo: photo?.url && !photo.default ? photo.url : null };
}

const MIME: Record<string, string> = { JPEG: "image/jpeg", PNG: "image/png", GIF: "image/gif", BMP: "image/bmp", TIFF: "image/tiff" };

/**
 * A person's Workspace photo from the Admin SDK, as a data URL (it's a 96x96 thumbnail), or null
 * when Workspace has none. Its photoData is web-safe base64: - _ * . stand for + / = =.
 */
export async function adminPhoto(token: string, email: string): Promise<string | null> {
  try {
    const p = await fetchJson<{ photoData?: string; mimeType?: string }>(
      `${ADMIN_PHOTO_API}/${encodeURIComponent(email)}/photos/thumbnail`,
      { headers: { Authorization: `Bearer ${token}` } },
      { label: "Google Workspace photo", retries: 1 },
    );
    if (!p.photoData) return null;
    const base64 = p.photoData.replace(/-/g, "+").replace(/_/g, "/").replace(/[*.]/g, "=");
    return `data:${MIME[(p.mimeType ?? "JPEG").toUpperCase()] ?? "image/jpeg"};base64,${base64}`;
  } catch (err) {
    // No photo on the account.
    if (err instanceof HttpError && err.status === 404) return null;
    throw err;
  }
}

/** Reads the whole directory and updates the pictures of the people Flingi knows. Does nothing until an administrator connects it. */
export async function syncDirectoryPhotos(): Promise<DirectoryCounts | null> {
  if (!directoryConfigured()) return null;
  const grant = await readGrant();
  if (!grant) return null;
  try {
    const token = await accessToken(grant);
    const domains = (await workspaceDomains()).map((d) => d.toLowerCase());
    const users = await db.user.findMany({ where: { isDemo: false }, select: { id: true, email: true, avatarUrl: true, avatarSource: true } });
    const byEmail = new Map(users.map((u) => [u.email.toLowerCase(), u]));
    const result: DirectoryCounts = { listed: 0, matched: 0, photos: 0, placeholders: 0, updated: 0, missing: [], adminPhotos: 0, adminError: null };
    const seen = new Set<string>();
    const found: Array<{ user: (typeof users)[number]; photo: string | null; primary: string | null; placeholder: boolean; noAdmin?: boolean }> = [];

    let pageToken: string | undefined;
    for (let page = 0; page < 50; page++) {
      const params = new URLSearchParams({ readMask: "emailAddresses,photos", sources: "DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE", pageSize: "1000" });
      if (pageToken) params.set("pageToken", pageToken);
      const res = await fetchJson<{ people?: DirectoryPerson[]; nextPageToken?: string }>(`${API}?${params}`, { headers: { Authorization: `Bearer ${token}` } }, { label: "Google directory" });
      for (const person of res.people ?? []) {
        result.listed++;
        const { emails, primary, photo } = directoryPhoto(person);
        // Any of their addresses (aliases included) may be the one Flingi knows them by, on a company domain only.
        const user = emails.filter((e) => domains.includes(e.split("@")[1] ?? "")).map((e) => byEmail.get(e)).find(Boolean);
        if (!user || seen.has(user.id)) continue;
        seen.add(user.id);
        found.push({ user, photo, primary, placeholder: Boolean(person.photos?.length) });
      }
      pageToken = res.nextPageToken;
      if (!pageToken) break;
    }

    // Photos the directory left out, from Workspace's own record of each account.
    const canAskAdmin = Boolean(grant.scopes?.includes(ADMIN_PHOTO_SCOPE));
    let asked = 0;
    for (const f of found) {
      if (f.photo || !canAskAdmin || result.adminError || asked >= MAX_ADMIN_PHOTOS) continue;
      asked++;
      try {
        const admin = await adminPhoto(token, f.user.email);
        if (admin) {
          f.photo = admin;
          result.adminPhotos!++;
        } else f.noAdmin = true;
      } catch (err) {
        result.adminError = err instanceof HttpError ? `${err.message}${err.status === 403 ? " (is the Admin SDK API enabled, and the account an administrator?)" : ""}` : String(err);
      }
    }

    for (const f of found) {
      result.matched++;
      if (f.photo) result.photos++;
      else {
        if (f.placeholder) result.placeholders++;
        if (result.missing!.length < 20) result.missing!.push({ email: f.user.email, profileEmail: f.primary, reason: f.placeholder ? "placeholder" : "none", ...(f.noAdmin ? { noAdminPhoto: true } : {}) });
      }
      // One decision per person, so the directory and the Admin SDK never take turns overwriting each other.
      const next = nextAvatar(f.user, "GOOGLE_DIRECTORY", f.photo);
      // Also records where an older picture came from; only a new picture counts as updated.
      if (avatarChanged(f.user, next)) await db.user.update({ where: { id: f.user.id }, data: next });
      if (next.avatarUrl !== f.user.avatarUrl) result.updated++;
    }
    await writeGrant({ ...grant, lastSyncedAt: new Date().toISOString(), lastError: null, last: result, photos: result.photos });
    return result;
  } catch (err) {
    await writeGrant({ ...grant, lastError: err instanceof Error ? err.message : String(err) });
    throw err;
  }
}
