-- Slack pings when new suggestions land in someone's digest: their switch, and when they were last pinged.
ALTER TABLE "User" ADD COLUMN "digestPings" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "User" ADD COLUMN "digestPingedAt" TIMESTAMP(3);
