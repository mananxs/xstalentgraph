import { jobWhere as jobScope, type Viewer } from "@/server/access";
import { analysisFor } from "@/server/linkedin/analysis";
import { analysisDigest } from "@/server/linkedin/analyzer";
import { blendLinkedIn, LINKEDIN_SHARE } from "@/server/linkedin/blend";
import type { LinkedInAnalysis } from "@/server/linkedin/analyzer";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import type { JobDetails } from "@/server/repositories/jobRepository";
import { scoringJob } from "@/server/extension/scoring";
import { judgeCandidate } from "./aiJudge";
import type { CandidateFacts, EvaluationResult } from "./evaluate";
import { factsForResume, factsFromCandidateRow } from "./facts";
import { findIdentity, normEmail, normPhone, type IdentityProbe, type MatchReason } from "./identity";
import { defaultRubric, isLegacyRubric, sanitizeRubric, upgradeRubric, type RubricData } from "./rubric";
import { refsFromUrl } from "@/server/naukri/profileRefs";
import { notify, type NotificationDto } from "@/server/notifications";
import { clearedL1, isShortlistedStage, isStage, STAGE_LABEL, STAGES, type Stage } from "./stages";

export const ENGINE = "xs-hunt-standard";

type Tx = Prisma.TransactionClient | typeof prisma;

export interface ActiveRubric {
  id: string;
  version: number;
  data: RubricData;
}

const asData = (dimensions: unknown, custom: unknown): RubricData => ({ dimensions: dimensions as RubricData["dimensions"], custom: (custom ?? []) as RubricData["custom"] });

/** The job's current rubric. The first call creates version 1 from what the JD says. */
export async function ensureRubric(job: JobDetails, actorId?: string | null): Promise<ActiveRubric> {
  const latest = await prisma.evaluationRubric.findFirst({ where: { jobId: job.id }, orderBy: { version: "desc" } });
  if (latest) {
    const data = asData(latest.dimensions, latest.custom);
    if (!isLegacyRubric(data)) return { id: latest.id, version: latest.version, data };
    // A rubric of the previous format: save the standard one as the next version (older versions and their evaluations are kept).
    const raw = await prisma.jobDescription.findUnique({ where: { id: job.id }, select: { rawText: true } });
    const upgraded = upgradeRubric(data, { ...job, rawText: raw?.rawText ?? null });
    try {
      const created = await prisma.evaluationRubric.create({ data: { jobId: job.id, version: latest.version + 1, dimensions: upgraded.dimensions as unknown as Prisma.InputJsonValue, custom: upgraded.custom as unknown as Prisma.InputJsonValue, notes: "Standard rubric applied (skills 30, experience 20, responsibilities 15, projects 15, education 5, tools 10, soft skills 5). Re-score to apply.", createdById: actorId ?? null } });
      return { id: created.id, version: created.version, data: upgraded };
    } catch {
      const again = await prisma.evaluationRubric.findFirstOrThrow({ where: { jobId: job.id }, orderBy: { version: "desc" } });
      return { id: again.id, version: again.version, data: asData(again.dimensions, again.custom) };
    }
  }
  const raw = await prisma.jobDescription.findUnique({ where: { id: job.id }, select: { rawText: true } });
  const data = defaultRubric({ ...job, rawText: raw?.rawText ?? null });
  try {
    const created = await prisma.evaluationRubric.create({ data: { jobId: job.id, version: 1, dimensions: data.dimensions as unknown as Prisma.InputJsonValue, custom: data.custom as unknown as Prisma.InputJsonValue, notes: "Created from the job description", createdById: actorId ?? null } });
    return { id: created.id, version: 1, data };
  } catch {
    // Two requests created version 1 at once: the other one won.
    const again = await prisma.evaluationRubric.findFirstOrThrow({ where: { jobId: job.id }, orderBy: { version: "desc" } });
    return { id: again.id, version: again.version, data: asData(again.dimensions, again.custom) };
  }
}

export async function listRubricVersions(jobId: string) {
  const rows = await prisma.evaluationRubric.findMany({ where: { jobId }, orderBy: { version: "desc" }, take: 50, select: { id: true, version: true, notes: true, createdAt: true, createdById: true } });
  return rows;
}

/** Saves a NEW version of the rubric (older versions and their evaluations are kept). */
export async function saveRubric(job: JobDetails, input: unknown, actorId: string, notes?: string): Promise<ActiveRubric> {
  const current = await ensureRubric(job, actorId);
  const data = sanitizeRubric(input, current.data);
  const created = await prisma.evaluationRubric.create({
    data: { jobId: job.id, version: current.version + 1, dimensions: data.dimensions as unknown as Prisma.InputJsonValue, custom: data.custom as unknown as Prisma.InputJsonValue, notes: notes?.slice(0, 300) ?? null, createdById: actorId },
  });
  await recordEvent({ organizationId: job.organizationId, jobId: job.id, kind: "rubric", actorId, data: { version: created.version } });
  return { id: created.id, version: created.version, data };
}

export async function recordEvent(e: { organizationId: string; jobId?: string | null; candidateId?: string | null; matchId?: string | null; kind: string; fromStage?: string | null; toStage?: string | null; actorId?: string | null; data?: Record<string, unknown> }, tx: Tx = prisma) {
  await tx.pipelineEvent.create({
    data: { organizationId: e.organizationId, jobId: e.jobId ?? null, candidateId: e.candidateId ?? null, matchId: e.matchId ?? null, kind: e.kind, fromStage: e.fromStage ?? null, toStage: e.toStage ?? null, actorId: e.actorId ?? null, data: (e.data ?? {}) as Prisma.InputJsonValue },
  });
}

const noteOf = (r: EvaluationResult) => (r.concerns[0] ? `${r.strengths[0] ?? ""}${r.strengths[0] ? " | " : ""}Concern: ${r.concerns[0]}` : (r.strengths[0] ?? r.missingInfo.length ? `Missing: ${r.missingInfo.slice(0, 3).join(", ")}` : null)) ?? null;

/**
 * Evaluates one candidate for one job under the given rubric, stores the evaluation in the history, and refreshes the job's match row
 * (score, tier, matched/missing skills). A recruiter override and the stage are never touched.
 */
export async function evaluateAndStore(p: { job: JobDetails; rubric: ActiveRubric; candidateId: string; facts: CandidateFacts; engine?: string; ai?: boolean; /** The analysis of a FULL LinkedIn profile: blended into the score and kept next to the evaluation. */ linkedin?: LinkedInAnalysis }): Promise<{ evaluationId: string; result: EvaluationResult; matchId: string; engine: string; aiError?: string }> {
  // Every candidate is judged by the AI against the JD and rubric (the HR's own key first); the rule engine is the labelled fallback.
  const judged = await judgeCandidate({ ...scoringJob(p.job), description: p.job.description }, p.rubric.data, p.facts, { ai: p.ai });
  // A full LinkedIn profile is ranked half by the standard evaluation, half by the LinkedIn analyzer (roles, relevant years, work mode and location).
  const blend = p.linkedin ? blendLinkedIn(judged.result, p.linkedin) : null;
  const result = blend ? blend.result : judged.result;
  const engine = p.engine ?? judged.engine;
  const evaluation = await prisma.candidateEvaluation.create({
    data: {
      organizationId: p.job.organizationId, jobId: p.job.id, candidateId: p.candidateId, rubricId: p.rubric.id, rubricVersion: p.rubric.version,
      total: result.total, tier: result.tier, evidenceCoverage: result.evidenceCoverage,
      dimensions: { ...result.dimensions, _meta: { band: result.band, mustHaveCoverage: result.mustHaveCoverage, summary: judged.summary || undefined, aiError: judged.aiError, recruiterSummary: result.recruiterSummary || undefined, rubricScore: result.rubricScore, holisticScore: result.holisticScore, blend: result.holisticScore === null ? null : { rubric: 75, holistic: 25 }, linkedin: p.linkedin ? { ...p.linkedin, blended: blend?.blended ?? false, share: blend?.blended ? Math.round(LINKEDIN_SHARE * 100) : 0 } : undefined } } as unknown as Prisma.InputJsonValue,
      strengths: result.strengths, concerns: result.concerns, missingInfo: result.missingInfo, engine,
    },
    select: { id: true },
  });
  const data = { status: "completed" as const, score: result.total, tier: result.tier, rubricVersion: p.rubric.version, latestEvaluationId: evaluation.id, matchedSkills: result.matchedSkills, missingSkills: result.missingSkills, model: engine, note: judged.summary ? judged.summary.slice(0, 300) : noteOf(result), error: null };
  const match = await prisma.matchScore.upsert({
    where: { jobId_candidateId: { jobId: p.job.id, candidateId: p.candidateId } },
    create: { jobId: p.job.id, candidateId: p.candidateId, stage: "sourced", ...data },
    update: data,
    select: { id: true, stage: true },
  });
  if (match.stage === "new") await prisma.matchScore.update({ where: { id: match.id }, data: { stage: "sourced", stageChangedAt: new Date() } });
  return { evaluationId: evaluation.id, result, matchId: match.id, engine, aiError: judged.aiError };
}

/**
 * Scores a candidate's RESUME against the job and stores it NEXT TO the profile score: `resumeScore` / `resumeTier` on the match and a "resume"
 * evaluation in the history. The profile score (`score`), the stage and any override are never touched, and the two are never combined.
 * Returns null when the resume has too little text to judge.
 */
export async function scoreResume(p: { job: JobDetails; rubric: ActiveRubric; candidateId: string; resumeText: string; ai?: boolean }): Promise<{ resumeScore: number; tier: string; engine: string; summary: string } | null> {
  const text = p.resumeText.replace(/\s+/g, " ").trim();
  if (text.length < 200) return null;
  const row = await prisma.candidate.findUnique({ where: { id: p.candidateId }, select: { name: true, headline: true, skills: true, experienceYears: true, ctc: true, noticePeriod: true, location: true, bio: true, profileText: true, resumeText: true } });
  if (!row) return null;
  const judged = await judgeCandidate({ ...scoringJob(p.job), description: p.job.description }, p.rubric.data, factsForResume(row, text), { ai: p.ai, basis: "resume" });
  const result = judged.result;
  const evaluation = await prisma.candidateEvaluation.create({
    data: {
      organizationId: p.job.organizationId, jobId: p.job.id, candidateId: p.candidateId, rubricId: p.rubric.id, rubricVersion: p.rubric.version, basis: "resume",
      total: result.total, tier: result.tier, evidenceCoverage: result.evidenceCoverage,
      dimensions: { ...result.dimensions, _meta: { band: result.band, mustHaveCoverage: result.mustHaveCoverage, summary: judged.summary || undefined, aiError: judged.aiError, recruiterSummary: result.recruiterSummary || undefined, rubricScore: result.rubricScore, holisticScore: result.holisticScore, blend: result.holisticScore === null ? null : { rubric: 75, holistic: 25 }, textLen: text.length, basis: "resume" } } as unknown as Prisma.InputJsonValue,
      strengths: result.strengths, concerns: result.concerns, missingInfo: result.missingInfo, engine: judged.engine,
    },
    select: { id: true },
  });
  await prisma.matchScore.updateMany({ where: { jobId: p.job.id, candidateId: p.candidateId }, data: { resumeScore: result.total, resumeTier: result.tier, resumeScoredAt: new Date(), latestResumeEvaluationId: evaluation.id } });
  return { resumeScore: result.total, tier: result.tier, engine: judged.engine, summary: judged.summary };
}

/** Re-evaluates every candidate of a job under the CURRENT rubric (used after the rubric changes, when the recruiter asks for it). */
export async function rescoreJob(job: JobDetails, actorId: string | null, limit = 200): Promise<{ rescored: number }> {
  const rubric = await ensureRubric(job, actorId);
  const matches = await prisma.matchScore.findMany({
    where: { jobId: job.id },
    take: limit,
    select: { candidate: { select: { id: true, sources: true, name: true, headline: true, skills: true, experienceYears: true, ctc: true, noticePeriod: true, location: true, bio: true, profileText: true, resumeText: true } } },
  });
  let rescored = 0;
  for (const { candidate } of matches) {
    const captured = await prisma.capturedCandidate.findFirst({ where: { jobId: job.id, candidateId: candidate.id }, orderBy: { capturedAt: "desc" }, select: { rawText: true, parsed: true } });
    const base = factsFromCandidateRow(candidate, { includeResume: !candidate.sources.includes("naukri") });
    const parsed = (captured?.parsed ?? null) as Partial<CandidateFacts> & { noticeDays?: number; education?: string; prefLocations?: string; expectedCtcLpa?: number } | null;
    const facts: CandidateFacts = captured
      ? { ...base, text: `${captured.rawText}\n${base.text}`.slice(0, 20_000), education: parsed?.education || undefined, prefLocations: parsed?.prefLocations || undefined, expectedCtcLpa: typeof parsed?.expectedCtcLpa === "number" && parsed.expectedCtcLpa >= 0 ? parsed.expectedCtcLpa : null }
      : base;
    // A LinkedIn person with a captured full profile keeps being ranked with the LinkedIn analysis (otherwise a re-score would quietly drop it).
    const li = candidate.sources.includes("linkedin") ? await analysisFor(job, candidate.id) : null;
    await evaluateAndStore({ job, rubric, candidateId: candidate.id, facts: li ? { ...facts, text: `${facts.text}\n${analysisDigest(li)}`.slice(0, 22_000) } : facts, linkedin: li ?? undefined });
    rescored += 1;
  }
  await recordEvent({ organizationId: job.organizationId, jobId: job.id, kind: "rescore", actorId, data: { rubricVersion: rubric.version, rescored } });
  return { rescored };
}

/**
 * Moves a match to another status. Rejection needs a reason. Logs the change; keeps the legacy `shortlisted` flag in step.
 * Two side effects the HR asked for: a candidate who CLEARS L1 (moves to L2 or later) is added to the internal database, and shortlisting someone
 * returns a reminder to keep their status up to date (optional: it only links to the status panel).
 */
export async function moveStage(p: { organizationId: string; viewer?: Viewer; matchId: string; to: string; actorId: string; reason?: string | null }): Promise<{ from: string; to: Stage; addedToDatabase?: boolean; notification?: NotificationDto | null }> {
  if (!isStage(p.to)) throw new Error(`Unknown stage "${p.to}". Use one of: ${STAGES.join(", ")}`);
  if (p.to === "rejected" && !p.reason?.trim()) throw new Error("A rejection needs a reason.");
  const match = await prisma.matchScore.findFirst({
    where: { id: p.matchId, job: p.viewer ? jobScope(p.viewer) : { organizationId: p.organizationId } },
    select: { id: true, stage: true, jobId: true, candidateId: true, candidate: { select: { name: true, internalDbAt: true } }, job: { select: { title: true, clientName: true } } },
  });
  if (!match) throw new Error("Candidate not found in this organization.");
  if (match.stage === p.to) return { from: match.stage, to: p.to };
  let addedToDatabase = false;
  await prisma.$transaction(async (tx) => {
    await tx.matchScore.update({ where: { id: match.id }, data: { stage: p.to, stageChangedAt: new Date(), shortlisted: isShortlistedStage(p.to), rejectionReason: p.to === "rejected" ? p.reason!.trim().slice(0, 500) : null } });
    await recordEvent({ organizationId: p.organizationId, jobId: match.jobId, candidateId: match.candidateId, matchId: match.id, kind: "stage", fromStage: match.stage, toStage: p.to, actorId: p.actorId, data: p.reason ? { reason: p.reason.slice(0, 500) } : {} }, tx);
    // Cleared L1 = the candidate is worth keeping: into the internal database (once; later rounds keep the first entry).
    if (clearedL1(p.to) && !match.candidate.internalDbAt) {
      await tx.candidate.update({ where: { id: match.candidateId }, data: { internalDbAt: new Date(), internalDbJobId: match.jobId } });
      await recordEvent({ organizationId: p.organizationId, jobId: match.jobId, candidateId: match.candidateId, matchId: match.id, kind: "internal_db", actorId: p.actorId, data: { stage: p.to } }, tx);
      addedToDatabase = true;
    }
  });
  const who = match.candidate.name ?? "The candidate";
  let notification: NotificationDto | null = null;
  if (p.to === "shortlisted") {
    notification = await notify({
      organizationId: p.organizationId, recruiterId: p.actorId, kind: "status_reminder", tone: "info",
      title: `${who} is shortlisted`,
      body: `Keep ${who}'s status up to date as the process moves (screening, shared with the client, L1, L2 ...). Only if you want to: it takes a click.`,
      href: `/jobs/${match.jobId}?candidate=${match.id}`,
    });
  } else if (addedToDatabase) {
    notification = await notify({
      organizationId: p.organizationId, recruiterId: p.actorId, kind: "internal_db", tone: "ok",
      title: `${who} was added to the internal database`,
      body: `They cleared L1 (now ${STAGE_LABEL[p.to]}) for ${match.job.title}${match.job.clientName ? ` (${match.job.clientName})` : ""}.`,
      href: `/talent-pool`,
    });
  }
  return { from: match.stage, to: p.to, ...(addedToDatabase ? { addedToDatabase } : {}), ...(notification ? { notification } : {}) };
}

// ------------------------------------------------------------------------------------------------ identity (database)

/**
 * The same person was seen again (another search, another page): the link of THIS sighting is the freshest one, so it replaces the saved current link
 * (the original stays) and the check time moves. Without this, a person already captured would keep an old, expired search link forever.
 */
export async function refreshSeenLink(db: Tx, p: { organizationId: string; candidateId: string; source: string; url: string }): Promise<void> {
  const rec = await db.candidateSource.findFirst({ where: { organizationId: p.organizationId, candidateId: p.candidateId, source: p.source }, select: { id: true, originalUrl: true, refs: true } });
  if (!rec) return;
  const refs = { ...((rec.refs ?? {}) as Record<string, string>), ...refsFromUrl(p.url) };
  await db.candidateSource.update({ where: { id: rec.id }, data: { profileUrl: p.url, originalUrl: rec.originalUrl ?? p.url, refs: refs as Prisma.InputJsonValue, urlStatus: "ok", urlCheckedAt: new Date(), lastSeenAt: new Date() } });
}

export interface ResolveInput extends IdentityProbe {
  organizationId: string;
  source: string;
  externalId: string;
  headline?: string | null;
  data?: Record<string, unknown>;
  /** The job the person is first sourced for (kept with the profile references). */
  jobId?: string | null;
  /** The site's own stable id of the person (Shine candidate id): kept with the profile references so the same person can always be found again. */
  siteId?: string | null;
}

/**
 * Finds or creates the ONE Candidate for a person and records which source saw them. Returns the candidate id and why it matched.
 */
export async function resolveCandidate(input: ResolveInput, db: Tx = prisma): Promise<{ candidateId: string; created: boolean; matchedBy: MatchReason | "source_id" | null; merged: boolean }> {
  const org = input.organizationId;
  const existingSource = await db.candidateSource.findUnique({ where: { organizationId_source_externalId: { organizationId: org, source: input.source, externalId: input.externalId } }, select: { candidateId: true } });
  let candidateId = existingSource?.candidateId ?? null;
  let matchedBy: MatchReason | "source_id" | null = existingSource ? "source_id" : null;

  if (!candidateId) {
    // Narrow the pool in SQL (same org, shares an identifier), then decide with the pure matcher.
    const emails = (input.emails ?? []).map(normEmail);
    const phones = (input.phones ?? []).map(normPhone).filter((p): p is string => p !== null);
    const or: Prisma.CandidateWhereInput[] = [];
    if (emails.length) or.push({ emails: { hasSome: emails } });
    if (input.profileUrl) or.push({ profileUrl: input.profileUrl });
    if (input.name && input.company) or.push({ name: { equals: input.name, mode: "insensitive" } });
    const pool = or.length ? await db.candidate.findMany({ where: { organizationId: org, OR: or }, take: 50, select: { id: true, name: true, emails: true, phoneNumbers: true, phone: true, profileUrl: true, headline: true, experienceYears: true } }) : [];
    const phonePool = phones.length ? await db.candidate.findMany({ where: { organizationId: org, OR: phones.map((p) => ({ phoneNumbers: { has: `+91${p}` } })) }, take: 20, select: { id: true, name: true, emails: true, phoneNumbers: true, phone: true, profileUrl: true, headline: true, experienceYears: true } }) : [];
    const known = [...pool, ...phonePool].map((c) => ({ id: c.id, name: c.name, emails: c.emails, phones: [...c.phoneNumbers, ...(c.phone ? [c.phone] : [])], profileUrl: c.profileUrl, company: / at (.+)$/i.exec(c.headline ?? "")?.[1] ?? null, expYears: c.experienceYears }));
    const found = findIdentity(known, input);
    if (found) {
      candidateId = found.id;
      matchedBy = found.reason;
    }
  }

  const created = candidateId === null;
  const now = new Date();
  if (!candidateId) {
    const row = await db.candidate.create({
      data: { organizationId: org, source: input.source, primarySource: input.source, sources: [input.source], login: input.externalId, name: input.name ?? null, profileUrl: input.profileUrl ?? "", headline: input.headline ?? null, emails: input.emails ?? [], phoneNumbers: input.phones ?? [] },
      select: { id: true },
    });
    candidateId = row.id;
  }
  const had = created ? [] : ((await db.candidate.findUnique({ where: { id: candidateId }, select: { sources: true } }))?.sources ?? []);
  const merged = !created && !had.includes(input.source);
  if (merged) await db.candidate.update({ where: { id: candidateId }, data: { sources: [...had, input.source] } });
  await db.candidateSource.upsert({
    where: { organizationId_source_externalId: { organizationId: org, source: input.source, externalId: input.externalId } },
    create: { organizationId: org, candidateId, source: input.source, externalId: input.externalId, profileUrl: input.profileUrl ?? null, originalUrl: input.profileUrl ?? null, refs: { ...refsFromUrl(input.profileUrl), ...(input.siteId ? { candidateId: input.siteId } : {}) } as Prisma.InputJsonValue, urlStatus: input.profileUrl ? "ok" : "unknown", urlCheckedAt: input.profileUrl ? now : null, firstJobId: input.jobId ?? null, data: (input.data ?? {}) as Prisma.InputJsonValue },
    update: { lastSeenAt: now, profileUrl: input.profileUrl ?? undefined, data: (input.data ?? {}) as Prisma.InputJsonValue },
  });
  // The permanent references: the original link and the person's identity references are kept (never overwritten, only added to), and a link seen
  // NOW is a fresh one. A link already known to be expired stays expired until a verified replacement arrives.
  if (input.profileUrl) {
    const src = await db.candidateSource.findUnique({ where: { organizationId_source_externalId: { organizationId: org, source: input.source, externalId: input.externalId } }, select: { id: true, originalUrl: true, refs: true, urlStatus: true, firstJobId: true } });
    if (src) {
      const refs = { ...((src.refs ?? {}) as Record<string, string>), ...refsFromUrl(input.profileUrl), ...(input.siteId ? { candidateId: input.siteId } : {}) };
      await db.candidateSource.update({ where: { id: src.id }, data: { originalUrl: src.originalUrl ?? input.profileUrl, refs: refs as Prisma.InputJsonValue, firstJobId: src.firstJobId ?? input.jobId ?? null, urlStatus: "ok", urlCheckedAt: now } });
    }
  }
  return { candidateId, created, matchedBy, merged };
}
