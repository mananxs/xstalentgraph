import { NextResponse } from "next/server";
import { z } from "zod";
import { ApiError } from "@/server/api/http";
import { uuidSchema } from "@/server/api/guards";
import { extensionRoute } from "@/server/extension/route";
import { finishUnlock, unlockUsage } from "@/server/hunt/unlocks";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const body = z.object({
  unlockId: uuidSchema,
  status: z.enum(["done", "partial", "failed", "unavailable"]),
  /** true when the full profile really opened (a Naukri view credit may have been used). */
  creditSpent: z.boolean().default(false),
  reason: z.string().max(400).nullish(),
});

/** POST /api/extension/agent/unlock-result - what happened to a reserved unlock: done (profile + CV), partial (profile only), failed or unavailable. */
export async function POST(request: Request): Promise<Response> {
  return extensionRoute(request, async (recruiter) => {
    const input = body.parse(await request.json().catch(() => ({})));
    try {
      await finishUnlock(recruiter, input);
    } catch {
      throw new ApiError(404, "Unlock not found.");
    }
    return NextResponse.json({ ok: true, usage: await unlockUsage(recruiter.id) });
  });
}
