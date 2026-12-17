import { relaxLadder } from "@/server/hunt/relax";
import { NextResponse } from "next/server";
import { z } from "zod";
import { ApiError } from "@/server/api/http";
import { uuidSchema } from "@/server/api/guards";
import { prisma } from "@/server/db";
import { requireWriter } from "@/server/auth";
import { filtersFromPlan, filtersSchema, limitsSchema, toSearchFill } from "@/server/hunt/filters";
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
export async function POST(request: Request, context: Ctx): Promise<Response> {
  return huntRoute(async () => {
    const recruiter = await requireWriter();
    const id = uuidSchema.parse((await context.params).taskId);
    const task = await prisma.sourcingTask.findFirst({ where: { id, organizationId: recruiter.organizationId, createdById: recruiter.id } });
    if (!task) throw new ApiError(404, "Task not found.");
    const asked = z.object({ source: z.enum(["naukri", "shine"]).optional() }).safeParse(await request.json().catch(() => ({})));
    const source = (asked.success ? asked.data.source : undefined) ?? limitsSchema.parse(task.limits).source;
    const site = source === "shine" ? "Shine" : "Naukri";
    const conn = await connectionView(recruiter.id);
    if (!conn.connected) throw new ApiError(409, conn.state === "never" ? "No extension has connected yet. Install it and log in with this account." : "The extension is not connected right now. Open Chrome with the extension and try again.");
    // No Resdex tab open (or not looked at yet) is fine: the extension opens Resdex itself and checks the session. Only a KNOWN problem stops the start.
    if (source === "shine" && conn.version) {
      const [maj = 0, min = 0] = conn.version.split(".").map(Number);
      if (maj * 1000 + min < 2008) throw new ApiError(409, `Your extension is version ${conn.version}. Shine sourcing needs 2.8.0 or newer: remove the old extension in chrome://extensions, load the new folder, then start again.`);
    }
    const siteState = source === "shine" ? conn.shine : conn.naukri;
    if (["signed_out", "captcha", "expired"].includes(siteState)) throw new ApiError(409, `${site} is not ready (${siteState.replace("_", " ")}). Sign in to ${source === "shine" ? "Shine Recruiter" : "Resdex"}${source === "shine" ? "" : " or solve the security check yourself"} (on any ${site} tab), then start again.`);
    if (task.sourcingState === "running") throw new ApiError(409, "Sourcing is already running.");
    const job = await findJobInOrganization(task.jobId, recruiter.organizationId, recruiter);
    if (!job) throw new ApiError(404, "Job not found.");

    // Always the CURRENT job description: the query is regenerated, so editing the JD and starting again searches with the new one.
    // Filters the HR edited by hand (a budget, experience, ...) are kept; untouched ones follow the JD.
    const manual = limitsSchema.safeParse(task.limits).data?.manualFilters === true;
    const filters = manual ? filtersSchema.parse(task.filters) : filtersFromPlan(resdexPlan(job));
    // Automatic sourcing reads EVERY result page, one right after the other (no pause between pages).
    const limits = { ...(task.limits as Record<string, unknown>), auto: true, source, maxPages: 500, maxCandidates: 5000, delaySeconds: 0 };
    await prisma.sourcingTask.update({ where: { id: task.id }, data: { filters: filters as never, limits: limits as never, lastError: null, sourcingState: "idle", filtersAppliedAt: null } });
    if (manual) await taskEvent(task.id, "filters", "Automatic sourcing uses your edited filters (use Rebuild from JD to start over)");
    const fill = toSearchFill(filtersSchema.parse(filters));
    // Only used if the search returns NO candidates: simpler versions of it (generic words, soft filters, weakest keywords) the extension retries in order.
    const relax = relaxLadder(fill, { site: source, priority: [...job.requiredSkills, ...job.languages, ...job.preferredSkills], title: job.title });
    const payload = { ...(await jobPayload(task.jobId, recruiter, recruiter.id)), filters: fill, relax, submit: true };
    const command = await queueCommand(task.id, "apply_filters", payload);
    await taskEvent(task.id, "command", `Automatic sourcing on ${site}: asked the extension to fill the search from the JD and run it`);
    return NextResponse.json({ command: { id: command.id }, taskId: task.id }, { status: 202 });
  });
}
