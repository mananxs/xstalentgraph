// Credit-gated unlock queue against a LOCAL Postgres (never your real database): cap, threshold (> 63), once per candidate per job, retry rules.
//   TG_LOCAL_DB=postgresql://user:pass@localhost:5432/dbname AUTO_OPEN_DAILY_CAP=5 npx tsx --test tests/unlock.integration.test.ts
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const URL_ = process.env.TG_LOCAL_DB ?? "";
const local = /@(localhost|127\.0\.0\.1)[:/]/.test(URL_);
const skip = !local;
if (local) {
  process.env.DATABASE_URL = URL_;
  process.env.DIRECT_URL = URL_;
  process.env.AUTO_OPEN_DAILY_CAP = process.env.AUTO_OPEN_DAILY_CAP ?? "5";
  process.env.AUTO_OPEN_MIN_SCORE = "63";
}

describe("unlock queue", { skip: skip ? "set TG_LOCAL_DB to a LOCAL database to run" : false }, () => {
  it("reserves only candidates ABOVE 63, best first, once per job, within the daily cap", async () => {
    const { prisma } = await import("../src/server/db");
    const { reserveUnlocks, finishUnlock, unlockUsage } = await import("../src/server/hunt/unlocks");
    const tag = Math.random().toString(36).slice(2, 8);
    const org = await prisma.organization.create({ data: { name: `T-${tag}` } });
    const rec = await prisma.recruiter.create({ data: { email: `u-${tag}@t.co`, name: "U", organizationId: org.id, role: "admin" } });
    const job = await prisma.jobDescription.create({ data: { organizationId: org.id, createdById: rec.id, title: "T", description: "d", requiredSkills: ["x"], source: "manual" } });
    const scores = [90, 80, 70, 64, 63, 62, 50];
    for (const [i, score] of scores.entries()) {
      const cand = await prisma.candidate.create({ data: { source: "naukri", login: `c${i}-${tag}`, profileUrl: `https://resdex.naukri.com/p?resId=${i}&uname=u${i}`, name: `Cand ${i}`, organizationId: org.id, primarySource: "naukri", sources: ["naukri"] } });
      await prisma.matchScore.create({ data: { jobId: job.id, candidateId: cand.id, status: "completed", score, rankScore: score } });
    }
    const recruiter = { id: rec.id, organizationId: org.id, role: "admin", email: rec.email, name: "U" } as never;
    const jd = { id: job.id, organizationId: org.id } as never;
    const cap = Number(process.env.AUTO_OPEN_DAILY_CAP);

    const first = await reserveUnlocks(recruiter, jd, 5);
    assert.deepEqual(first.items.map((i) => i.score), [90, 80, 70, 64].slice(0, cap), "63 itself is NOT above 63; best first");
    assert.equal(first.usage.used, first.items.length);
    // the same candidates are never handed out twice
    const second = await reserveUnlocks(recruiter, jd, 5);
    assert.equal(second.items.filter((i) => first.items.some((f) => f.candidateId === i.candidateId)).length, 0);
    assert.ok(first.items.length + second.items.length <= cap, "never more than the daily cap");
    assert.ok((await unlockUsage(rec.id)).used <= cap);

    // an unavailable profile (never opened) gives its slot back but is not retried the same day
    const one = first.items[0]!;
    await finishUnlock(recruiter, { unlockId: one.unlockId, status: "unavailable", creditSpent: false, reason: "no credit" });
    const usage = await unlockUsage(rec.id);
    assert.equal(usage.used, first.items.length + second.items.length - 1);
    const again = await reserveUnlocks(recruiter, jd, 5);
    assert.ok(!again.items.some((i) => i.candidateId === one.candidateId), "not retried on the same day");
    // an opened profile keeps counting
    const two = first.items[1];
    if (two) {
      await finishUnlock(recruiter, { unlockId: two.unlockId, status: "done", creditSpent: true });
      const row = await prisma.profileUnlock.findUnique({ where: { id: two.unlockId } });
      assert.equal(row?.creditSpent, true);
    }
    await prisma.organization.delete({ where: { id: org.id } });
  });
});
