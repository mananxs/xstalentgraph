import { NextResponse } from "next/server";
import { prisma } from "@/server/db";
import { extensionRoute } from "@/server/extension/route";
import { processAnalysisBatch } from "@/server/hunt/tasks";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/extension/agent/analyze - scores the next waiting candidates of this recruiter's running AI queue (up to 10 per call).
 * The extension calls it in its own loop while `ai.remaining` > 0, so scoring keeps going without ever holding up the heartbeat.
 */
export async function POST(request: Request): Promise<Response> {
  return extensionRoute(request, async (recruiter) => {
    const task = await prisma.sourcingTask.findFirst({ where: { organizationId: recruiter.organizationId, createdById: recruiter.id, status: "active", aiState: "running" }, orderBy: { createdAt: "desc" }, select: { id: true } });
    if (!task) return NextResponse.json({ taskId: null, processed: 0, remaining: 0, state: "idle" });
    const r = await processAnalysisBatch(task.id, recruiter, { limit: 10 });
    return NextResponse.json({ taskId: task.id, processed: r.processed, failed: r.failed, remaining: r.remaining, state: r.state });
  });
}
