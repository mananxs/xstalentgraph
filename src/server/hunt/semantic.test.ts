import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { withAiScope } from "@/server/ai/scope";
import type { JobDetails } from "@/server/repositories/jobRepository";
import { judgeCandidate, readJudgement, isAiEngine } from "./aiJudge";
import { equivalentsOf, findEquivalent, TITLE_GROUPS } from "./equivalents";
import { creditOf, evaluateCandidate, EVIDENCE_CREDIT, gradeTerm, gradeTitle, scoreFromItems, type CandidateFacts } from "./evaluate";
import { defaultRubric, sanitizeRubric } from "./rubric";

const job = {
  id: "j", organizationId: "o", title: "Lead Data Engineer",
  description: "Responsibilities:\n- Build and operate cloud data pipelines for analytics\n- Design the data warehouse model and governance\nRequirements:\n- 8 years",
  requiredSkills: ["Snowflake", "Python", "Airflow"], preferredSkills: ["dbt"], languages: [], locations: ["Pune"], remoteAllowed: false, technologies: [], handsOn: [],
  experienceYears: 8, seniority: null, workMode: null, employmentType: null, source: "manual", sourceFileName: null, createdAt: new Date(),
} as unknown as JobDetails;
const rubric = defaultRubric(job);
const sj = { title: job.title, description: job.description, requiredSkills: job.requiredSkills, preferredSkills: job.preferredSkills, languages: [], locations: job.locations, remoteAllowed: false, experienceYears: 8, seniority: null };

const bq: CandidateFacts = {
  name: "Meera Nair", role: "Staff Data Architect", company: "Acme", skills: ["BigQuery", "Python", "Airflow"], expYears: 10, currentCtcLpa: null, expectedCtcLpa: null, noticeDays: 30, location: "Pune",
  text: "Meera Nair. Staff Data Architect. Designed the BigQuery data warehouse and built Airflow pipelines in Python for analytics; led the data governance model. Mentored five engineers and presented to executives.",
};

describe("equivalents", () => {
  it("finds direct industry equivalents, and nothing for unrelated things", () => {
    assert.ok(equivalentsOf("Snowflake").includes("bigquery"));
    assert.equal(findEquivalent("Built pipelines into BigQuery", "Snowflake"), "bigquery");
    assert.equal(findEquivalent("Built pipelines into Excel", "Snowflake"), null);
    assert.equal(findEquivalent("Led an AWS migration", "Azure"), "aws");
    assert.equal(findEquivalent("Staff Data Architect", "data engineer", TITLE_GROUPS), "data architect");
  });
});

describe("4-level evidence (rule engine)", () => {
  it("credits are 1 / 0.75 / 0.45 / 0", () => {
    assert.deepEqual({ ...EVIDENCE_CREDIT }, { DIRECT: 1, TRANSFERABLE: 0.75, IMPLICIT: 0.45, MISSING: 0 });
  });
  it("grades exact, equivalent and absent skills", () => {
    const hay = bq.text;
    assert.equal(gradeTerm(hay, "Python", "skill").level, "DIRECT");
    const t = gradeTerm(hay, "Snowflake", "skill");
    assert.equal(t.level, "TRANSFERABLE");
    assert.match(t.candidate_evidence, /bigquery/i);
    assert.equal(gradeTerm(hay, "Kubernetes", "skill").level, "MISSING");
  });
  it("a Staff Data Architect fits a Lead Data Engineer title (transferable), an unrelated role does not", () => {
    assert.equal(gradeTitle("Staff Data Architect", "Lead Data Engineer")!.level, "TRANSFERABLE");
    assert.equal(gradeTitle("Senior Data Engineer", "Lead Data Engineer")!.level, "DIRECT");
    assert.equal(gradeTitle("Sales Manager", "Lead Data Engineer")!.level, "MISSING");
    assert.equal(gradeTitle("", "Lead Data Engineer"), null, "no role stated = unknown, not a failure");
  });
  it("the Snowflake -> BigQuery candidate is no longer a false negative", () => {
    const r = evaluateCandidate(sj, rubric, bq);
    const skills = r.dimensions.skills!;
    assert.equal(skills.items!.find((i) => i.item === "Snowflake")!.level, "TRANSFERABLE");
    // Snowflake 0.75, Python 1, Airflow 1 -> 92 core, dbt missing is only a bonus, so no penalty
    assert.ok(skills.score! >= 90, String(skills.score));
    assert.ok(r.matchedSkills.includes("Snowflake"));
    assert.deepEqual(r.missingSkills, []);
    assert.ok(r.dimensions.experience!.items!.some((i) => i.level === "TRANSFERABLE"));
    assert.ok(r.total >= 70, `${r.total}`);
  });
  it("nice-to-have skills are a bonus only: missing one never lowers the score", () => {
    const withBonus = scoreFromItems("skills", [{ item: "A", kind: "skill", level: "DIRECT", candidate_evidence: "x" }, { item: "B", kind: "nice", level: "DIRECT", candidate_evidence: "x" }]);
    const without = scoreFromItems("skills", [{ item: "A", kind: "skill", level: "DIRECT", candidate_evidence: "x" }, { item: "B", kind: "nice", level: "MISSING", candidate_evidence: "" }]);
    assert.equal(withBonus, 100);
    assert.equal(without, 100);
    assert.equal(creditOf([{ item: "a", kind: "skill", level: "IMPLICIT", candidate_evidence: "" }]), 0.45);
  });
});

describe("not applicable (blank JD fields)", () => {
  it("a blank requirement is left out and the weights of the others are scaled to 100", () => {
    const blank = sanitizeRubric({ dimensions: [{ key: "experience", config: { minYears: null, targetTitles: [], industries: [] } }, { key: "tools", config: { tools: [] } }, { key: "education", config: { required: [], certifications: [] } }, { key: "responsibilities", config: { responsibilities: [] } }] }, rubric);
    const r = evaluateCandidate(sj, blank, bq);
    for (const k of ["experience", "tools", "education", "responsibilities"]) {
      assert.equal(r.dimensions[k]!.status, "skipped", k);
      assert.equal(r.dimensions[k]!.score, null, k);
      assert.equal(r.dimensions[k]!.effectiveWeight, null, k);
    }
    const eff = Object.values(r.dimensions).reduce((s, d) => s + (d.effectiveWeight ?? 0), 0);
    assert.ok(Math.abs(eff - 100) < 0.6, `effective weights add up to 100: ${eff}`);
    assert.ok(r.dimensions.skills!.effectiveWeight! > 30, "skills carries more once others drop out");
    // Leaving minimum years blank never penalises: it is the same as the years part not existing.
    const noMin = sanitizeRubric({ dimensions: [{ key: "experience", config: { minYears: null, maxYears: null } }] }, rubric);
    const withMin = sanitizeRubric({ dimensions: [{ key: "experience", config: { minYears: 20 } }] }, rubric);
    const a = evaluateCandidate(sj, noMin, bq).dimensions.experience!;
    const b = evaluateCandidate(sj, withMin, bq).dimensions.experience!;
    assert.equal(a.parts!.years, null);
    assert.ok(a.score! >= b.score!);
  });
});

const realFetch = globalThis.fetch;
let replies: unknown[];
beforeEach(() => {
  process.env.GROQ_API_KEY = "platform-groq-key-0000000000";
  process.env.GROQ_MODELS = "openai/gpt-oss-20b";
  globalThis.fetch = (async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(replies[0]) } }] }), { status: 200 })) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });

const answer = (over: Record<string, unknown> = {}) => ({
  candidateName: "Meera Nair",
  recruiter_summary: "Staff-level data architect who has run a BigQuery warehouse and Airflow pipelines: the same work as Snowflake. Strong fit despite the missing keyword.",
  holistic_recruiter_score: 88,
  evidence: {
    skills: [
      { item: "Snowflake", level: "TRANSFERABLE", candidate_evidence: "Designed the BigQuery data warehouse: a direct equivalent of Snowflake" },
      { item: "Python", level: "DIRECT", candidate_evidence: "built Airflow pipelines in Python" },
      { item: "Airflow", level: "DIRECT", candidate_evidence: "built Airflow pipelines" },
      { item: "dbt", level: "MISSING", candidate_evidence: "" },
    ],
    titles: [{ item: "Lead Data Engineer", level: "TRANSFERABLE", candidate_evidence: "Staff Data Architect is the equivalent seniority" }],
    responsibilities: [{ item: "Design the data warehouse model and governance", level: "DIRECT", candidate_evidence: "Designed the BigQuery data warehouse" }],
  },
  dimensions: {
    skills: { score: 85, reason: "Equivalent warehouse and orchestration experience.", evidence: [] },
    experience: { score: 90, reason: "10 years, architect level.", evidence: [] },
    responsibilities: { score: 85, reason: "Did the same work.", evidence: [] },
    projects: { score: 80, reason: "Warehouse build.", evidence: [] },
    education: { score: null, reason: "", evidence: [] },
    tools: { score: null, reason: "", evidence: [] },
    softskills: { score: 80, reason: "Mentored five engineers, presented to executives.", evidence: ["Mentored five engineers"] },
  },
  ...over,
});

describe("AI judge: semantic grading + hybrid score", () => {
  it("gives transferable credit, blends 65 / 35 (profile) with the holistic score and keeps the summary", async () => {
    replies = [answer()];
    const j = await withAiScope(() => judgeCandidate(sj, rubric, bq));
    assert.ok(isAiEngine(j.engine), j.engine);
    const r = j.result;
    assert.equal(r.dimensions.skills!.items!.find((i) => i.item === "Snowflake")!.level, "TRANSFERABLE");
    assert.equal(r.holisticScore, 88);
    assert.ok(Math.abs(r.total - (0.65 * r.rubricScore + 0.35 * 88)) <= 1, "a profile card: 65 % checklist, 35 % holistic");
    assert.match(r.recruiterSummary, /same work as Snowflake/);
    assert.equal(j.summary, r.recruiterSummary);
    assert.ok(r.total >= 75, `${r.total}`);
    assert.deepEqual(r.missingSkills, []);
  });

  it("a full resume counts the holistic judgement as much as the checklist (50 / 50)", async () => {
    replies = [answer()];
    const j = await withAiScope(() => judgeCandidate(sj, rubric, bq, { basis: "resume" }));
    const r = j.result;
    assert.ok(Math.abs(r.total - (0.5 * r.rubricScore + 0.5 * 88)) <= 1, `${r.total} vs rubric ${r.rubricScore}`);
  });

  it("a DIRECT claim the text cannot support is downgraded (no invented experience)", () => {
    const base = evaluateCandidate(sj, rubric, bq);
    const j = readJudgement(answer({ evidence: { skills: [{ item: "Snowflake", level: "DIRECT", candidate_evidence: "ran Snowflake in production for years" }, { item: "Python", level: "TRANSFERABLE", candidate_evidence: "" }] } }), bq, base, rubric, sj)!;
    const sf = j.items.skills!.find((i) => i.item === "Snowflake")!;
    assert.equal(sf.level, "IMPLICIT", "not in the text: DIRECT drops to IMPLICIT");
    assert.equal(j.items.skills!.find((i) => i.item === "Python")!.level, "IMPLICIT", "TRANSFERABLE without an explanation drops to IMPLICIT");
  });

  it("an answer without the new fields (older style) still works and the rubric score stands alone", async () => {
    replies = [{ candidateName: "Meera Nair", summary: "Good.", dimensions: { skills: { score: 80, reason: "ok", evidence: [] }, experience: { score: 80, reason: "ok", evidence: [] } } }];
    const j = await withAiScope(() => judgeCandidate(sj, rubric, { ...bq, text: bq.text + " (legacy)" }));
    assert.ok(isAiEngine(j.engine));
    assert.equal(j.result.holisticScore, null);
    assert.equal(j.result.total, j.result.rubricScore);
    assert.equal(j.result.recruiterSummary, "Good.");
  });

  it("the offline rule engine has no holistic score and says nothing it did not compute", () => {
    const r = evaluateCandidate(sj, rubric, bq);
    assert.equal(r.holisticScore, null);
    assert.equal(r.recruiterSummary, "");
    assert.equal(r.total, r.rubricScore);
  });
});
