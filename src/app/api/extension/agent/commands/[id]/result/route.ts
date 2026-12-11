import { NextResponse } from "next/server";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { ApiError } from "@/server/api/http";
import { uuidSchema } from "@/server/api/guards";
import { prisma } from "@/server/db";
import { extensionRoute } from "@/server/extension/route";
import { limitsSchema } from "@/server/hunt/filters";
import { notifySourcing } from "@/server/hunt/taskNotify";
import { applyLink, LinkError, markExpired } from "@/server/hunt/profileLink";
import { controlAi, controlSourcing, taskEvent } from "@/server/hunt/tasks";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const fieldStatus = z.object({ status: z.enum(["applied", "unsupported", "failed", "attention"]), detail: z.string().max(300).optional() });
const body = z.object({
  status: z.enum(["done", "failed"]),
  error: z.string().max(500).optional(),
  /** apply_filters */
  fields: z.record(fieldStatus).optional(),
  /** check_session */
  session: z.enum(["unknown", "signed_in", "signed_out", "captcha", "expired", "no_tab"]).optional(),
  /** start/pause/resume/stop_sourcing: what the extension is really doing now */
  state: z.enum(["idle", "running", "paused", "stopped", "completed"]).optional(),
  /** retrieve_profiles */
  /** apply_filters with submit: whether the extension pressed Search and how many result cards showed up. */
  submitted: z.boolean().optional(),
  cards: z.number().int().min(0).max(1000).optional(),
  /** resolve_profile: the refreshed profile link found in Resdex (verified again here before it is saved). */
  url: z.string().max(1000).optional(),
  found: z.boolean().optional(),
  expired: z.boolean().optional(),
  items: z.array(z.object({ requestId: z.string().uuid(), status: z.enum(["done", "partial", "failed", "unavailable"]), reason: z.string().max(400).optional(), detail: z.record(z.unknown()).optional() })).max(50).optional(),
});

/**
 * POST /api/extension/agent/commands/:id/result - the extension reports what it REALLY did. Filter statuses come from reading the Naukri
 * form back; a command that was only sent is never shown as applied.
 */
export async function POST(request: Request, context: Ctx): Promise<Response> {
  return extensionRoute(request, async (recruiter) => {
    const id = uuidSchema.parse((await context.params).id);
    const result = body.parse(await request.json().catch(() => ({})));
    const command = await prisma.sourcingCommand.findFirst({ where: { id, task: { organizationId: recruiter.organizationId, createdById: recruiter.id } }, include: { task: true } });
    if (!command) throw new ApiError(404, "Command not found.");
    if (command.status === "done" || command.status === "failed") return NextResponse.json({ ok: true, duplicate: true });

    await prisma.sourcingCommand.update({ where: { id }, data: { status: result.status, result: result as unknown as Prisma.InputJsonValue, doneAt: new Date() } });
    const taskId = command.taskId;

    if (command.type === "apply_filters") {
      if (result.status === "done" && result.fields) {
        const applied = Object.values(result.fields).filter((f) => f.status === "applied").length;
        const siteName = limitsSchema.safeParse(command.task.limits).data?.source === "shine" ? "Shine" : "Naukri";
        await prisma.sourcingTask.update({ where: { id: taskId }, data: { filterReport: result.fields as unknown as Prisma.InputJsonValue, filtersAppliedAt: applied > 0 ? new Date() : null } });
        await taskEvent(taskId, "filters", `Filters checked on ${siteName}: ${applied} applied, ${Object.values(result.fields).filter((f) => f.status !== "applied").length} not fully applied`);
        // Automatic sourcing: the search was filled, read back and submitted by the extension; the results are on screen, so sourcing starts now.
        if (limitsSchema.safeParse(command.task.limits).data?.auto && applied > 0) {
          if (result.submitted === false) {
            await prisma.sourcingTask.update({ where: { id: taskId }, data: { lastError: `The search was filled but the Search button could not be found on the ${siteName} page. Press Search yourself; sourcing will not start until you do.` } });
            await taskEvent(taskId, "error", "Automatic sourcing paused: the Search button was not found");
          } else {
            await controlSourcing(taskId, recruiter, "start", { skipFilters: true })
              // Scoring runs by itself too, so the live ranking fills in while the cards arrive.
              .then(() => controlAi(taskId, recruiter, "start").catch(() => null))
              .catch(async (e: unknown) => {
                await taskEvent(taskId, "error", `Automatic sourcing could not start: ${(e as Error).message}`);
                await notifySourcing(taskId, "failed", (e as Error).message);
              });
          }
        }
      } else {
        const why = result.error ?? "unknown error";
        await taskEvent(taskId, "error", `Applying filters failed: ${why}`);
        if (limitsSchema.safeParse(command.task.limits).data?.auto) await notifySourcing(taskId, "failed", why);
        // Login / security check: stop here and tell the recruiter (shown on the job page); nothing is retried behind their back.
        if (limitsSchema.safeParse(command.task.limits).data?.auto) await prisma.sourcingTask.update({ where: { id: taskId }, data: { lastError: `Automatic sourcing is waiting: ${why}` } });
      }
    } else if (command.type === "check_session") {
      if (result.session) {
        const shine = (command.payload as { source?: string } | null)?.source === "shine";
        await prisma.extensionConnection.updateMany({ where: { recruiterId: recruiter.id }, data: shine ? { shineState: result.session, shineCheckedAt: new Date() } : { naukriState: result.session, naukriCheckedAt: new Date() } });
      }
    } else if (command.type.endsWith("_sourcing")) {
      if (result.status === "failed") {
        await prisma.sourcingTask.update({ where: { id: taskId }, data: { lastError: result.error ?? "The extension could not run this command.", sourcingState: command.type === "start_sourcing" ? "stopped" : undefined } });
        await taskEvent(taskId, "error", result.error ?? `${command.type} failed`);
        await notifySourcing(taskId, "failed", result.error);
      } else if (result.state === "completed") {
        await prisma.sourcingTask.update({ where: { id: taskId }, data: { sourcingState: "completed", completedAt: new Date() } });
        await taskEvent(taskId, "completed", "Sourcing finished");
        await notifySourcing(taskId, "done");
      }
    } else if (command.type === "resolve_profile") {
      const p = command.payload as { candidateId?: string };
      if (p.candidateId) {
        if (result.status === "done" && result.found && result.url) {
          try {
            await applyLink(recruiter.organizationId, p.candidateId, result.url);
            await taskEvent(taskId, "profile_link", "A profile link was refreshed");
          } catch (e) {
            await prisma.sourcingCommand.update({ where: { id }, data: { status: "failed", result: { status: "failed", error: e instanceof LinkError ? e.message : "The link could not be saved." } as unknown as Prisma.InputJsonValue } });
          }
        } else if (result.expired) await markExpired(recruiter.organizationId, p.candidateId);
      }
    } else if (command.type === "retrieve_profiles") {
      for (const item of result.items ?? []) {
        await prisma.retrievalRequest.updateMany({
          where: { id: item.requestId, organizationId: recruiter.organizationId },
          data: { status: item.status, reason: item.reason ?? null, result: (item.detail ?? {}) as Prisma.InputJsonValue, attempts: { increment: 1 } },
        });
      }
      await taskEvent(taskId, "retrieval", `Profile retrieval finished for ${(result.items ?? []).length} candidate(s)`);
    }
    return NextResponse.json({ ok: true });
  });
}
