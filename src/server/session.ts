import "server-only";
import { redirect } from "next/navigation";
import { cache } from "react";
import { auth } from "@/auth";
import { db, rootDb } from "@/lib/db";
import { currentWorkspaceId, setWorkspaceResolver } from "@/lib/tenant";

/**
 * A web request acts for the signed-in person's workspace. The session token
 * carries it; sessions from before workspaces existed are looked up once.
 */
const workspaceFromSession = cache(async (): Promise<string | null> => {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return null;
  if (session.user.workspaceId) return session.user.workspaceId;
  const user = await rootDb.user.findUnique({ where: { id: userId }, select: { workspaceId: true } });
  return user?.workspaceId ?? null;
});
setWorkspaceResolver(workspaceFromSession);

/** Returns the signed-in Flingi user, re-read from the database on every request. */
export async function currentUser() {
  const session = await auth();
  const id = session?.user?.id;
  if (!id) return null;
  // A token for a user who is gone (or has no workspace) is no session, not an error.
  if (!(await currentWorkspaceId())) return null;
  return db.user.findUnique({ where: { id } });
}

export async function requireUser() {
  const user = await currentUser();
  if (!user) redirect("/signin");
  return user;
}

export class UnauthorizedError extends Error {}

/** For server actions and route handlers: throws instead of redirecting. */
export async function requireUserForAction() {
  const user = await currentUser();
  if (!user) throw new UnauthorizedError("Sign in required");
  return user;
}
