import { jobWhere as jobScope } from "@/server/access";
import { NextResponse } from "next/server";
import { ApiError } from "@/server/api/http";
import { uuidSchema } from "@/server/api/guards";
import { prisma } from "@/server/db";
import { extractContacts } from "@/server/extension/contacts";
import { extensionRoute } from "@/server/extension/route";
import { MAX_UPLOAD_BYTES, fileToText } from "@/server/files/parse";
import { sniffResume } from "@/server/naukri/resumeFile";
import { storeResumeFile } from "@/server/hunt/resumes";
import { ensureRubric, scoreResume } from "@/server/hunt/store";
import { findJobInOrganization } from "@/server/repositories/jobRepository";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;
type RouteContext = { params: Promise<{ id: string }> };

/**
 * POST /api/extension/candidates/:id/resume (multipart: file, jobId?) - stores the CV file with the candidate and reads phone/e-mail from it.
 * With `jobId` the CV is also scored against that job (`resumeScore`, kept next to the profile score) unless it already was.
 */
export async function POST(request: Request, context: RouteContext): Promise<Response> {
  return extensionRoute(request, async (recruiter) => {
    const id = uuidSchema.parse((await context.params).id);
    const candidate = await prisma.candidate.findFirst({
      where: { id, matchScores: { some: { job: jobScope(recruiter) } } },
      select: { id: true, phone: true, emails: true, phoneNumbers: true, resumeText: true },
    });
    if (!candidate) throw new ApiError(404, "Candidate not found.");

    const form = await request.formData().catch(() => {
      throw new ApiError(400, "Upload the CV as multipart form data.");
    });
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) throw new ApiError(400, "No CV file received.");
    if (file.size > MAX_UPLOAD_BYTES) throw new ApiError(413, "The CV is larger than 10 MB.");
    const buffer = Buffer.from(await file.arrayBuffer());
    const kind = sniffResume(buffer, file.name);
    if (!kind) throw new ApiError(400, "That file is not a PDF/DOC/DOCX (Naukri may have returned a login page).");

    const text = (await fileToText(`resume.${kind}`, buffer).catch(() => "")).slice(0, 200_000) || null;
    const found = extractContacts(text);
    const phone = found.phones[0] ?? null;
    const email = found.emails[0] ?? null;
    const fileName = file.name.replace(/[^\w.\- ]+/g, "").slice(0, 200) || `resume.${kind}`;
    const stored = await storeResumeFile({ organizationId: recruiter.organizationId, candidateId: id, buffer, fileName, fileType: kind, text, origin: "naukri", actorId: recruiter.id });
    await prisma.candidate.update({
      where: { id },
      data: {
        ...(phone && !candidate.phone ? { phone, phoneSource: "cv", phoneNumbers: [...new Set([...candidate.phoneNumbers, phone])] } : {}),
        ...(email && !candidate.emails.includes(email) ? { emails: [...candidate.emails, email] } : {}),
      },
    });
    // Score the CV against the job (once: a duplicate upload of an already scored CV costs no AI call).
    let resumeScore: number | null = null;
    let resumeTier: string | null = null;
    const jobId = form.get("jobId");
    if (typeof jobId === "string" && /^[0-9a-f-]{36}$/i.test(jobId) && text) {
      const job = await findJobInOrganization(jobId, recruiter.organizationId, recruiter);
      if (job) {
        const existing = await prisma.matchScore.findUnique({ where: { jobId_candidateId: { jobId: job.id, candidateId: id } }, select: { resumeScore: true, resumeTier: true } });
        if (existing?.resumeScore != null && stored.duplicate) {
          resumeScore = existing.resumeScore;
          resumeTier = existing.resumeTier;
        } else {
          const scored = await scoreResume({ job, rubric: await ensureRubric(job, recruiter.id), candidateId: id, resumeText: text }).catch(() => null);
          resumeScore = scored?.resumeScore ?? null;
          resumeTier = scored?.tier ?? null;
        }
      }
    }
    return NextResponse.json({ resume: { fileName, duplicate: stored.duplicate }, resumeScore, resumeTier, phone: candidate.phone ?? phone, email: candidate.emails[0] ?? email, phoneFromCv: Boolean(phone && !candidate.phone) });
  });
}
