import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { requireWorkspaceId } from "@/lib/tenant";

/**
 * Models that belong to a workspace. Every query on them is scoped to the
 * current workspace: reads and bulk writes get a workspaceId filter, single
 * updates and deletes only match rows in the workspace, and creates are
 * stamped with it. With no workspace in context these queries throw.
 *
 * Other models hang off these (comments and reactions off posts, evidence off
 * suggestions) and are reached through their parent, or are system tables.
 */
export const TENANT_MODELS = new Set([
  "User",
  "Team",
  "ProviderIdentity",
  "Connection",
  "Source",
  "SourceEvent",
  "Suggestion",
  "PublishJob",
  "Post",
  "AuditEvent",
  "Setting",
  "RunStatus",
  "AiUsage",
  "StoryJob",
]);

const WHERE_OPS = new Set([
  "findUnique",
  "findUniqueOrThrow",
  "findFirst",
  "findFirstOrThrow",
  "findMany",
  "count",
  "aggregate",
  "groupBy",
  "update",
  "updateMany",
  "updateManyAndReturn",
  "delete",
  "deleteMany",
  "upsert",
]);

type Data = Record<string, unknown>;

function stamp(data: unknown, workspaceId: string): unknown {
  if (Array.isArray(data)) return data.map((d) => stamp(d, workspaceId));
  if (!data || typeof data !== "object") return data;
  const d = data as Data;
  if (d.workspaceId !== undefined && d.workspaceId !== workspaceId) throw new Error("Refusing to write a row into another workspace");
  return { ...d, workspaceId };
}

function createRoot() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not set");
  const adapter = new PrismaPg({ connectionString });
  return new PrismaClient({ adapter });
}

function scope(root: PrismaClient) {
  return root.$extends({
    name: "workspace-scope",
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          if (!model || !TENANT_MODELS.has(model)) return query(args);
          const workspaceId = await requireWorkspaceId(`${model}.${operation}`);
          const a = { ...(args as Data) };
          if (WHERE_OPS.has(operation)) {
            const where = (a.where as Data | undefined) ?? {};
            if (where.workspaceId !== undefined && where.workspaceId !== workspaceId) throw new Error("Refusing to read another workspace");
            a.where = { ...where, workspaceId };
          }
          if (operation === "create" || operation === "createMany" || operation === "createManyAndReturn") a.data = stamp(a.data, workspaceId);
          if (operation === "upsert") a.create = stamp(a.create, workspaceId);
          if (operation === "update" || operation === "updateMany" || operation === "upsert") {
            const data = (operation === "upsert" ? a.update : a.data) as Data | undefined;
            if (data && "workspaceId" in data && data.workspaceId !== workspaceId) throw new Error("Refusing to move a row to another workspace");
          }
          return query(a as typeof args);
        },
      },
    },
  });
}

const globalForPrisma = globalThis as unknown as { prismaRoot?: PrismaClient };

/**
 * Unscoped client for system work that has to look across workspaces: finding
 * a person's workspace at sign-in, listing workspaces for a scheduled run,
 * routing webhooks. Everything else uses `db`.
 */
export const rootDb: PrismaClient = globalForPrisma.prismaRoot ?? createRoot();
if (process.env.NODE_ENV !== "production") globalForPrisma.prismaRoot = rootDb;

/** The workspace-scoped client. Use this for everything that reads or writes company data. */
export const db = scope(rootDb);

export type Db = typeof db;
export type Tx = Parameters<Parameters<Db["$transaction"]>[0]>[0];
