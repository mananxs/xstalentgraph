import { NextResponse } from "next/server";
import { handleRoute } from "@/server/api/http";
import { requireJobAccess } from "@/server/api/guards";
import { requireWriter } from "@/server/auth";
import { prisma } from "@/server/db";
import { ensureRubric, scoreResume } from "@/server/hunt/store";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/jobs/:id/rescore-resumes - scores the stored resumes of this job's candidates again with the current engine (a bounded batch per call;
 * call again while `remaining` > 0). Profile scores are not touched; each resume keeps its own separate Resume Match score.
 */
export async function POST(_request: Request, context: Ctx): Promise<Response> {
  return handleRoute(async () => {
    const recruiter = await requireWriter();
    const { job } = await requireJobAccess((await context.params).id);
    const rubric = await ensureRubric(job, recruiter.id);
    const where = { jobId: job.id, resumeScore: { not: null }, candidate: { resumeText: { not: null } } } as const;
    const stale = { OR: [{ resumeScoredAt: null }, { resumeScoredAt: { lt: new Date(Date.now() - 60_000) } }] };
    const total = await prisma.matchScore.count({ where });
    const batch = await prisma.matchScore.findMany({ where: { ...where, ...stale }, orderBy: { resumeScoredAt: "asc" }, take: 6, select: { candidateId: true, candidate: { select: { resumeText: true } } } });
    let rescored = 0;
    for (const m of batch) {
      const text = m.candidate.resumeText ?? "";
      if (text.length < 200) continue;
      const r = await scoreResume({ job, rubric, candidateId: m.candidateId, resumeText: text }).catch(() => null);
      if (r) rescored += 1;
    }
    const remaining = await prisma.matchScore.count({ where: { ...where, ...stale } });
    return NextResponse.json({ rescored, remaining, total });
  });
}
