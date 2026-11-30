-- Post sources remember the record they came from and, for personal records, whose it is, so the owner can see
-- their own record's title and link while everyone else sees the generic label.
ALTER TABLE "PostEvidence" ADD COLUMN "sourceEventId" TEXT;
ALTER TABLE "PostEvidence" ADD COLUMN "ownerId" TEXT;

CREATE INDEX "PostEvidence_postId_idx" ON "PostEvidence"("postId");

ALTER TABLE "PostEvidence" ADD CONSTRAINT "PostEvidence_sourceEventId_fkey" FOREIGN KEY ("sourceEventId") REFERENCES "SourceEvent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Existing posts: match each source to its post's records by provider and time (how it was copied at publication).
UPDATE "PostEvidence" pe
SET "sourceEventId" = m.event_id
FROM (
  SELECT DISTINCT ON (pe2.id) pe2.id AS evidence_id, se.id AS event_id
  FROM "PostEvidence" pe2
  JOIN "Post" p ON p.id = pe2."postId"
  JOIN "SuggestionEvidence" sev ON sev."suggestionId" = p."suggestionId"
  JOIN "SourceEvent" se ON se.id = sev."sourceEventId" AND se.provider = pe2.provider AND se."occurredAt" = pe2."occurredAt"
  ORDER BY pe2.id, se.id
) m
WHERE pe.id = m.evidence_id;

-- Whose personal records they are. Public and company records stay ownerless: everyone already sees them in full.
UPDATE "PostEvidence" pe
SET "ownerId" = COALESCE(se."ownerId", CASE WHEN se."accessDomain" LIKE 'user:%' THEN substr(se."accessDomain", 6) END)
FROM "SourceEvent" se
JOIN "Source" s ON s.id = se."sourceId"
WHERE pe."sourceEventId" = se.id AND s.visibility IN ('RESTRICTED', 'PRIVATE');
