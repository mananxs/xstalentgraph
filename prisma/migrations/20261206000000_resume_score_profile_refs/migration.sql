-- Resume Match Score next to (never merged with) the profile score, and permanent profile references with an expiry status.
ALTER TABLE "match_scores"
  ADD COLUMN "resumeScore" INTEGER,
  ADD COLUMN "resumeTier" TEXT,
  ADD COLUMN "resumeScoredAt" TIMESTAMPTZ(3),
  ADD COLUMN "latestResumeEvaluationId" UUID;

ALTER TABLE "candidate_evaluations" ADD COLUMN "basis" TEXT NOT NULL DEFAULT 'profile';

ALTER TABLE "candidate_sources"
  ADD COLUMN "originalUrl" TEXT,
  ADD COLUMN "refs" JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN "urlStatus" TEXT NOT NULL DEFAULT 'unknown',
  ADD COLUMN "urlCheckedAt" TIMESTAMPTZ(3),
  ADD COLUMN "firstJobId" UUID;

-- Every link saved so far is also its original. The identifiers in it are filled in the next time the person is seen (or by the repair below).
UPDATE "candidate_sources" SET "originalUrl" = "profileUrl" WHERE "profileUrl" IS NOT NULL;
