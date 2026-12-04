import { createHash } from "node:crypto";
import { jobWhere as jobScope } from "@/server/access";
import { ApiError } from "@/server/api/http";
import { prisma } from "@/server/db";
import { extractContacts } from "@/server/extension/contacts";
import type { JobDetails } from "@/server/repositories/jobRepository";
import type { RecruiterContext } from "@/server/repositories/recruiterRepository";
import { fileToText } from "@/server/files/parse";
import type { CandidateFacts } from "./evaluate";
import { factsFromCandidateRow } from "./facts";
import { guessNameFromResume } from "./resumeName";
import { storeResumeFile } from "./resumes";
import { ensureRubric, evaluateAndStore, recordEvent, resolveCandidate, scoreResume, type ActiveRubric } from "./store";

export interface DropOutcome {
  candidateId: string;
  name: string | null;
  /** true = this CV created a new candidate in the pipeline; false = it was attached to an existing one. */
  created: boolean;
  matchedBy: string | null;
  duplicateFile: boolean;
  fileName: string;
  /** Resume score = 50 % rubric + 50 % AI JD matching. Null when the CV text could not be read or the score failed. */
  resumeScore: number | null;
  resumeTier: string | null;
  /** Profile score (same 50 / 50 blend), computed in parallel. Null for a candidate that has no profile text yet. */
  profileScore: number | null;
  profileTier: string | null;
  summary: string;
  phone: string | null;
  email: string | null;
  note: string | null;
}

const ROW = { id: true, name: true, headline: true, skills: true, experienceYears: true, ctc: true, noticePeriod: true, location: true, bio: true, profileText: true, resumeText: true, sources: true, phone: true, emails: true, phoneNumbers: true } as const;

/** Same facts the "re-evaluate job" flow uses for a PROFILE score: the captured profile text plus the saved fields, never the CV. */
async function profileFacts(job: JobDetails, row: NonNullable<Awaited<ReturnType<typeof loadRow>>>): Promise<CandidateFacts> {
  const base = factsFromCandidateRow(row, { includeResume: false });
  const captured = await prisma.capturedCandidate.findFirst({ where: { jobId: job.id, candidateId: row.id }, orderBy: { capturedAt: "desc" }, select: { rawText: true, parsed: true } });
  if (!captured) return base;
  const parsed = (captured.parsed ?? null) as { education?: string; prefLocations?: string; expectedCtcLpa?: number } | null;
  return {
    ...base,
    text: `${captured.rawText}\n${base.text}`.slice(0, 20_000),
    education: parsed?.education || undefined,
    prefLocations: parsed?.prefLocations || undefined,
    expectedCtcLpa: typeof parsed?.expectedCtcLpa === "number" && parsed.expectedCtcLpa >= 0 ? parsed.expectedCtcLpa : null,
  };
}

const loadRow = (id: string) => prisma.candidate.findUnique({ where: { id }, select: ROW });

/**
 * A CV the HR dragged into the extension.
 *  1. The file is stored with a candidate: the one the HR had open (`candidateId`), else the same person already in the org (e-mail / phone match), else a new candidate in this job's pipeline.
 *  2. The CV is scored against the job's JD and rubric, and - IN PARALLEL - the candidate's profile is scored too. Both scores are 50 % rubric + 50 % AI JD matching.
 *  3. The sort key (rankScore) becomes the CV score, so the best CV-matched candidates rise to the top of the pipeline.
 */
export async function ingestDroppedResume(p: {
  recruiter: RecruiterContext;
  job: JobDetails;
  buffer: Buffer;
  fileName: string;
  kind: string;
  candidateId?: string | null;
}): Promise<DropOutcome> {
  const { recruiter, job } = p;
  const text = (await fileToText(`resume.${p.kind}`, p.buffer).catch(() => "")).slice(0, 200_000);
  const readable = text.replace(/\s+/g, " ").trim().length >= 200;
  const found = extractContacts(text);
  const phone = found.phones[0] ?? null;
  const email = found.emails[0] ?? null;

  // 1. Which candidate does this CV belong to?
  let candidateId = p.candidateId ?? null;
  let created = false;
  let matchedBy: string | null = null;
  if (candidateId) {
    const owned = await prisma.candidate.findFirst({ where: { id: candidateId, matchScores: { some: { job: jobScope(recruiter) } } }, select: { id: true } });
    if (!owned) throw new ApiError(404, "Candidate not found.");
  } else {
    const name = guessNameFromResume(text);
    const resolved = await resolveCandidate({
      organizationId: recruiter.organizationId,
      source: "resume_drop",
      externalId: `drop:${createHash("sha256").update(p.buffer).digest("hex").slice(0, 32)}`,
      name,
      emails: found.emails.slice(0, 5),
      phones: found.phones.slice(0, 5),
      headline: null,
    });
    candidateId = resolved.candidateId;
    created = resolved.created;
    matchedBy = resolved.matchedBy;
  }

  // The job's match row must exist before the two scores run side by side (both update it).
  await prisma.matchScore.upsert({
    where: { jobId_candidateId: { jobId: job.id, candidateId } },
    create: { jobId: job.id, candidateId, stage: "sourced", status: "completed" },
    update: {},
  });

  // 2. Store the file and read contact details from it.
  const stored = await storeResumeFile({
    organizationId: recruiter.organizationId,
    candidateId,
    buffer: p.buffer,
    fileName: p.fileName,
    fileType: p.kind,
    text: text || null,
    origin: "manual",
    actorId: recruiter.id,
  });
  const before = await loadRow(candidateId);
  if (!before) throw new ApiError(404, "Candidate not found.");
  const name = before.name ?? guessNameFromResume(text);
  await prisma.candidate.update({
    where: { id: candidateId },
    data: {
      ...(name && !before.name ? { name } : {}),
      ...(phone && !before.phone ? { phone, phoneSource: "cv", phoneNumbers: [...new Set([...before.phoneNumbers, phone])] } : {}),
      ...(email && !before.emails.includes(email) ? { emails: [...before.emails, email] } : {}),
    },
  });

  if (!readable) {
    return { candidateId, name, created, matchedBy, duplicateFile: stored.duplicate, fileName: p.fileName, resumeScore: null, resumeTier: null, profileScore: null, profileTier: null, summary: "", phone: before.phone ?? phone, email: before.emails[0] ?? email, note: "The CV was saved, but no readable text was found in it (a scanned image?), so it could not be scored. Upload a text PDF or DOCX." };
  }

  // 3. Resume score and profile score, in parallel. Each is 50 % rubric + 50 % AI JD matching (see RUBRIC_SHARE).
  const rubric: ActiveRubric = await ensureRubric(job, recruiter.id);
  const row = (await loadRow(candidateId))!;
  const hasProfile = Boolean(row.profileText || row.bio);
  const [resume, profile] = await Promise.all([
    scoreResume({ job, rubric, candidateId, resumeText: text }).catch(() => null),
    hasProfile ? profileFacts(job, row).then((facts) => evaluateAndStore({ job, rubric, candidateId: candidateId!, facts })).catch(() => null) : Promise.resolve(null),
  ]);

  // Both writers touch the same match row, so the sort key is set once, here: the CV score when there is one, else the profile score.
  const rankScore = resume?.resumeScore ?? profile?.result.total ?? null;
  if (rankScore !== null) await prisma.matchScore.updateMany({ where: { jobId: job.id, candidateId }, data: { rankScore } });
  await recordEvent({ organizationId: recruiter.organizationId, jobId: job.id, candidateId, kind: "resume_drop", actorId: recruiter.id, data: { fileName: p.fileName, created, resumeScore: resume?.resumeScore ?? null, profileScore: profile?.result.total ?? null } }).catch(() => undefined);

  return {
    candidateId,
    name,
    created,
    matchedBy,
    duplicateFile: stored.duplicate,
    fileName: p.fileName,
    resumeScore: resume?.resumeScore ?? null,
    resumeTier: resume?.tier ?? null,
    profileScore: profile?.result.total ?? null,
    profileTier: profile?.result.tier ?? null,
    summary: resume?.summary ?? "",
    phone: row.phone ?? phone,
    email: row.emails[0] ?? email,
    note: resume ? null : "The CV was saved, but scoring did not finish. Open the candidate in the platform and re-evaluate.",
  };
}
