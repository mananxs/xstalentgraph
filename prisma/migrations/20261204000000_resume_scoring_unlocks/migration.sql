-- CV scoring next to the profile score, the sort key that uses it, and the once-per-candidate-per-job unlock ledger.
ALTER TABLE "match_scores"
  ADD COLUMN "rankScore" INTEGER,
  ADD COLUMN "resumeScore" INTEGER,
  ADD COLUMN "resumeTier" TEXT,
  ADD COLUMN "resumeScoredAt" TIMESTAMPTZ(3),
  ADD COLUMN "latestResumeEvaluationId" UUID;

-- Every existing match sorts by its profile score until a CV is scored.
UPDATE "match_scores" SET "rankScore" = "score";

CREATE INDEX "match_scores_jobId_rankScore_idx" ON "match_scores"("jobId", "rankScore" DESC);

ALTER TABLE "candidate_evaluations" ADD COLUMN "basis" TEXT NOT NULL DEFAULT 'profile';

CREATE TABLE "profile_unlocks" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "recruiterId" UUID NOT NULL,
  "jobId" UUID NOT NULL,
  "candidateId" UUID NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'reserved',
  "creditSpent" BOOLEAN NOT NULL DEFAULT false,
  "scoreAtReserve" INTEGER,
  "reason" TEXT,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMPTZ(3),
  CONSTRAINT "profile_unlocks_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "profile_unlocks_jobId_candidateId_key" ON "profile_unlocks"("jobId", "candidateId");
CREATE INDEX "profile_unlocks_recruiterId_createdAt_idx" ON "profile_unlocks"("recruiterId", "createdAt");
