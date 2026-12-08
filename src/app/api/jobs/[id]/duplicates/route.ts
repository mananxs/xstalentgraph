import { NextResponse } from "next/server";
import { z } from "zod";
import { ApiError, handleRoute } from "@/server/api/http";
import { requireJobAccess } from "@/server/api/guards";
import { requireWriter } from "@/server/auth";
import { uuidSchema } from "@/server/api/guards";
import { findJobDuplicates, fixBannerNames, mergeCandidates } from "@/server/hunt/duplicates";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

/** GET /api/jobs/:id/duplicates - groups of candidates of this job that look like the same person. */
export async function GET(_request: Request, context: Ctx): Promise<Response> {
  return handleRoute(async () => {
    const { job } = await requireJobAccess((await context.params).id);
    return NextResponse.json({ groups: await findJobDuplicates(job.organizationId, job.id) });
  });
}

const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("merge"), keepId: uuidSchema, dropIds: z.array(uuidSchema).min(1).max(10) }),
  z.object({ action: z.literal("fix_names") }),
]);

/** POST /api/jobs/:id/duplicates - merge confirmed duplicates (nothing is merged automatically), or repair names saved from site banners. */
export async function POST(request: Request, context: Ctx): Promise<Response> {
  return handleRoute(async () => {
    const recruiter = await requireWriter();
    const { job } = await requireJobAccess((await context.params).id);
    if (job.organizationId !== recruiter.organizationId) throw new ApiError(404, "Job not found.");
    const input = body.parse(await request.json().catch(() => ({})));
    if (input.action === "fix_names") return NextResponse.json(await fixBannerNames(job.organizationId));
    try {
      return NextResponse.json(await mergeCandidates(job.organizationId, input.keepId, input.dropIds));
    } catch (e) {
      throw new ApiError(400, (e as Error).message);
    }
  });
}
