-- HR workflow: client / domain on a job, the internal database (cleared L1), notifications, and the new status list. Idempotent.
ALTER TABLE "job_descriptions" ADD COLUMN IF NOT EXISTS "clientName" TEXT;
ALTER TABLE "job_descriptions" ADD COLUMN IF NOT EXISTS "domain" TEXT;

ALTER TABLE "candidates" ADD COLUMN IF NOT EXISTS "internalDbAt" TIMESTAMPTZ(3);
ALTER TABLE "candidates" ADD COLUMN IF NOT EXISTS "internalDbJobId" UUID;

CREATE TABLE IF NOT EXISTS "notifications" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizationId" UUID NOT NULL,
  "recruiterId" UUID NOT NULL,
  "kind" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT,
  "href" TEXT,
  "tone" TEXT NOT NULL DEFAULT 'info',
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "readAt" TIMESTAMPTZ(3),
  CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "notifications_recruiterId_createdAt_idx" ON "notifications"("recruiterId", "createdAt" DESC);
DO $$ BEGIN
  ALTER TABLE "notifications" ADD CONSTRAINT "notifications_recruiterId_fkey" FOREIGN KEY ("recruiterId") REFERENCES "recruiters"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- The status list changed: Shortlisted, Screening round, Profile shared to client, L1, L2, Client round (then Offer, Hired, Rejected).
-- Older statuses that no longer exist are moved to the nearest new one. Safe to run twice.
UPDATE "match_scores" SET "stage" = 'screening' WHERE "stage" = 'contacted';
UPDATE "match_scores" SET "stage" = 'l1' WHERE "stage" IN ('interview_scheduled', 'interviewed', 'assessment');
UPDATE "match_scores" SET "shortlisted" = ("stage" IN ('shortlisted', 'screening', 'shared_with_client', 'l1', 'l2', 'client_round', 'offer', 'hired'));
