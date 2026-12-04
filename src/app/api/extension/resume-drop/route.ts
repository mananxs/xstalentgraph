import { NextResponse } from "next/server";
import { ApiError } from "@/server/api/http";
import { uuidSchema } from "@/server/api/guards";
import { extensionRoute } from "@/server/extension/route";
import { MAX_UPLOAD_BYTES } from "@/server/files/parse";
import { ingestDroppedResume } from "@/server/hunt/resumeDrop";
import { sniffResume } from "@/server/naukri/resumeFile";
import { findJobInOrganization } from "@/server/repositories/jobRepository";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * POST /api/extension/resume-drop (multipart: file, jobId, candidateId?) - a CV the HR dragged into the extension by hand.
 * The CV is stored with the candidate (the one given, an existing match, or a new one in the job's pipeline) and scored against the JD
 * and rubric together with the profile score, in parallel (each 50 % rubric + 50 % AI JD matching).
 * This is the ONLY way a CV reaches the platform from the extension: it never downloads one from Naukri.
 */
export async function POST(request: Request): Promise<Response> {
  return extensionRoute(request, async (recruiter) => {
    const form = await request.formData().catch(() => {
      throw new ApiError(400, "Send the CV as multipart form data.");
    });
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) throw new ApiError(400, "No CV file received.");
    if (file.size > MAX_UPLOAD_BYTES) throw new ApiError(413, "The CV is larger than 10 MB.");
    const jobId = uuidSchema.parse(form.get("jobId"));
    const rawCandidate = form.get("candidateId");
    const candidateId = typeof rawCandidate === "string" && rawCandidate ? uuidSchema.parse(rawCandidate) : null;

    const job = await findJobInOrganization(jobId, recruiter.organizationId, recruiter);
    if (!job) throw new ApiError(404, "Job not found. Pick a job in the extension first.");

    const buffer = Buffer.from(await file.arrayBuffer());
    const kind = sniffResume(buffer, file.name);
    if (!kind) throw new ApiError(400, "That file is not a PDF, DOC, DOCX or TXT resume.");
    const fileName = file.name.replace(/[^\w.\- ]+/g, "").slice(0, 200) || `resume.${kind}`;

    const outcome = await ingestDroppedResume({ recruiter, job, buffer, fileName, kind, candidateId });
    return NextResponse.json({ ...outcome, webUrl: `/jobs/${job.id}` }, { status: outcome.created ? 201 : 200 });
  });
}
