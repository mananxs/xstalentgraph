import { NextResponse } from "next/server";
import { ApiError } from "@/server/api/http";
import { uuidSchema } from "@/server/api/guards";
import { prisma } from "@/server/db";
import { requireWriter } from "@/server/auth";
import { filtersFromPlan, filtersSchema, toSearchFill } from "@/server/hunt/filters";
import { huntRoute } from "@/server/hunt/route";
import { connectionView, jobPayload, queueCommand, taskEvent } from "@/server/hunt/tasks";
import { resdexPlan } from "@/server/extension/rubric";
import { findJobInOrganization } from "@/server/repositories/jobRepository";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ taskId: string }> };

/**
 * POST /api/hunt/tasks/:taskId/auto - AUTOMATIC sourcing from the saved JD.
 * The Boolean query and the Resdex filters are generated from the job's description (the plan the platform already builds), sent to the recruiter's
 * extension, which fills the Resdex search form in the open, signed-in Resdex tab, READS IT BACK, presses Search itself and, once the results show,
 * the platform starts sourcing (see the command result route). The recruiter only keeps Resdex open and signed in.
 * Nothing is started when Naukri is not ready: a signed-out session or a security check is reported instead of being worked around.
 */
export async function POST(_request: Request, context: Ctx): Promise<Response> {
  return huntRoute(async () => {
    const recruiter = await requireWriter();
    const id = uuidSchema.parse((await context.params).taskId);
    const task = await prisma.sourcingTask.findFirst({ where: { id, organizationId: recruiter.organizationId, createdById: recruiter.id } });
    if (!task) throw new ApiError(404, "Task not found.");
    const conn = await connectionView(recruiter.id);
    if (!conn.connected) throw new ApiError(409, conn.state === "never" ? "No extension has connected yet. Install it and log in with this account." : "The extension is not connected right now. Open Chrome with the extension and try again.");
    if (conn.naukri !== "signed_in") throw new ApiError(409, `Naukri is not ready (${conn.naukri.replace("_", " ")}). Keep Resdex open and signed in (solve any security check yourself), then start again.`);
    if (task.sourcingState === "running") throw new ApiError(409, "Sourcing is already running.");
    const job = await findJobInOrganization(task.jobId, recruiter.organizationId, recruiter);
    if (!job) throw new ApiError(404, "Job not found.");

    // Always the CURRENT job description: the query is regenerated, so editing the JD and starting again searches with the new one.
    const filters = filtersFromPlan(resdexPlan(job));
    const limits = { ...(task.limits as Record<string, unknown>), auto: true };
    await prisma.sourcingTask.update({ where: { id: task.id }, data: { filters: filters as never, limits: limits as never, lastError: null, sourcingState: "idle", filtersAppliedAt: null } });
    const payload = { ...(await jobPayload(task.jobId, recruiter, recruiter.id)), filters: toSearchFill(filtersSchema.parse(filters)), submit: true };
    const command = await queueCommand(task.id, "apply_filters", payload);
    await taskEvent(task.id, "command", "Automatic sourcing: asked the extension to fill the Resdex search from the JD and run it");
    return NextResponse.json({ command: { id: command.id }, taskId: task.id }, { status: 202 });
  });
}
