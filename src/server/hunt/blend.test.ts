import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evaluateCandidate, finish, RUBRIC_SHARE, type CandidateFacts } from "./evaluate";
import { defaultRubric } from "./rubric";
import type { JobDetails } from "@/server/repositories/jobRepository";

const job = {
  id: "j", organizationId: "o", title: "Senior SRE", description: "Own reliability.",
  requiredSkills: ["Kubernetes", "Go", "AWS"], preferredSkills: ["Terraform"], languages: [], locations: ["Hyderabad"], remoteAllowed: false, technologies: [], handsOn: [],
  experienceYears: 5, seniority: null, workMode: null, employmentType: null, source: "manual", sourceFileName: null, createdAt: new Date(),
} as unknown as JobDetails;
const rubric = defaultRubric(job);
const sj = { title: job.title, description: job.description, requiredSkills: job.requiredSkills, preferredSkills: job.preferredSkills, languages: [], locations: job.locations, remoteAllowed: false, experienceYears: 5, seniority: null };
const facts: CandidateFacts = {
  name: "A", role: "SRE", company: "Acme", skills: ["Kubernetes", "Go", "AWS", "Terraform"], expYears: 7, currentCtcLpa: 24, expectedCtcLpa: 28, noticeDays: 30,
  location: "Hyderabad", education: "B.Tech Computer Science", text: "Built Kubernetes platform on AWS with Go and Terraform, cut deploy time 40%. Led SRE team.",
};

describe("score blend", () => {
  it("is half rubric, half AI JD matching", () => {
    assert.equal(RUBRIC_SHARE, 0.5);
    const base = evaluateCandidate(sj, rubric, facts);
    for (const ai of [20, 60, 95]) {
      const r = finish(structuredClone(base.dimensions), rubric, { matchedSkills: base.matchedSkills, missingSkills: base.missingSkills, mustHaveCoverage: 1, mustCount: 3, holistic: { score: ai, summary: "" } });
      assert.ok(Math.abs(r.total - (0.5 * r.rubricScore + 0.5 * ai)) <= 1, `${r.total} vs rubric ${r.rubricScore} and AI ${ai}`);
    }
  });
  it("falls back to the rubric alone when the AI gave no score", () => {
    const base = evaluateCandidate(sj, rubric, facts);
    assert.equal(base.holisticScore, null);
    assert.equal(base.total, base.rubricScore);
  });
});
