-- Diligent4 Ambient: per-person pairing tokens (hash only) and the computers that ping with them.
CREATE TABLE "AmbientToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),

    CONSTRAINT "AmbientToken_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AmbientDevice" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "name" TEXT,
    "agentVersion" TEXT,
    "vaultHost" TEXT,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastPingAt" TIMESTAMP(3) NOT NULL,
    "lastBundleAt" TIMESTAMP(3),
    "bundlesTotal" INTEGER NOT NULL DEFAULT 0,
    "bytesTotal" BIGINT NOT NULL DEFAULT 0,
    "outbox" INTEGER NOT NULL DEFAULT 0,
    "errors" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,

    CONSTRAINT "AmbientDevice_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AmbientToken_tokenHash_key" ON "AmbientToken"("tokenHash");
CREATE INDEX "AmbientToken_userId_idx" ON "AmbientToken"("userId");
CREATE UNIQUE INDEX "AmbientDevice_userId_deviceId_key" ON "AmbientDevice"("userId", "deviceId");

ALTER TABLE "AmbientToken" ADD CONSTRAINT "AmbientToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AmbientDevice" ADD CONSTRAINT "AmbientDevice_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
