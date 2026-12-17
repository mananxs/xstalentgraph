import { prisma } from "@/server/db";
import type { JobDetails } from "@/server/repositories/jobRepository";
import { analyzeLinkedInProfile, type AnalyzerJob, type LinkedInAnalysis } from "./analyzer";
import { mapEnrichedProfile, type LinkedInProfile } from "./profileMapper";

/** The job fields the analyzer reads. */
export function analyzerJobOf(job: JobDetails): AnalyzerJob {
  return {
    title: job.title,
    description: job.description ?? "",
    requiredSkills: job.requiredSkills,
    preferredSkills: job.preferredSkills,
    languages: job.languages,
    locations: job.locations,
    remoteAllowed: job.remoteAllowed,
    workMode: job.workMode,
    experienceYears: job.experienceYears,
    seniority: job.seniority,
  };
}

/** The most recent FULL capture of a candidate's LinkedIn profile (with work history), as a profile; null when they only ever had a snippet. */
export async function latestFullProfile(candidateId: string): Promise<LinkedInProfile | null> {
  const rows = await prisma.candidateEnrichment.findMany({ where: { candidateId, status: "success" }, orderBy: { fetchedAt: "desc" }, take: 5, select: { rawPayload: true } });
  for (const r of rows) {
    const p = mapEnrichedProfile(r.rawPayload);
    if (p && (p.experiences?.length ?? 0) > 0) return p;
  }
  return null;
}

/** The analysis of the person's latest full profile for this job, or null when there is none. */
export async function analysisFor(job: JobDetails, candidateId: string): Promise<LinkedInAnalysis | null> {
  const profile = await latestFullProfile(candidateId);
  return profile ? analyzeLinkedInProfile(analyzerJobOf(job), profile) : null;
}
