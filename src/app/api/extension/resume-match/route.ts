import { jobWhere } from "@/server/access";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/server/db";
import { extensionRoute } from "@/server/extension/route";
import { matchResumeName, parseNaukriResumeName } from "@/server/naukri/resumeName";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const body = z.object({ fileName: z.string().min(3).max(300), jobId: z.string().uuid().optional() });

/**
 * POST /api/extension/resume-match - "this file was just downloaded from Naukri: whose resume is it?"
 * Reads the Naukri file name (`Naukri_DeepakChaturvedi[3y_5m].pdf`), finds the recruiter's candidates with that name and checks the experience
 * against the "[3y_5m]" part. Answers with the best candidates and how sure it is: "high" (name AND experience agree) is attached after one tap,
 * anything weaker has to be chosen by the recruiter. Nothing is attached here.
 */
export async function POST(request: Request): Promise<Response> {
  return extensionRoute(request, async (recruiter) => {
    const input = body.parse(await request.json().catch(() => ({})));
    const parsed = parseNaukriResumeName(input.fileName);
    if (!parsed) return NextResponse.json({ isNaukriResume: false, candidates: [] });
    const first = parsed.name.split(" ")[0]!;
    const last = parsed.name.split(" ").slice(-1)[0]!;
    const rows = await prisma.matchScore.findMany({
      where: { job: { ...jobWhere(recruiter), ...(input.jobId ? { id: input.jobId } : {}) }, candidate: { OR: [{ name: { contains: first, mode: "insensitive" } }, { name: { contains: last, mode: "insensitive" } }] } },
      take: 80,
      select: { id: true, jobId: true, resumeScore: true, candidate: { select: { id: true, name: true, headline: true, experienceYears: true, resumeFileName: true } }, job: { select: { title: true } } },
    });
    const seen = new Set<string>();
    const out = rows
      .map((r) => ({ r, m: matchResumeName(parsed, { id: r.candidate.id, name: r.candidate.name, experienceYears: r.candidate.experienceYears }) }))
      .filter((x): x is { r: (typeof rows)[number]; m: NonNullable<ReturnType<typeof matchResumeName>> } => x.m !== null)
      .sort((a, b) => b.m.rank - a.m.rank)
      .filter(({ r }) => (seen.has(`${r.candidate.id}:${r.jobId}`) ? false : (seen.add(`${r.candidate.id}:${r.jobId}`), true)))
      .slice(0, 6)
      .map(({ r, m }) => ({ candidateId: r.candidate.id, matchId: r.id, jobId: r.jobId, jobTitle: r.job.title, name: r.candidate.name, headline: r.candidate.headline, expYears: r.candidate.experienceYears, hasResume: Boolean(r.candidate.resumeFileName), resumeScore: r.resumeScore, confidence: m.confidence, reasons: m.reasons }));
    return NextResponse.json({ isNaukriResume: true, parsed: { name: parsed.name, expYears: parsed.expYears, years: parsed.years, months: parsed.months }, candidates: out });
  });
}
