import { prisma } from "@/server/db";
import { analysisDigest, analyzeLinkedInProfile, type LinkedInAnalysis } from "@/server/linkedin/analyzer";
import { analyzerJobOf } from "@/server/linkedin/analysis";
import { getEnv } from "@/server/env";
import { createLogger } from "@/server/logger";
import { buildLinkedInProfileText } from "@/server/ai/profileText";
import { evaluateAndStore, ensureRubric } from "@/server/hunt/store";
import { factsFromCandidateRow } from "@/server/hunt/facts";
import { mapEnrichedProfile, type LinkedInProfile } from "@/server/linkedin/profileMapper";
import { upsertLinkedInCandidates } from "@/server/repositories/candidateRepository";
import type { JobDetails } from "@/server/repositories/jobRepository";

/**
 * LinkedIn profile enrichment: turns a candidate known only from a Google snippet into one with the FULL profile (work history with dates and
 * descriptions, education, certifications, skills), then scores them again with that evidence.
 *
 * The feeder is the browser extension (src/app/api/extension/linkedin-capture): it reads the profile the recruiter has open in their own
 * browser, so nothing is scraped from the server and no LinkedIn login is stored here. Every capture is kept in `candidate_enrichments`
 * with the raw payload.
 */
const log = createLogger("linkedin-enrichment");

export class EnrichmentError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "EnrichmentError";
  }
}

/** extension = captured by the browser extension; paste = the recruiter pasted the profile text into the analyzer. */
export type EnrichmentSource = "extension" | "paste";

const DAY = 86_400_000;

/**
 * Candidates (of these ids) whose FULL profile was captured less than `days` ago. A capture of search-result cards (kind "card") is thin
 * and does not count: those people still need their full profile read.
 */
export async function recentlyEnriched(candidateIds: string[], days = getEnv().ENRICHMENT_REFRESH_DAYS): Promise<Set<string>> {
  if (candidateIds.length === 0) return new Set();
  const rows = await prisma.candidateEnrichment.findMany({
    where: {
      candidateId: { in: candidateIds },
      status: "success",
      fetchedAt: { gte: new Date(Date.now() - days * DAY) },
      NOT: { rawPayload: { path: ["kind"], equals: "card" } },
    },
    select: { candidateId: true },
    distinct: ["candidateId"],
  });
  return new Set(rows.map((r) => r.candidateId));
}

/* ───────────────────────── applying a profile ───────────────────────── */

export async function recordFailure(p: { candidateId: string; organizationId: string | null; source: EnrichmentSource; error: string; payload?: unknown }): Promise<void> {
  await prisma.candidateEnrichment
    .create({ data: { candidateId: p.candidateId, organizationId: p.organizationId, source: p.source, status: "failed", errorMessage: p.error.slice(0, 1000), rawPayload: (p.payload ?? {}) as object } })
    .catch((error: unknown) => log.warn({ err: error instanceof Error ? error.message : error }, "could not record the enrichment failure"));
}

export interface ApplyResult {
  candidateId: string;
  linkedinId: string;
  enrichmentId: string;
  /** Other candidates of the organization sharing an e-mail or phone: possibly the same person (reported, never merged automatically). */
  possibleDuplicates: Array<{ id: string; name: string | null }>;
  scores: Array<{ jobId: string; matchId: string; score: number; tier: string; engine: string; aiError?: string; analysis: LinkedInAnalysis }>;
}

/**
 * Applies one full LinkedIn profile:
 *   1. maps it to a LinkedInProfile and writes the audit row (raw payload kept as received)
 *   2. upserts the candidate: richer text, skills, years; phone / e-mail ONLY ever added to, never erased
 *   3. links the organization's CandidateSource row (identity), and lists possible duplicates
 *   4. scores the candidate again for every given job with the full evidence (AI first, labelled rule fallback)
 * Throws EnrichmentError when the payload has no usable LinkedIn URL.
 */
export async function applyEnrichment(p: {
  payload: unknown;
  source: EnrichmentSource;
  organizationId: string | null;
  /** Whose AI key and rubric authorship the re-scoring uses. */
  actorId: string | null;
  jobs: JobDetails[];
}): Promise<ApplyResult> {
  const profile: LinkedInProfile | null = mapEnrichedProfile(p.payload);
  if (!profile) throw new EnrichmentError("The profile has no LinkedIn /in/ URL.");

  const profileText = buildLinkedInProfileText({
    headline: profile.headline,
    summary: profile.summary,
    location: profile.location,
    skills: profile.skills,
    experienceYears: profile.experienceYears,
    experiences: profile.experiences,
    educations: profile.educations,
    certifications: profile.certifications,
  });
  const ids = await upsertLinkedInCandidates([{ profile, profileText }]);
  const candidateId = ids.get(profile.linkedinId);
  if (!candidateId) throw new EnrichmentError("The candidate could not be saved.");

  const enrichment = await prisma.candidateEnrichment.create({
    // "profile" = full capture (has work history); "card" = a thin search-result card. Only full captures count as enriched.
    data: { candidateId, organizationId: p.organizationId, source: p.source, status: "success", rawPayload: { ...(p.payload as object), kind: (profile.experiences?.length ?? 0) > 0 ? "profile" : "card" } },
    select: { id: true },
  });

  let possibleDuplicates: ApplyResult["possibleDuplicates"] = [];
  if (p.organizationId) {
    await prisma.candidateSource.upsert({
      where: { organizationId_source_externalId: { organizationId: p.organizationId, source: "linkedin", externalId: profile.linkedinId } },
      create: { organizationId: p.organizationId, candidateId, source: "linkedin", externalId: profile.linkedinId, profileUrl: profile.profileUrl, data: { headline: profile.headline, location: profile.location, skills: profile.skills, enrichedFrom: p.source } },
      update: { lastSeenAt: new Date(), profileUrl: profile.profileUrl, data: { headline: profile.headline, location: profile.location, skills: profile.skills, enrichedFrom: p.source } },
    });
    const or = [
      ...(profile.emails.length ? [{ emails: { hasSome: profile.emails } }] : []),
      ...(profile.phoneNumbers.length ? [{ phoneNumbers: { hasSome: profile.phoneNumbers } }] : []),
    ];
    if (or.length) possibleDuplicates = await prisma.candidate.findMany({ where: { organizationId: p.organizationId, id: { not: candidateId }, OR: or }, take: 5, select: { id: true, name: true } });
  }

  // Score again with the full evidence.
  const scores: ApplyResult["scores"] = [];
  if (p.jobs.length > 0) {
    const row = await prisma.candidate.findUniqueOrThrow({
      where: { id: candidateId },
      select: { name: true, headline: true, skills: true, experienceYears: true, ctc: true, noticePeriod: true, location: true, bio: true, profileText: true, resumeText: true },
    });
    const facts = factsFromCandidateRow(row);
    for (const job of p.jobs) {
      const rubric = await ensureRubric(job, p.actorId);
      // The complete profile is analyzed against THIS job: every role's dates, place and work mode, skills proven in roles, relevant years.
      const analysis = analyzeLinkedInProfile(analyzerJobOf(job), profile);
      const withAnalysis = { ...facts, location: profile.location ?? facts.location, text: `${facts.text}\n${analysisDigest(analysis)}`.slice(0, 22_000) };
      const r = await evaluateAndStore({ job, rubric, candidateId, facts: withAnalysis, linkedin: analysis });
      scores.push({ jobId: job.id, matchId: r.matchId, score: r.result.total, tier: r.result.tier, engine: r.engine, aiError: r.aiError, analysis });
    }
  }
  return { candidateId, linkedinId: profile.linkedinId, enrichmentId: enrichment.id, possibleDuplicates, scores };
}
