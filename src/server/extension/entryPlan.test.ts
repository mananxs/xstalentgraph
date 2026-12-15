import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { filtersFromPlan, toSearchFill } from "@/server/hunt/filters";
import { isEntryLevelJob, resdexPlan } from "./rubric";

const job = (title: string, over: Record<string, unknown> = {}) => ({ title, description: "Great role.", requiredSkills: ["Communication", "B2B sales"], preferredSkills: [], languages: [], locations: ["Jaipur"], experienceYears: null, seniority: null, ...over }) as never;

describe("search plan for fresher / intern jobs", () => {
  it("recognises entry-level titles", () => {
    for (const t of ["Marketing Intern", "Business Development Internship", "Graduate Trainee", "Fresher Java Developer"]) assert.ok(isEntryLevelJob(job(t) as never), t);
    assert.ok(!isEntryLevelJob(job("Senior Java Developer") as never));
  });
  it("searches 0-1 years for an intern (0-2 for a trainee / graduate), never experienced people", () => {
    assert.deepEqual([resdexPlan(job("Sales Intern")).minExp, resdexPlan(job("Sales Intern")).maxExp], [0, 1]);
    assert.deepEqual([resdexPlan(job("Graduate Trainee")).minExp, resdexPlan(job("Graduate Trainee")).maxExp], [0, 2]);
  });
  it("an experienced job keeps its own range", () => {
    const p = resdexPlan(job("Backend Developer", { experienceYears: 5 }));
    assert.deepEqual([p.minExp, p.maxExp], [5, 9]);
  });
  it("the plan carries the budget and the strict 'who is returned' defaults to the extension", () => {
    const p = resdexPlan(job("Backend Developer", { description: "CTC 12-15 LPA. Notice 30 days." }));
    const fill = toSearchFill(filtersFromPlan(p));
    assert.equal(fill.maxSalary, 15);
    assert.equal(fill.includeRelocating, true);
    assert.equal(fill.includeNoSalary, false);
  });
  it("the budget set on the job wins over the JD text", () => {
    const p = resdexPlan(job("Backend Developer", { description: "CTC 12-15 LPA.", budgetMaxLpa: 20, budgetMinLpa: 10 }));
    assert.equal(p.maxSalary, 20);
    assert.equal(resdexPlan(job("Backend Developer", { description: "No budget stated." })).maxSalary, null, "nothing is invented when neither exists");
  });
});
