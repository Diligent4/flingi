-- Notifications: reactions and replies on a person's posts, and @mentions in comments.
-- Reactions and replies are read from their own tables; only mentions and the "seen up to" time are stored.
ALTER TABLE "User" ADD COLUMN "notificationsSeenAt" TIMESTAMP(3);

-- Everyone already here starts caught up, so the first visit after this ships isn't a wall of old activity.
UPDATE "User" SET "notificationsSeenAt" = CURRENT_TIMESTAMP;

CREATE TABLE "CommentMention" (
    "commentId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommentMention_pkey" PRIMARY KEY ("commentId","userId")
);

CREATE INDEX "CommentMention_userId_createdAt_idx" ON "CommentMention"("userId", "createdAt");

ALTER TABLE "CommentMention" ADD CONSTRAINT "CommentMention_commentId_fkey" FOREIGN KEY ("commentId") REFERENCES "Comment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CommentMention" ADD CONSTRAINT "CommentMention_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
