-- CreateEnum
CREATE TYPE "VaultDeliveryStatus" AS ENUM ('PENDING', 'SENT', 'REJECTED');

-- CreateTable
CREATE TABLE "BlackBoxArchive" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "endpoint" TEXT,
    "tokenEnc" TEXT,
    "includeTeam" BOOLEAN NOT NULL DEFAULT true,
    "excludedProviders" "Provider"[] DEFAULT ARRAY[]::"Provider"[],
    "deliveredCount" INTEGER NOT NULL DEFAULT 0,
    "lastDeliveredAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BlackBoxArchive_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VaultDelivery" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sourceEventId" TEXT,
    "sourceRef" TEXT NOT NULL,
    "payloadSha256" TEXT NOT NULL,
    "envelope" JSONB NOT NULL,
    "payload" BYTEA,
    "status" "VaultDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "evidenceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "VaultDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BlackBoxArchive_userId_key" ON "BlackBoxArchive"("userId");

-- CreateIndex
CREATE INDEX "VaultDelivery_userId_status_createdAt_idx" ON "VaultDelivery"("userId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "VaultDelivery_userId_sourceRef_payloadSha256_key" ON "VaultDelivery"("userId", "sourceRef", "payloadSha256");

-- AddForeignKey
ALTER TABLE "BlackBoxArchive" ADD CONSTRAINT "BlackBoxArchive_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VaultDelivery" ADD CONSTRAINT "VaultDelivery_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

