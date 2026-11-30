-- AlterTable
ALTER TABLE "User" ADD COLUMN     "privateDetail" TEXT NOT NULL DEFAULT 'balanced',
ADD COLUMN     "storyRules" TEXT[] DEFAULT ARRAY[]::TEXT[];
