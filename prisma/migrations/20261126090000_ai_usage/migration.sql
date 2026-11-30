-- Claude usage per update run and per drafted post, so costs can be added up over time.
CREATE TABLE "AiUsage" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "kind" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "calls" INTEGER NOT NULL,
    "input" INTEGER NOT NULL,
    "output" INTEGER NOT NULL,
    "cacheRead" INTEGER NOT NULL,
    "cacheWrite" INTEGER NOT NULL,
    "estimatedUsd" DOUBLE PRECISION NOT NULL,
    "userId" TEXT,

    CONSTRAINT "AiUsage_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AiUsage_workspaceId_createdAt_idx" ON "AiUsage"("workspaceId", "createdAt");
ALTER TABLE "AiUsage" ADD CONSTRAINT "AiUsage_workspaceId_set" CHECK ("workspaceId" <> '');
