import { jobWhere as jobScope } from "@/server/access";
import { NextResponse } from "next/server";
import { ApiError, handleRoute } from "@/server/api/http";
import { uuidSchema } from "@/server/api/guards";
import { requireRecruiter, requireWriter } from "@/server/auth";
import { attachResume } from "@/server/hunt/attachResume";
import { prisma } from "@/server/db";
import { MIME_TYPES } from "@/server/files/parse";
import { recordEvent } from "@/server/hunt/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
type RouteContext = { params: Promise<{ id: string }> };

const safeName = (name: string) => name.replace(/[^\w.\- ]+/g, "").trim() || "resume";

/**
 * GET /api/candidates/:id/resume[?download=1][&resumeId=]  - the stored original resume.
 * Only people who belong to one of the recruiter's organization's jobs can be read; every view/download is written to the audit log.
 */
export async function GET(request: Request, context: RouteContext): Promise<Response> {
  return handleRoute(async () => {
    const recruiter = await requireRecruiter();
    const id = uuidSchema.parse((await context.params).id);
    const url = new URL(request.url);
    const candidate = await prisma.candidate.findFirst({
      where: { id, matchScores: { some: { job: jobScope(recruiter) } } },
      select: { resumeData: true, resumeFileName: true, resumeFileType: true, resumeText: true },
    });
    if (!candidate) throw new ApiError(404, "Candidate not found.");
    const resumeId = url.searchParams.get("resumeId");
    const stored = await prisma.candidateResume.findFirst({ where: { candidateId: id, organizationId: recruiter.organizationId, ...(resumeId ? { id: uuidSchema.parse(resumeId) } : {}) }, orderBy: { createdAt: "desc" } });
    const storedFile = stored ? { type: stored.fileType, name: stored.fileName } : candidate.resumeData ? { type: candidate.resumeFileType ?? "pdf", name: candidate.resumeFileName ?? "resume" } : null;
    const storedText = stored?.text ?? candidate.resumeText ?? "";
    // ?meta=1: what is stored, without sending the file (the card decides how to show it: a PDF inline, a Word file as its text).
    if (url.searchParams.get("meta") === "1") {
      if (!storedFile && !storedText) throw new ApiError(404, "No resume is stored for this candidate yet.");
      return NextResponse.json({ hasFile: Boolean(storedFile), fileName: storedFile?.name ?? null, fileType: storedFile?.type ?? null, hasText: storedText.length > 0, chars: storedText.length });
    }
    // ?text=1: the resume's text for the in-page preview (never triggers a browser download).
    if (url.searchParams.get("text") === "1") {
      if (!storedText) throw new ApiError(404, "No resume text is stored for this candidate.");
      await recordEvent({ organizationId: recruiter.organizationId, candidateId: id, kind: "resume_view", actorId: recruiter.id, data: { what: "text" } }).catch(() => {});
      return new NextResponse(storedText, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
    }
    const download = url.searchParams.get("download") === "1";
    const audit = (what: string) => recordEvent({ organizationId: recruiter.organizationId, candidateId: id, kind: download ? "resume_download" : "resume_view", actorId: recruiter.id, data: { what } }).catch(() => {});

    const file = stored ? { data: stored.data, type: stored.fileType, name: stored.fileName } : candidate.resumeData ? { data: candidate.resumeData, type: candidate.resumeFileType ?? "pdf", name: candidate.resumeFileName ?? "resume" } : null;
    if (file) {
      await audit(file.name);
      return new NextResponse(new Uint8Array(file.data), {
        headers: {
          "Content-Type": MIME_TYPES[file.type] ?? "application/octet-stream",
          "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${safeName(file.name)}"`,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    const text = stored?.text ?? candidate.resumeText;
    if (text) {
      await audit("text");
      return new NextResponse(text, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store" } });
    }
    throw new ApiError(404, "No resume is stored for this candidate yet. Request it from the candidate card; it is only retrieved after you approve.");
  });
}

/**
 * POST /api/candidates/:id/resume (multipart: file, jobId?) - a resume dragged into XS-Hunt by the recruiter (PDF / DOCX). Stored with the candidate and,
 * with `jobId`, scored against that job as the Resume Match Score (separate from the profile score).
 */
export async function POST(request: Request, context: RouteContext): Promise<Response> {
  return handleRoute(async () => {
    const recruiter = await requireWriter();
    const id = uuidSchema.parse((await context.params).id);
    const form = await request.formData().catch(() => {
      throw new ApiError(400, "Upload the resume as multipart form data.");
    });
    const file = form.get("file");
    if (!(file instanceof File)) throw new ApiError(400, "No resume file received.");
    const jobId = form.get("jobId");
    const result = await attachResume(recruiter, id, file, typeof jobId === "string" && /^[0-9a-f-]{36}$/i.test(jobId) ? jobId : null);
    await recordEvent({ organizationId: recruiter.organizationId, candidateId: id, kind: "resume_upload", actorId: recruiter.id, data: { what: result.resume.fileName } }).catch(() => {});
    return NextResponse.json(result);
  });
}
