import { NextResponse } from "next/server";
import { z } from "zod";
import { jobWhere } from "@/server/access";
import { ApiError } from "@/server/api/http";
import { uuidSchema } from "@/server/api/guards";
import { prisma } from "@/server/db";
import { extractContacts } from "@/server/extension/contacts";
import { extensionRoute } from "@/server/extension/route";
import { ensureRubric, evaluateAndStore } from "@/server/hunt/store";
import { factsFromCandidateRow } from "@/server/hunt/facts";
import { richerText } from "@/server/hunt/tasks";
import { findJobInOrganization } from "@/server/repositories/jobRepository";

export const dynamic = "force-dynamic";
export const maxDuration = 90;

const body = z.object({ jobId: uuidSchema, candidateId: uuidSchema, rawText: z.string().min(80).max(60_000) });

/**
 * POST /api/extension/agent/profile-text - the full profile text of a candidate the extension just opened (credit-gated unlock). It is kept with the
 * candidate (the richest text ever seen wins) and the candidate's PROFILE score is judged again with it. The CV is scored separately (resume upload).
 */
export async function POST(request: Request): Promise<Response> {
  return extensionRoute(request, async (recruiter) => {
    const input = body.parse(await request.json().catch(() => ({})));
    const job = await findJobInOrganization(input.jobId, recruiter.organizationId, recruiter);
    if (!job) throw new ApiError(404, "Job not found.");
    const candidate = await prisma.candidate.findFirst({
      where: { id: input.candidateId, matchScores: { some: { jobId: job.id, job: jobWhere(recruiter) } } },
      select: { id: true, phone: true, emails: true, phoneNumbers: true, sources: true, name: true, headline: true, skills: true, experienceYears: true, ctc: true, noticePeriod: true, location: true, bio: true, profileText: true, resumeText: true },
    });
    if (!candidate) throw new ApiError(404, "Candidate not found.");
    const text = input.rawText.slice(0, 20_000);
    // The full profile is richer than the card it came from; the richest text ever seen is what the candidate keeps.
    const keep = !candidate.profileText || text.length >= candidate.profileText.length || richerText(text, candidate.profileText);
    // Phone / e-mail shown on the opened profile are kept with the candidate (never overwriting what is already stored).
    const found = extractContacts(input.rawText);
    const phone = found.phones[0] ?? null;
    const newEmails = found.emails.filter((e) => !candidate.emails.includes(e)).slice(0, 5);
    await prisma.candidate.update({
      where: { id: candidate.id },
      data: {
        ...(keep ? { profileText: text } : {}),
        fullProfile: true,
        lastIngestedAt: new Date(),
        ...(phone && !candidate.phone ? { phone, phoneSource: "profile", phoneNumbers: [...new Set([...candidate.phoneNumbers, phone])] } : {}),
        ...(newEmails.length ? { emails: [...candidate.emails, ...newEmails] } : {}),
      },
    });
    const fresh = { ...candidate, profileText: keep ? text : candidate.profileText };
    const r = await evaluateAndStore({ job, rubric: await ensureRubric(job, recruiter.id), candidateId: candidate.id, facts: factsFromCandidateRow(fresh, { includeResume: false }) });
    return NextResponse.json({ score: r.result.total, tier: r.result.tier, engine: r.engine });
  });
}
