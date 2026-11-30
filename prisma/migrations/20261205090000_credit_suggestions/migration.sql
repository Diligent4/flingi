-- "They worked on this too": readers suggest crediting someone a post left out; the author confirms.
CREATE TYPE "CreditStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED');

CREATE TABLE "CreditSuggestion" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "suggestedById" TEXT NOT NULL,
    "status" "CreditStatus" NOT NULL DEFAULT 'PENDING',
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CreditSuggestion_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CreditSuggestion_userId_decidedAt_idx" ON "CreditSuggestion"("userId", "decidedAt");

CREATE UNIQUE INDEX "CreditSuggestion_postId_userId_key" ON "CreditSuggestion"("postId", "userId");

ALTER TABLE "CreditSuggestion" ADD CONSTRAINT "CreditSuggestion_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CreditSuggestion" ADD CONSTRAINT "CreditSuggestion_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CreditSuggestion" ADD CONSTRAINT "CreditSuggestion_suggestedById_fkey" FOREIGN KEY ("suggestedById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
