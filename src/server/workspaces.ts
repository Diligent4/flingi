import { rootDb } from "@/lib/db";
import { currentWorkspaceId, runInWorkspace } from "@/lib/tenant";

/**
 * Workspaces: one per customer company. People belong to the workspace that
 * owns their email domain.
 *
 * The environment-configured workspace is the original single-company setup:
 * ALLOWED_EMAIL_DOMAINS, ADMIN_EMAILS and the token-based connectors
 * (SLACK_BOT_TOKEN, GITHUB_TOKEN, HUBSPOT_TOKEN) apply to it only.
 */

export function envDomains(): string[] {
  return (process.env.ALLOWED_EMAIL_DOMAINS ?? "")
    .split(",")
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
}

let envWorkspace: Promise<string> | null = null;

/** Makes sure the environment-configured workspace exists and owns the ALLOWED_EMAIL_DOMAINS. Returns its id. */
export function ensureEnvWorkspace(): Promise<string> {
  envWorkspace ??= (async () => {
    const name = process.env.FLINGI_WORKSPACE_NAME?.trim();
    let ws = await rootDb.workspace.findFirst({ where: { usesEnvCredentials: true }, orderBy: { createdAt: "asc" } });
    ws ??= await rootDb.workspace.create({ data: { name: name || "Flingi", slug: "default", usesEnvCredentials: true } });
    if (name && ws.name !== name) await rootDb.workspace.update({ where: { id: ws.id }, data: { name } });
    const domains = envDomains();
    for (const domain of domains) {
      // A domain another workspace already owns is left alone.
      await rootDb.workspaceDomain.upsert({ where: { domain }, create: { domain, workspaceId: ws.id }, update: {} });
    }
    // A domain taken out of ALLOWED_EMAIL_DOMAINS stops signing in. Left alone when the setting is missing
    // altogether, so a script run without the environment can't empty the workspace.
    if (domains.length) await rootDb.workspaceDomain.deleteMany({ where: { workspaceId: ws.id, domain: { notIn: domains } } });
    return ws.id;
  })().catch((err) => {
    envWorkspace = null;
    throw err;
  });
  return envWorkspace;
}

/** Tests only: forget the cached environment workspace after the database is emptied. */
export function forgetEnvWorkspace() {
  envWorkspace = null;
}

/** The workspace a person with this email belongs to, by their email domain. */
export async function workspaceForEmail(email: string | null | undefined): Promise<string | null> {
  const domain = email?.split("@")[1]?.trim().toLowerCase();
  if (!domain) return null;
  await ensureEnvWorkspace();
  const row = await rootDb.workspaceDomain.findUnique({ where: { domain } });
  return row?.workspaceId ?? null;
}

/** Email domains of the current workspace. */
export async function workspaceDomains(): Promise<string[]> {
  const id = await currentWorkspaceId();
  if (!id) return [];
  const rows = await rootDb.workspaceDomain.findMany({ where: { workspaceId: id }, select: { domain: true } });
  return rows.map((r) => r.domain);
}

/** Whether the current workspace is the one that uses the environment's tokens and admin list. */
export async function usesEnvCredentials(): Promise<boolean> {
  const id = await currentWorkspaceId();
  if (!id) return false;
  const ws = await rootDb.workspace.findUnique({ where: { id }, select: { usesEnvCredentials: true } });
  return Boolean(ws?.usesEnvCredentials);
}

export async function currentWorkspace() {
  const id = await currentWorkspaceId();
  return id ? rootDb.workspace.findUnique({ where: { id } }) : null;
}

/** For scripts: the workspace named by FLINGI_WORKSPACE (a slug), or the environment-configured one. */
export async function scriptWorkspace(): Promise<{ id: string; name: string }> {
  const slug = process.env.FLINGI_WORKSPACE?.trim();
  const ws = slug ? await rootDb.workspace.findUnique({ where: { slug } }) : await rootDb.workspace.findUnique({ where: { id: await ensureEnvWorkspace() } });
  if (!ws) throw new Error(`No workspace with slug "${slug}"`);
  return ws;
}

/** Workspaces that scheduled runs cover. Demo workspaces only when demo mode is on. */
export async function activeWorkspaces() {
  await ensureEnvWorkspace();
  return rootDb.workspace.findMany({
    where: process.env.DEMO_MODE === "true" ? {} : { isDemo: false },
    orderBy: { createdAt: "asc" },
  });
}

/** Runs fn once per active workspace, each scoped to its own data. Failures in one don't stop the others. */
export async function forEachWorkspace<T>(fn: (ws: { id: string; name: string }) => Promise<T>) {
  const results: Array<{ workspace: string; result?: T; error?: string }> = [];
  for (const ws of await activeWorkspaces()) {
    try {
      results.push({ workspace: ws.slug, result: await runInWorkspace(ws.id, () => fn(ws)) });
    } catch (err) {
      console.error(`workspace ${ws.slug}`, err);
      results.push({ workspace: ws.slug, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}
