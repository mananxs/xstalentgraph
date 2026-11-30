import { NextResponse } from "next/server";
import { z } from "zod";
import { ApiError } from "@/server/api/http";
import { uuidSchema } from "@/server/api/guards";
import { extensionRoute } from "@/server/extension/route";
import { reserveUnlocks, unlockUsage } from "@/server/hunt/unlocks";
import { findJobInOrganization } from "@/server/repositories/jobRepository";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const body = z.object({ jobId: uuidSchema, /** How many candidates the extension can handle right now (1-5). 0 = only report the usage. */ limit: z.number().int().min(0).max(5).default(1) });

/**
 * POST /api/extension/agent/unlock-queue - the next candidates whose full profile (and CV) the extension may open for this job.
 * Candidates are eligible only when their card / profile score is ABOVE AUTO_OPEN_MIN_SCORE, never opened before for this job, and the recruiter
 * is under AUTO_OPEN_DAILY_CAP today. Each returned candidate is RESERVED: report the outcome to /agent/unlock-result.
 */
export async function POST(request: Request): Promise<Response> {
  return extensionRoute(request, async (recruiter) => {
    const input = body.parse(await request.json().catch(() => ({})));
    const job = await findJobInOrganization(input.jobId, recruiter.organizationId, recruiter);
    if (!job) throw new ApiError(404, "Job not found.");
    if (input.limit === 0) return NextResponse.json({ items: [], usage: await unlockUsage(recruiter.id) });
    return NextResponse.json(await reserveUnlocks(recruiter, job, input.limit));
  });
}
