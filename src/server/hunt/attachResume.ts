import { jobWhere as jobScope } from "@/server/access";
import { ApiError } from "@/server/api/http";
import { prisma } from "@/server/db";
import { extractContacts } from "@/server/extension/contacts";
import { MAX_UPLOAD_BYTES, fileToText } from "@/server/files/parse";
import { sniffResume } from "@/server/naukri/resumeFile";
import type { RecruiterContext } from "@/server/repositories/recruiterRepository";
import { findJobInOrganization } from "@/server/repositories/jobRepository";
import { storeResumeFile } from "./resumes";
import { ensureRubric, scoreResume } from "./store";

export interface AttachResult {
  resume: { fileName: string; duplicate: boolean };
  /** Resume Match Score against the job (null when no job was given, the resume has too little text, or scoring failed). Independent of the profile score. */
  resumeScore: number | null;
  resumeTier: string | null;
  phone: string | null;
  email: string | null;
  phoneFromCv: boolean;
}

/**
 * Stores an uploaded resume (PDF / DOC / DOCX, 10 MB) with a candidate, reads phone and e-mail from it and, with a job, scores it against that job.
 * Used by the extension (automatic download detection) AND by the web app (drag and drop), so both behave identically. The profile score is never touched.
 */
export async function attachResume(recruiter: RecruiterContext, candidateId: string, file: File, jobId?: string | null): Promise<AttachResult> {
  const candidate = await prisma.candidate.findFirst({
    where: { id: candidateId, matchScores: { some: { job: jobScope(recruiter) } } },
    select: { id: true, phone: true, emails: true, phoneNumbers: true },
  });
  if (!candidate) throw new ApiError(404, "Candidate not found.");
  if (file.size === 0) throw new ApiError(400, "The file is empty.");
  if (file.size > MAX_UPLOAD_BYTES) throw new ApiError(413, "The resume is larger than 10 MB.");
  const buffer = Buffer.from(await file.arrayBuffer());
  const kind = sniffResume(buffer, file.name);
  if (!kind) throw new ApiError(400, "That file is not a PDF/DOC/DOCX (Naukri may have returned a login page).");

  const text = (await fileToText(`resume.${kind}`, buffer).catch(() => "")).slice(0, 200_000) || null;
  const found = extractContacts(text);
  const phone = found.phones[0] ?? null;
  const email = found.emails[0] ?? null;
  const fileName = file.name.replace(/[^\w.\- \[\]]+/g, "").slice(0, 200) || `resume.${kind}`;
  const stored = await storeResumeFile({ organizationId: recruiter.organizationId, candidateId, buffer, fileName, fileType: kind, text, origin: "naukri", actorId: recruiter.id });
  await prisma.candidate.update({
    where: { id: candidateId },
    data: {
      ...(phone && !candidate.phone ? { phone, phoneSource: "cv", phoneNumbers: [...new Set([...candidate.phoneNumbers, phone])] } : {}),
      ...(email && !candidate.emails.includes(email) ? { emails: [...candidate.emails, email] } : {}),
    },
  });

  let resumeScore: number | null = null;
  let resumeTier: string | null = null;
  if (jobId && text) {
    const job = await findJobInOrganization(jobId, recruiter.organizationId, recruiter);
    if (job) {
      const existing = await prisma.matchScore.findUnique({ where: { jobId_candidateId: { jobId: job.id, candidateId } }, select: { resumeScore: true, resumeTier: true } });
      if (existing?.resumeScore != null && stored.duplicate) {
        resumeScore = existing.resumeScore;
        resumeTier = existing.resumeTier;
      } else {
        const scored = await scoreResume({ job, rubric: await ensureRubric(job, recruiter.id), candidateId, resumeText: text }).catch(() => null);
        resumeScore = scored?.resumeScore ?? null;
        resumeTier = scored?.tier ?? null;
      }
    }
  }
  return { resume: { fileName, duplicate: stored.duplicate }, resumeScore, resumeTier, phone: candidate.phone ?? phone, email: candidate.emails[0] ?? email, phoneFromCv: Boolean(phone && !candidate.phone) };
}
