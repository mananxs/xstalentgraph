-- CreateTable
CREATE TABLE "candidate_enrichments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "candidateId" UUID NOT NULL,
    "organizationId" UUID,
    "source" TEXT NOT NULL,
    "rawPayload" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL,
    "errorMessage" TEXT,
    "fetchedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "candidate_enrichments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "candidate_enrichments_candidateId_fetchedAt_idx" ON "candidate_enrichments"("candidateId", "fetchedAt");

-- AddForeignKey
ALTER TABLE "candidate_enrichments" ADD CONSTRAINT "candidate_enrichments_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "candidates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_enrichments" ADD CONSTRAINT "candidate_enrichments_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Data repair: LinkedIn and Cutshort candidates were saved without a primary source, so they defaulted to "github" and showed as GitHub
-- people with a "View Profile - GitHub" button that actually opens LinkedIn. Label them by where they were really found.
UPDATE "candidates"
SET "primarySource" = "source",
    "sources" = ARRAY(SELECT DISTINCT unnest(COALESCE("sources", '{}') || ARRAY["source"]))
WHERE "source" IN ('linkedin', 'cutshort')
  AND ("primarySource" <> "source" OR NOT ("source" = ANY (COALESCE("sources", '{}'))));
