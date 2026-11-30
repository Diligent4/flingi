-- AlterTable
ALTER TABLE "Suggestion" ADD COLUMN     "ruleFlags" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "PipelineLease" (
    "name" TEXT NOT NULL,
    "holder" TEXT NOT NULL,
    "lockedUntil" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PipelineLease_pkey" PRIMARY KEY ("name")
);

