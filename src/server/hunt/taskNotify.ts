import { prisma } from "@/server/db";
import { notify } from "@/server/notifications";
import { limitsSchema } from "./filters";

const SOURCE = (s: string) => (s === "shine" ? "Shine" : s === "linkedin" ? "LinkedIn" : s === "cutshort" ? "Cutshort" : s === "github" ? "GitHub" : "Naukri");

/** Tells the HR that owns a sourcing task how the run ended (finished / paused / stopped / failed), on every page of the platform. */
export async function notifySourcing(taskId: string, outcome: "done" | "paused" | "stopped" | "failed", reason?: string): Promise<void> {
  const task = await prisma.sourcingTask.findUnique({
    where: { id: taskId },
    select: { organizationId: true, createdById: true, jobId: true, capturedCount: true, duplicateCount: true, pagesDone: true, limits: true, job: { select: { title: true } } },
  });
  if (!task) return;
  const site = SOURCE(limitsSchema.safeParse(task.limits).data?.source ?? "naukri");
  const job = task.job.title;
  const base = { organizationId: task.organizationId, recruiterId: task.createdById, href: `/jobs/${task.jobId}` };
  if (outcome === "done") {
    await notify({ ...base, kind: "sourcing_done", tone: "ok", title: `Sourcing finished on ${site}: ${job}`, body: `${task.capturedCount} candidate${task.capturedCount === 1 ? "" : "s"} from ${task.pagesDone} page${task.pagesDone === 1 ? "" : "s"}${task.duplicateCount ? ` (${task.duplicateCount} already known)` : ""}. Scoring runs on its own; you will be told when it is done.` });
  } else if (outcome === "paused") {
    await notify({ ...base, kind: "sourcing_failed", tone: "warn", title: `Sourcing paused on ${site}: ${job}`, body: reason?.slice(0, 300) ?? `${site} needs you (sign in, or a check). Resume from the job page.` });
  } else if (outcome === "stopped") {
    await notify({ ...base, kind: "sourcing_stopped", tone: "info", title: `Sourcing stopped on ${site}: ${job}`, body: `${task.capturedCount} candidate${task.capturedCount === 1 ? "" : "s"} were collected before it stopped.` });
  } else {
    await notify({ ...base, kind: "sourcing_failed", tone: "error", title: `Sourcing could not run on ${site}: ${job}`, body: reason?.slice(0, 300) ?? "The extension could not start the run." });
  }
}

/** Tells the HR that the AI analysis of a task's candidates is finished. */
export async function notifyAnalysis(taskId: string): Promise<void> {
  const task = await prisma.sourcingTask.findUnique({
    where: { id: taskId },
    select: { organizationId: true, createdById: true, jobId: true, analyzedCount: true, failedCount: true, job: { select: { title: true } } },
  });
  if (!task) return;
  await notify({
    organizationId: task.organizationId, recruiterId: task.createdById, kind: "analysis_done", tone: task.failedCount ? "warn" : "ok", href: `/jobs/${task.jobId}`,
    title: `Analysis finished: ${task.job.title}`,
    body: `${task.analyzedCount} candidate${task.analyzedCount === 1 ? "" : "s"} scored and ranked${task.failedCount ? `, ${task.failedCount} could not be scored` : ""}.`,
  });
}

/** Tells the HR that a LinkedIn / GitHub / Cutshort search run has finished or failed. */
export async function notifyBatch(batchId: string, outcome: "done" | "failed"): Promise<void> {
  const b = await prisma.ingestionBatch.findUnique({
    where: { id: batchId },
    select: { jobId: true, requestedById: true, source: true, profilesFound: true, evaluatedCount: true, error: true, job: { select: { title: true, organizationId: true } } },
  });
  if (!b) return;
  const site = b.source.split("+").map(SOURCE).join(" + ");
  await notify({
    organizationId: b.job.organizationId, recruiterId: b.requestedById, kind: outcome === "done" ? "batch_done" : "batch_failed", tone: outcome === "done" ? "ok" : "error", href: `/jobs/${b.jobId}`,
    title: outcome === "done" ? `${site} search finished: ${b.job.title}` : `${site} search failed: ${b.job.title}`,
    body: outcome === "done" ? `${b.profilesFound} profile${b.profilesFound === 1 ? "" : "s"} found, ${b.evaluatedCount} scored.` : (b.error ?? "The run failed.").slice(0, 300),
  });
}
