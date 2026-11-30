-- AlterTable
ALTER TABLE "SourceEvent" ADD COLUMN     "coveredBySuggestionId" TEXT,
ADD COLUMN     "messageIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateIndex
CREATE INDEX "SourceEvent_messageIds_idx" ON "SourceEvent" USING GIN ("messageIds");

-- CreateIndex
CREATE INDEX "SourceEvent_coveredBySuggestionId_idx" ON "SourceEvent"("coveredBySuggestionId");
