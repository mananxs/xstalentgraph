-- Shine Recruiter as a second sourcing site. Idempotent: safe to run twice.
ALTER TABLE "extension_connections" ADD COLUMN IF NOT EXISTS "shineState" TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE "extension_connections" ADD COLUMN IF NOT EXISTS "shineCheckedAt" TIMESTAMPTZ(3);
