import { prisma } from "@/server/db";
import { getEnv } from "@/server/env";
import type { JobDetails } from "@/server/repositories/jobRepository";
import type { RecruiterContext } from "@/server/repositories/recruiterRepository";

/**
 * Credit-gated profile unlocks. Opening a candidate's full profile (and downloading the CV) can spend a Naukri view credit, so XS-Hunt only does it:
 *   - for candidates whose card / profile score is ABOVE AUTO_OPEN_MIN_SCORE (63),
 *   - once per candidate per job (the unique key of profile_unlocks),
 *   - and never more than AUTO_OPEN_DAILY_CAP per recruiter per day (counted in India time, where the Naukri day runs).
 * Candidates are handed to the extension one small batch at a time; the extension reports back what really happened.
 */

const IST_OFFSET_MS = 5.5 * 3600_000;
/** The instant the current India-time day started. */
export function istDayStart(now: Date = new Date()): Date {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST_OFFSET_MS);
}

/** What counts against the cap: opened profiles and reservations in flight. Failed / unavailable attempts spent no credit. */
const COUNTED = ["reserved", "done", "partial"];
/** A reservation the extension never reported on (browser closed mid-way) stops counting and blocking after this long. */
const RESERVATION_TTL_MS = 15 * 60_000;

/** A failed attempt may be tried again, but not on the same day (a broken session would otherwise be hammered). */
const RETRY_AFTER_MS = 20 * 3600_000;

export interface UnlockUsage {
  used: number;
  cap: number;
  remaining: number;
  minScore: number;
  /** When the day's count resets (the next India-time midnight). */
  resetsAt: string;
}

async function expireStale(recruiterId: string, now: Date): Promise<void> {
  await prisma.profileUnlock.updateMany({ where: { recruiterId, status: "reserved", createdAt: { lt: new Date(now.getTime() - RESERVATION_TTL_MS) } }, data: { status: "failed", reason: "The extension never reported back.", finishedAt: now } });
}

export async function unlockUsage(recruiterId: string, now: Date = new Date()): Promise<UnlockUsage> {
  const env = getEnv();
  const start = istDayStart(now);
  await expireStale(recruiterId, now);
  const used = await prisma.profileUnlock.count({ where: { recruiterId, createdAt: { gte: start }, status: { in: COUNTED } } });
  const cap = env.AUTO_OPEN_DAILY_CAP;
  return { used, cap, remaining: Math.max(0, cap - used), minScore: env.AUTO_OPEN_MIN_SCORE, resetsAt: new Date(start.getTime() + 24 * 3600_000).toISOString() };
}

export interface UnlockItem {
  unlockId: string;
  candidateId: string;
  name: string | null;
  profileUrl: string | null;
  naukriId: string | null;
  score: number;
}

/**
 * Picks the best not-yet-opened candidates of a job and reserves them for this recruiter's extension. The cap check and the reservation happen under
 * one per-recruiter lock, so two browsers can never together exceed the cap. Returns nothing when the cap is used up.
 */
export async function reserveUnlocks(recruiter: RecruiterContext, job: JobDetails, want: number, now: Date = new Date()): Promise<{ items: UnlockItem[]; usage: UnlockUsage }> {
  const env = getEnv();
  const limit = Math.max(0, Math.min(5, Math.floor(want)));
  if (env.AUTO_OPEN_DAILY_CAP === 0 || limit === 0) return { items: [], usage: await unlockUsage(recruiter.id, now) };

  await expireStale(recruiter.id, now);
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`unlock:${recruiter.id}`}))`;
      const start = istDayStart(now);
      const used = await tx.profileUnlock.count({ where: { recruiterId: recruiter.id, createdAt: { gte: start }, status: { in: COUNTED } } });
      const remaining = Math.max(0, env.AUTO_OPEN_DAILY_CAP - used);
      const usage = (u: number): UnlockUsage => ({ used: u, cap: env.AUTO_OPEN_DAILY_CAP, remaining: Math.max(0, env.AUTO_OPEN_DAILY_CAP - u), minScore: env.AUTO_OPEN_MIN_SCORE, resetsAt: new Date(start.getTime() + 24 * 3600_000).toISOString() });
      const take = Math.min(limit, remaining);
      if (take === 0) return { items: [], usage: usage(used) };

      // Best first. Only Naukri candidates with a profile link, whose CV is not already stored, and whose score is ABOVE the threshold.
      const rows = await tx.matchScore.findMany({
        where: {
          jobId: job.id,
          status: "completed",
          score: { gt: env.AUTO_OPEN_MIN_SCORE },
          overrideScore: null,
          candidate: { sources: { has: "naukri" }, resumeCapturedAt: null, profileUrl: { startsWith: "http" } },
        },
        orderBy: [{ score: "desc" }, { createdAt: "asc" }],
        take: 60,
        select: { candidateId: true, score: true, candidate: { select: { name: true, profileUrl: true, naukriId: true } } },
      });
      const known = await tx.profileUnlock.findMany({ where: { jobId: job.id, candidateId: { in: rows.map((r) => r.candidateId) } }, select: { id: true, candidateId: true, status: true, creditSpent: true, finishedAt: true } });
      const byCand = new Map(known.map((k) => [k.candidateId, k]));
      const items: UnlockItem[] = [];
      for (const r of rows) {
        if (items.length >= take) break;
        const prior = byCand.get(r.candidateId);
        if (prior) {
          // Once per candidate per job: only a failed / unavailable attempt that spent no credit may be retried, and not on the same day.
          const retryable = (prior.status === "failed" || prior.status === "unavailable") && !prior.creditSpent && prior.finishedAt && now.getTime() - prior.finishedAt.getTime() > RETRY_AFTER_MS;
          if (!retryable) continue;
          await tx.profileUnlock.update({ where: { id: prior.id }, data: { status: "reserved", reason: null, createdAt: now, finishedAt: null, scoreAtReserve: r.score } });
          items.push({ unlockId: prior.id, candidateId: r.candidateId, name: r.candidate.name, profileUrl: r.candidate.profileUrl, naukriId: r.candidate.naukriId, score: r.score! });
          continue;
        }
        const row = await tx.profileUnlock.create({ data: { organizationId: recruiter.organizationId, recruiterId: recruiter.id, jobId: job.id, candidateId: r.candidateId, status: "reserved", scoreAtReserve: r.score } });
        items.push({ unlockId: row.id, candidateId: r.candidateId, name: r.candidate.name, profileUrl: r.candidate.profileUrl, naukriId: r.candidate.naukriId, score: r.score! });
      }
      return { items, usage: usage(used + items.length) };
    },
    { timeout: 15_000, maxWait: 10_000 },
  );
}

export type UnlockOutcome = "done" | "partial" | "failed" | "unavailable";

/** The extension's report on a reservation. A profile that was really opened keeps counting; one that never opened gives its slot back. */
export async function finishUnlock(recruiter: RecruiterContext, p: { unlockId: string; status: UnlockOutcome; creditSpent: boolean; reason?: string | null }): Promise<{ ok: true }> {
  const row = await prisma.profileUnlock.findFirst({ where: { id: p.unlockId, recruiterId: recruiter.id }, select: { id: true } });
  if (!row) throw new Error("Unlock not found.");
  // A profile that was opened is spent whatever happened next (CV missing, etc.); one that never opened is "unavailable" / "failed" and is not counted.
  const spent = p.creditSpent && (p.status === "done" || p.status === "partial");
  await prisma.profileUnlock.update({ where: { id: row.id }, data: { status: p.status, creditSpent: spent, reason: p.reason?.slice(0, 400) ?? null, finishedAt: new Date() } });
  return { ok: true };
}
