import { NextResponse } from "next/server";
import { z } from "zod";
import { jobWhere } from "@/server/access";
import { uuidSchema } from "@/server/api/guards";
import { ApiError } from "@/server/api/http";
import { prisma } from "@/server/db";
import { applyEnrichment, EnrichmentError } from "@/server/enrichment/linkedinEnrichment";
import { extensionRoute } from "@/server/extension/route";
import { linkedinIdFromUrl } from "@/server/linkedin/profileMapper";
import { findJobInOrganization, type JobDetails } from "@/server/repositories/jobRepository";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * One captured LinkedIn profile. Only the URL is required; every other field is optional and free-form (camelCase or snake_case), because a
 * browser extension may see more or less of a page. See mapEnrichedProfile() in src/server/linkedin/profileMapper.ts for the accepted shape:
 * { linkedinUrl, name, headline, location, about, experiences[{title, company, fromDate, toDate, duration, location, description}],
 *   educations[{school, degree, fromDate, toDate}], skills[], certifications[{name, issuer, issuedDate}], connections, avatarUrl, emails[], phones[] }
 */
const profile = z.object({ linkedinUrl: z.string().min(10).max(500) }).passthrough();

const body = z
  .object({
    /** The job to score for. Omitted = every job of yours where this person already is, else your active job. */
    jobId: uuidSchema.optional(),
    profile: profile.optional(),
    profiles: z.array(profile).min(1).max(25).optional(),
  })
  .refine((b) => b.profile || b.profiles, { message: "Send `profile` or `profiles`." });

const MAX_PAYLOAD_CHARS = 200_000;

/**
 * POST /api/extension/linkedin-capture - full LinkedIn profile data captured by a browser extension (source "extension").
 * Same login / pairing as every other /api/extension/* call. Each profile is saved with its raw payload in `candidate_enrichments`, the
 * candidate is updated (phone / e-mail are only ever added), and the candidate is scored again for the job with the full evidence.
 * Answers per profile, so one bad profile never fails the rest.
 */
export async function POST(request: Request): Promise<Response> {
  return extensionRoute(request, async (recruiter) => {
    const input = body.parse(await request.json().catch(() => ({})));
    const list = input.profiles ?? [input.profile!];

    let explicit: JobDetails | null = null;
    if (input.jobId) {
      explicit = await findJobInOrganization(input.jobId, recruiter.organizationId, recruiter);
      if (!explicit) throw new ApiError(404, "Job not found.");
    }

    const results: Array<Record<string, unknown>> = [];
    for (const item of list) {
      const url = item.linkedinUrl;
      const linkedinId = linkedinIdFromUrl(url);
      if (!linkedinId) {
        results.push({ linkedinUrl: url, status: "failed", error: "Not a LinkedIn /in/ profile URL." });
        continue;
      }
      if (JSON.stringify(item).length > MAX_PAYLOAD_CHARS) {
        results.push({ linkedinUrl: url, status: "failed", error: "The profile payload is too large." });
        continue;
      }
      try {
        // Which jobs to score for: the one asked for, else every job of yours the person already belongs to, else your active job.
        let jobs: JobDetails[] = explicit ? [explicit] : [];
        if (!explicit) {
          const known = await prisma.candidate.findUnique({ where: { linkedinId }, select: { id: true } });
          const matches = known ? await prisma.matchScore.findMany({ where: { candidateId: known.id, job: jobWhere(recruiter) }, select: { jobId: true }, take: 10 }) : [];
          for (const m of matches) {
            const j = await findJobInOrganization(m.jobId, recruiter.organizationId, recruiter);
            if (j) jobs.push(j);
          }
          if (jobs.length === 0) {
            const me = await prisma.recruiter.findUnique({ where: { id: recruiter.id }, select: { activeJobId: true } });
            const active = me?.activeJobId ? await findJobInOrganization(me.activeJobId, recruiter.organizationId, recruiter) : null;
            if (active) jobs = [active];
          }
        }
        const r = await applyEnrichment({ payload: item, source: "extension", organizationId: recruiter.organizationId, actorId: recruiter.id, jobs });
        results.push({ linkedinUrl: url, status: "success", candidateId: r.candidateId, enrichmentId: r.enrichmentId, possibleDuplicates: r.possibleDuplicates, scores: r.scores });
      } catch (error) {
        results.push({ linkedinUrl: url, status: "failed", error: error instanceof EnrichmentError ? error.message : "The profile could not be saved." });
      }
    }
    return NextResponse.json({ results });
  });
}
