import { jobWhere as jobScope } from "@/server/access";
import { NextResponse } from "next/server";
import { z } from "zod";
import { ApiError, handleRoute } from "@/server/api/http";
import { uuidSchema } from "@/server/api/guards";
import { requireRecruiter, requireWriter } from "@/server/auth";
import { prisma } from "@/server/db";
import { applyLink, checkLink, LinkError, markExpired } from "@/server/hunt/profileLink";
import { connectionView, createTask, queueCommand } from "@/server/hunt/tasks";
import { findJobInOrganization } from "@/server/repositories/jobRepository";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ matchId: string }> };

const body = z.discriminatedUnion("action", [
  /** Can the saved Naukri link be opened now? */
  z.object({ action: z.literal("check") }),
  /** Ask the recruiter's own extension to find the candidate again in Resdex and refresh the link. */
  z.object({ action: z.literal("recover") }),
  /** How the recovery is going. */
  z.object({ action: z.literal("status"), commandId: uuidSchema.optional() }),
  /** Save a replacement link the recruiter pasted. */
  z.object({ action: z.literal("set"), url: z.string().url().max(1000) }),
  /** The saved link did not work (Resdex showed "link unavailable"). */
  z.object({ action: z.literal("expired") }),
]);

/**
 * POST /api/matches/:id/profile-link - the "View Profile" safety net for Naukri candidates.
 * A Resdex link carries a search session and expires; instead of opening it blindly, the UI asks here ("check"), and when the link is stale or
 * expired offers recovery: the recruiter's extension looks the person up in Resdex and the new link is saved only after the identity checks out.
 */
export async function POST(request: Request, context: Ctx): Promise<Response> {
  return handleRoute(async () => {
    const input = body.parse(await request.json().catch(() => ({})));
    const viewer = input.action === "check" || input.action === "status" ? await requireRecruiter() : await requireWriter();
    const match = await prisma.matchScore.findFirst({
      where: { id: uuidSchema.parse((await context.params).matchId), job: jobScope(viewer) },
      select: { id: true, jobId: true, candidateId: true, candidate: { select: { name: true, headline: true, experienceYears: true, location: true } }, job: { select: { organizationId: true } } },
    });
    if (!match) throw new ApiError(404, "Candidate not found.");
    const orgId = match.job.organizationId;
    const link = await checkLink(orgId, match.candidateId);
    if (!link) return NextResponse.json({ hasNaukri: false });

    switch (input.action) {
      case "check":
      case "status": {
        const conn = await connectionView(viewer.id);
        const command = input.action === "status" && input.commandId ? await prisma.sourcingCommand.findFirst({ where: { id: input.commandId, task: { organizationId: orgId } }, select: { status: true, result: true } }) : null;
        return NextResponse.json({ hasNaukri: true, ...link, name: match.candidate.name, extension: { connected: conn.connected, naukri: conn.naukri }, command: command ? { status: command.status, result: command.result } : null });
      }
      case "expired":
        await markExpired(orgId, match.candidateId);
        return NextResponse.json({ ok: true, ...(await checkLink(orgId, match.candidateId)) });
      case "set":
        try {
          const r = await applyLink(orgId, match.candidateId, input.url);
          return NextResponse.json({ ok: true, verified: r.compared, ...(await checkLink(orgId, match.candidateId)) });
        } catch (e) {
          if (e instanceof LinkError) throw new ApiError(400, e.message);
          throw e;
        }
      case "recover": {
        if (link.source === "shine") throw new ApiError(409, "Automatic recovery is not available for Shine candidates yet. Search the candidate in Shine Recruiter, copy the profile link and paste it below. It is saved only if the candidate id matches.");
        const conn = await connectionView(viewer.id);
        if (!conn.connected) throw new ApiError(409, "The XS-Hunt extension is not connected. Open Chrome with the extension, or use manual recovery below.");
        if (conn.naukri !== "signed_in") throw new ApiError(409, `Naukri is not ready (${conn.naukri.replace("_", " ")}). Sign in to Resdex (solve any security check yourself) and try again.`);
        const job = await findJobInOrganization(match.jobId, orgId, viewer);
        if (!job) throw new ApiError(404, "Job not found.");
        // The recovery runs on this recruiter's own task (the extension only takes commands of its owner), created when there is none.
        const task = (await prisma.sourcingTask.findFirst({ where: { jobId: job.id, organizationId: orgId, createdById: viewer.id, status: "active" }, orderBy: { createdAt: "desc" } })) ?? (await createTask(job, viewer));
        const command = await queueCommand(task.id, "resolve_profile", {
          source: "naukri",
          jobId: job.id,
          matchId: match.id,
          candidateId: match.candidateId,
          name: match.candidate.name,
          headline: match.candidate.headline,
          expYears: match.candidate.experienceYears,
          location: match.candidate.location,
          refs: link.refs,
        });
        return NextResponse.json({ ok: true, commandId: command.id, taskId: task.id });
      }
    }
  });
}
