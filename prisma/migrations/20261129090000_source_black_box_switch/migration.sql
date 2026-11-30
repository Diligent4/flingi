-- Per-source Black Box switch (a person can keep one connection out of their vault).
ALTER TABLE "Source" ADD COLUMN "blackBox" BOOLEAN NOT NULL DEFAULT true;
