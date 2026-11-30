-- AlterTable
ALTER TABLE "Post" ADD COLUMN     "hiddenAt" TIMESTAMP(3),
ADD COLUMN     "hiddenById" TEXT;

-- CreateIndex
CREATE INDEX "Post_hiddenAt_publishedAt_idx" ON "Post"("hiddenAt", "publishedAt");
