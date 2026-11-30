-- CreateTable
CREATE TABLE "RunStatus" (
    "name" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "phase" TEXT,
    "progress" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "message" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "startedById" TEXT,
    "report" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RunStatus_pkey" PRIMARY KEY ("name")
);

