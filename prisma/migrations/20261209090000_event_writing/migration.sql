-- Records whose story is being written through the Batch API. In its own migration:
-- Postgres can't use a new enum value in the transaction that adds it.
ALTER TYPE "EventStatus" ADD VALUE 'WRITING';
