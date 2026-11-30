-- Black Box only sources: read and archived to vaults, never turned into stories.
ALTER TABLE "Source" ADD COLUMN "archiveOnly" BOOLEAN NOT NULL DEFAULT false;
