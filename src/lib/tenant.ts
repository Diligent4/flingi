import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Which workspace (customer company) the current code is acting for.
 *
 * Background work (scheduled runs, webhooks, scripts) sets it explicitly with
 * runInWorkspace. Web requests resolve it from the signed-in session through
 * the resolver registered in src/server/session.ts. The database client
 * refuses to touch company data when neither gives an answer.
 */
const storage = new AsyncLocalStorage<{ workspaceId: string }>();
let resolver: (() => Promise<string | null>) | null = null;

export class NoWorkspaceError extends Error {
  constructor(what: string) {
    super(`No workspace in context for ${what}. Wrap background work in runInWorkspace(), or sign in.`);
  }
}

/**
 * Runs fn with every query scoped to this workspace. The result is awaited
 * inside the scope: Prisma queries are lazy and only run when awaited, so
 * returning one unawaited would otherwise run it outside the workspace.
 */
export function runInWorkspace<T>(workspaceId: string, fn: () => T | PromiseLike<T>): Promise<Awaited<T>> {
  return storage.run({ workspaceId }, async (): Promise<Awaited<T>> => await fn());
}

/**
 * Scripts only: scopes the rest of the current script to a workspace, so a
 * one-off script doesn't need to wrap its whole body. Never use in request code.
 */
export function enterWorkspaceForScript(workspaceId: string) {
  storage.enterWith({ workspaceId });
}

/** Registers how a web request finds its workspace (from the session). */
export function setWorkspaceResolver(fn: (() => Promise<string | null>) | null) {
  resolver = fn;
}

/** The current workspace, or null when there is none. */
export async function currentWorkspaceId(): Promise<string | null> {
  const explicit = storage.getStore()?.workspaceId;
  if (explicit) return explicit;
  if (!resolver) return null;
  try {
    return await resolver();
  } catch {
    // Outside a request (no cookies to read): there is no session to go by.
    return null;
  }
}

export async function requireWorkspaceId(what = "this operation"): Promise<string> {
  const id = await currentWorkspaceId();
  if (!id) throw new NoWorkspaceError(what);
  return id;
}
