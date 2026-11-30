-- Black Box backfill jobs, one row per person.
-- CreateTable
CREATE TABLE "BlackBoxBackfill" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "days" INTEGER NOT NULL,
    "windowEnd" TIMESTAMP(3) NOT NULL,
    "includeCompany" BOOLEAN NOT NULL DEFAULT false,
    "sourceIds" TEXT[],
    "skipped" JSONB NOT NULL DEFAULT '[]',
    "daysDone" INTEGER NOT NULL DEFAULT 0,
    "doneSourceIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "records" INTEGER NOT NULL DEFAULT 0,
    "created" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "truncated" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BlackBoxBackfill_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BlackBoxBackfill_userId_key" ON "BlackBoxBackfill"("userId");

-- AddForeignKey
ALTER TABLE "BlackBoxBackfill" ADD CONSTRAINT "BlackBoxBackfill_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

