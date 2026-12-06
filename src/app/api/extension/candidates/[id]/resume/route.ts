import { NextResponse } from "next/server";
import { ApiError } from "@/server/api/http";
import { uuidSchema } from "@/server/api/guards";
import { extensionRoute } from "@/server/extension/route";
import { attachResume } from "@/server/hunt/attachResume";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;
type RouteContext = { params: Promise<{ id: string }> };

/**
 * POST /api/extension/candidates/:id/resume (multipart: file, jobId?) - stores the resume file with the candidate and reads phone/e-mail from it.
 * With `jobId` the resume is also scored against that job (`resumeScore`, kept next to the profile score and never combined with it).
 */
export async function POST(request: Request, context: RouteContext): Promise<Response> {
  return extensionRoute(request, async (recruiter) => {
    const id = uuidSchema.parse((await context.params).id);
    const form = await request.formData().catch(() => {
      throw new ApiError(400, "Upload the resume as multipart form data.");
    });
    const file = form.get("file");
    if (!(file instanceof File)) throw new ApiError(400, "No resume file received.");
    const jobId = form.get("jobId");
    return NextResponse.json(await attachResume(recruiter, id, file, typeof jobId === "string" && /^[0-9a-f-]{36}$/i.test(jobId) ? jobId : null));
  });
}
