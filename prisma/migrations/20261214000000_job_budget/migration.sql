-- The salary budget of a job (LPA). Idempotent.
ALTER TABLE "job_descriptions" ADD COLUMN IF NOT EXISTS "budgetMinLpa" DOUBLE PRECISION;
ALTER TABLE "job_descriptions" ADD COLUMN IF NOT EXISTS "budgetMaxLpa" DOUBLE PRECISION;
