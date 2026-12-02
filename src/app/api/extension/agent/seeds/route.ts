import { NextResponse } from "next/server";
import { z } from "zod";
import { ApiError } from "@/server/api/http";
import { uuidSchema } from "@/server/api/guards";
import { prisma } from "@/server/db";
import { getEnv } from "@/server/env";
import { extensionRoute } from "@/server/extension/route";
import { findJobInOrganization } from "@/server/repositories/jobRepository";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const body = z.object({ jobId: uuidSchema, limit: z.number().int().min(1).max(5).default(3) });

/** POST /api/extension/agent/seeds - the job's best Naukri candidates (score above the unlock threshold, with a profile link): seeds for "similar profiles". */
export async function POST(request: Request): Promise<Response> {
  return extensionRoute(request, async (recruiter) => {
    const input = body.parse(await request.json().catch(() => ({})));
    const job = await findJobInOrganization(input.jobId, recruiter.organizationId, recruiter);
    if (!job) throw new ApiError(404, "Job not found.");
    const rows = await prisma.matchScore.findMany({
      where: { jobId: job.id, status: "completed", score: { gt: getEnv().AUTO_OPEN_MIN_SCORE }, candidate: { sources: { has: "naukri" }, profileUrl: { startsWith: "http" } } },
      orderBy: [{ rankScore: { sort: "desc", nulls: "last" } }, { score: "desc" }],
      take: input.limit,
      select: { candidateId: true, score: true, candidate: { select: { name: true, profileUrl: true } } },
    });
    return NextResponse.json({ items: rows.map((r) => ({ candidateId: r.candidateId, name: r.candidate.name, profileUrl: r.candidate.profileUrl, score: r.score })) });
  });
}
