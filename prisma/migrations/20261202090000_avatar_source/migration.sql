-- People's pictures: remember where each one came from, so a Google Workspace
-- directory photo, a Slack photo and a sign-in picture rank the same way
-- whichever is read first. Existing pictures are told apart by host until rewritten.
ALTER TABLE "User" ADD COLUMN "avatarSource" TEXT;
