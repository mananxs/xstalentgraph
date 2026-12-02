import { NextResponse } from "next/server";
import { z } from "zod";
import { uuidSchema } from "@/server/api/guards";
import { ApiError } from "@/server/api/http";
import { prisma } from "@/server/db";
import { recentlyEnriched } from "@/server/enrichment/linkedinEnrichment";
import { extensionRoute } from "@/server/extension/route";
import { findJobInOrganization } from "@/server/repositories/jobRepository";

export const dynamic = "force-dynamic";

const query = z.object({ jobId: uuidSchema, limit: z.coerce.number().int().min(1).max(25).default(10) });

/**
 * GET /api/extension/linkedin-queue?jobId=&limit=10 - the TOP LinkedIn candidates of a job that still need their full profile read.
 * Ranked by score; anyone whose full profile was captured in the last ENRICHMENT_REFRESH_DAYS days is left out. The extension shows this list
 * and captures a profile only when the recruiter opens it: only the best few are ever read, never the whole result list.
 */
export async function GET(request: Request): Promise<Response> {
  return extensionRoute(request, async (recruiter) => {
    const input = query.parse(Object.fromEntries(new URL(request.url).searchParams));
    const job = await findJobInOrganization(input.jobId, recruiter.organizationId, recruiter);
    if (!job) throw new ApiError(404, "Job not found.");
    const rows = await prisma.matchScore.findMany({
      where: { jobId: job.id, status: "completed", candidate: { linkedinId: { not: null } } },
      orderBy: [{ score: { sort: "desc", nulls: "last" } }, { createdAt: "asc" }],
      take: 150,
      select: { score: true, tier: true, candidate: { select: { id: true, name: true, headline: true, linkedinId: true } } },
    });
    const fresh = await recentlyEnriched(rows.map((r) => r.candidate.id));
    const waiting = rows.filter((r) => !fresh.has(r.candidate.id) && r.candidate.linkedinId);
    return NextResponse.json({
      jobId: job.id,
      total: rows.length,
      enrichedCount: rows.length - waiting.length,
      top: waiting.slice(0, input.limit).map((r) => ({
        linkedinId: r.candidate.linkedinId,
        linkedinUrl: `https://www.linkedin.com/in/${encodeURIComponent(r.candidate.linkedinId!)}`,
        name: r.candidate.name,
        headline: r.candidate.headline,
        score: r.score,
        tier: r.tier,
      })),
    });
  });
}
