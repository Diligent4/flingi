-- Stories being written through the Message Batches API, between scheduled runs.
CREATE TABLE "StoryJob" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL DEFAULT '',
    "clusterKey" TEXT NOT NULL,
    "partition" TEXT NOT NULL,
    "eventIds" TEXT[],
    "theme" TEXT,
    "stage" TEXT NOT NULL,
    "batchId" TEXT,
    "draft" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StoryJob_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "StoryJob_clusterKey_key" ON "StoryJob"("clusterKey");
CREATE INDEX "StoryJob_workspaceId_stage_idx" ON "StoryJob"("workspaceId", "stage");
ALTER TABLE "StoryJob" ADD CONSTRAINT "StoryJob_workspaceId_set" CHECK ("workspaceId" <> '');
