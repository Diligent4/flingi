-- First-login welcome. People who already use Flingi count as welcomed; new
-- people are walked through it, and nothing about them shares automatically until they finish.
ALTER TABLE "User" ADD COLUMN "welcomedAt" TIMESTAMP(3);
UPDATE "User" SET "welcomedAt" = "activatedAt" WHERE "activatedAt" IS NOT NULL;
