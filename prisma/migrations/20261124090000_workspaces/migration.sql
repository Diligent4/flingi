-- Workspaces: one per customer company. Existing data moves into a default workspace
-- (the one configured by environment variables); demo rows move into a separate demo workspace.

-- CreateTable
CREATE TABLE "Workspace" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "usesEnvCredentials" BOOLEAN NOT NULL DEFAULT false,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Workspace_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkspaceDomain" (
    "domain" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkspaceDomain_pkey" PRIMARY KEY ("domain")
);

CREATE UNIQUE INDEX "Workspace_slug_key" ON "Workspace"("slug");
CREATE INDEX "WorkspaceDomain_workspaceId_idx" ON "WorkspaceDomain"("workspaceId");
ALTER TABLE "WorkspaceDomain" ADD CONSTRAINT "WorkspaceDomain_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The environment-configured workspace. Renamed at runtime from FLINGI_WORKSPACE_NAME.
INSERT INTO "Workspace" ("id", "name", "slug", "usesEnvCredentials", "updatedAt")
VALUES ('ws_default', 'Flingi', 'default', true, CURRENT_TIMESTAMP);

-- A separate workspace for demo data, only if there is any.
INSERT INTO "Workspace" ("id", "name", "slug", "isDemo", "updatedAt")
SELECT 'ws_demo', 'Northbeam (demo)', 'demo', true, CURRENT_TIMESTAMP
WHERE EXISTS (SELECT 1 FROM "User" WHERE "isDemo") OR EXISTS (SELECT 1 FROM "Post" WHERE "isDemo")
   OR EXISTS (SELECT 1 FROM "Suggestion" WHERE "isDemo") OR EXISTS (SELECT 1 FROM "Connection" WHERE "isDemo");

ALTER TABLE "AuditEvent" ADD COLUMN "workspaceId" TEXT;
UPDATE "AuditEvent" SET "workspaceId" = 'ws_default';
ALTER TABLE "Connection" ADD COLUMN "workspaceId" TEXT;
UPDATE "Connection" SET "workspaceId" = 'ws_default';
ALTER TABLE "Post" ADD COLUMN "workspaceId" TEXT;
UPDATE "Post" SET "workspaceId" = 'ws_default';
ALTER TABLE "ProviderIdentity" ADD COLUMN "workspaceId" TEXT;
UPDATE "ProviderIdentity" SET "workspaceId" = 'ws_default';
ALTER TABLE "PublishJob" ADD COLUMN "workspaceId" TEXT;
UPDATE "PublishJob" SET "workspaceId" = 'ws_default';
ALTER TABLE "Source" ADD COLUMN "workspaceId" TEXT;
UPDATE "Source" SET "workspaceId" = 'ws_default';
ALTER TABLE "SourceEvent" ADD COLUMN "workspaceId" TEXT;
UPDATE "SourceEvent" SET "workspaceId" = 'ws_default';
ALTER TABLE "Suggestion" ADD COLUMN "workspaceId" TEXT;
UPDATE "Suggestion" SET "workspaceId" = 'ws_default';
ALTER TABLE "Team" ADD COLUMN "workspaceId" TEXT;
UPDATE "Team" SET "workspaceId" = 'ws_default';
ALTER TABLE "User" ADD COLUMN "workspaceId" TEXT;
UPDATE "User" SET "workspaceId" = 'ws_default';
ALTER TABLE "Setting" ADD COLUMN "workspaceId" TEXT;
UPDATE "Setting" SET "workspaceId" = 'ws_default';
ALTER TABLE "RunStatus" ADD COLUMN "workspaceId" TEXT;
UPDATE "RunStatus" SET "workspaceId" = 'ws_default';

-- Demo rows, and rows that hang off them, go to the demo workspace.
UPDATE "User" SET "workspaceId" = 'ws_demo' WHERE "isDemo";
UPDATE "Connection" SET "workspaceId" = 'ws_demo' WHERE "isDemo";
UPDATE "Suggestion" SET "workspaceId" = 'ws_demo' WHERE "isDemo";
UPDATE "Post" SET "workspaceId" = 'ws_demo' WHERE "isDemo";
UPDATE "Source" s SET "workspaceId" = c."workspaceId" FROM "Connection" c WHERE s."connectionId" = c.id;
UPDATE "SourceEvent" e SET "workspaceId" = s."workspaceId" FROM "Source" s WHERE e."sourceId" = s.id;
UPDATE "PublishJob" j SET "workspaceId" = s."workspaceId" FROM "Suggestion" s WHERE j."suggestionId" = s.id;
UPDATE "ProviderIdentity" i SET "workspaceId" = u."workspaceId" FROM "User" u WHERE i."userId" = u.id;
UPDATE "AuditEvent" a SET "workspaceId" = s."workspaceId" FROM "Suggestion" s WHERE a."suggestionId" = s.id;
UPDATE "AuditEvent" a SET "workspaceId" = p."workspaceId" FROM "Post" p WHERE a."postId" = p.id AND a."suggestionId" IS NULL;
UPDATE "Team" t SET "workspaceId" = 'ws_demo'
  WHERE EXISTS (SELECT 1 FROM "Workspace" WHERE id = 'ws_demo')
    AND EXISTS (SELECT 1 FROM "TeamMembership" m JOIN "User" u ON u.id = m."userId" WHERE m."teamId" = t.id AND u."isDemo");

ALTER TABLE "AuditEvent" ALTER COLUMN "workspaceId" SET NOT NULL;
ALTER TABLE "Connection" ALTER COLUMN "workspaceId" SET NOT NULL;
ALTER TABLE "Post" ALTER COLUMN "workspaceId" SET NOT NULL;
ALTER TABLE "ProviderIdentity" ALTER COLUMN "workspaceId" SET NOT NULL;
ALTER TABLE "PublishJob" ALTER COLUMN "workspaceId" SET NOT NULL;
ALTER TABLE "Source" ALTER COLUMN "workspaceId" SET NOT NULL;
ALTER TABLE "SourceEvent" ALTER COLUMN "workspaceId" SET NOT NULL;
ALTER TABLE "Suggestion" ALTER COLUMN "workspaceId" SET NOT NULL;
ALTER TABLE "Team" ALTER COLUMN "workspaceId" SET NOT NULL;
ALTER TABLE "User" ALTER COLUMN "workspaceId" SET NOT NULL;
ALTER TABLE "Setting" ALTER COLUMN "workspaceId" SET NOT NULL;
ALTER TABLE "RunStatus" ALTER COLUMN "workspaceId" SET NOT NULL;

-- Keys and indexes scoped by workspace.
DROP INDEX "Post_hiddenAt_publishedAt_idx";
DROP INDEX "Post_publishedAt_idx";
DROP INDEX "ProviderIdentity_provider_externalId_key";
DROP INDEX "PublishJob_status_runAt_idx";
DROP INDEX "SourceEvent_provider_externalId_key";
DROP INDEX "SourceEvent_status_occurredAt_idx";
DROP INDEX "Team_slug_key";

ALTER TABLE "RunStatus" DROP CONSTRAINT "RunStatus_pkey", ADD CONSTRAINT "RunStatus_pkey" PRIMARY KEY ("workspaceId", "name");
ALTER TABLE "Setting" DROP CONSTRAINT "Setting_pkey", ADD CONSTRAINT "Setting_pkey" PRIMARY KEY ("workspaceId", "key");

CREATE INDEX "AuditEvent_workspaceId_createdAt_idx" ON "AuditEvent"("workspaceId", "createdAt");
CREATE INDEX "Connection_workspaceId_idx" ON "Connection"("workspaceId");
CREATE INDEX "Post_workspaceId_publishedAt_idx" ON "Post"("workspaceId", "publishedAt");
CREATE INDEX "Post_workspaceId_hiddenAt_publishedAt_idx" ON "Post"("workspaceId", "hiddenAt", "publishedAt");
CREATE UNIQUE INDEX "ProviderIdentity_workspaceId_provider_externalId_key" ON "ProviderIdentity"("workspaceId", "provider", "externalId");
CREATE INDEX "PublishJob_workspaceId_status_runAt_idx" ON "PublishJob"("workspaceId", "status", "runAt");
CREATE INDEX "Source_workspaceId_idx" ON "Source"("workspaceId");
CREATE INDEX "SourceEvent_workspaceId_status_occurredAt_idx" ON "SourceEvent"("workspaceId", "status", "occurredAt");
CREATE UNIQUE INDEX "SourceEvent_workspaceId_provider_externalId_key" ON "SourceEvent"("workspaceId", "provider", "externalId");
CREATE INDEX "Suggestion_workspaceId_status_idx" ON "Suggestion"("workspaceId", "status");
CREATE UNIQUE INDEX "Team_workspaceId_slug_key" ON "Team"("workspaceId", "slug");
CREATE INDEX "User_workspaceId_idx" ON "User"("workspaceId");

-- The column defaults to '' only so generated types let the scoped client stamp it; a row can never be saved without a real workspace.
ALTER TABLE "AuditEvent" ALTER COLUMN "workspaceId" SET DEFAULT '';
ALTER TABLE "AuditEvent" ADD CONSTRAINT "AuditEvent_workspaceId_set" CHECK ("workspaceId" <> '');
ALTER TABLE "Connection" ALTER COLUMN "workspaceId" SET DEFAULT '';
ALTER TABLE "Connection" ADD CONSTRAINT "Connection_workspaceId_set" CHECK ("workspaceId" <> '');
ALTER TABLE "Post" ALTER COLUMN "workspaceId" SET DEFAULT '';
ALTER TABLE "Post" ADD CONSTRAINT "Post_workspaceId_set" CHECK ("workspaceId" <> '');
ALTER TABLE "ProviderIdentity" ALTER COLUMN "workspaceId" SET DEFAULT '';
ALTER TABLE "ProviderIdentity" ADD CONSTRAINT "ProviderIdentity_workspaceId_set" CHECK ("workspaceId" <> '');
ALTER TABLE "PublishJob" ALTER COLUMN "workspaceId" SET DEFAULT '';
ALTER TABLE "PublishJob" ADD CONSTRAINT "PublishJob_workspaceId_set" CHECK ("workspaceId" <> '');
ALTER TABLE "Source" ALTER COLUMN "workspaceId" SET DEFAULT '';
ALTER TABLE "Source" ADD CONSTRAINT "Source_workspaceId_set" CHECK ("workspaceId" <> '');
ALTER TABLE "SourceEvent" ALTER COLUMN "workspaceId" SET DEFAULT '';
ALTER TABLE "SourceEvent" ADD CONSTRAINT "SourceEvent_workspaceId_set" CHECK ("workspaceId" <> '');
ALTER TABLE "Suggestion" ALTER COLUMN "workspaceId" SET DEFAULT '';
ALTER TABLE "Suggestion" ADD CONSTRAINT "Suggestion_workspaceId_set" CHECK ("workspaceId" <> '');
ALTER TABLE "Team" ALTER COLUMN "workspaceId" SET DEFAULT '';
ALTER TABLE "Team" ADD CONSTRAINT "Team_workspaceId_set" CHECK ("workspaceId" <> '');
ALTER TABLE "User" ALTER COLUMN "workspaceId" SET DEFAULT '';
ALTER TABLE "User" ADD CONSTRAINT "User_workspaceId_set" CHECK ("workspaceId" <> '');
ALTER TABLE "Setting" ALTER COLUMN "workspaceId" SET DEFAULT '';
ALTER TABLE "Setting" ADD CONSTRAINT "Setting_workspaceId_set" CHECK ("workspaceId" <> '');
ALTER TABLE "RunStatus" ALTER COLUMN "workspaceId" SET DEFAULT '';
ALTER TABLE "RunStatus" ADD CONSTRAINT "RunStatus_workspaceId_set" CHECK ("workspaceId" <> '');
