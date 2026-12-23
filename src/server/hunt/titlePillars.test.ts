// Regression: Nagabrahmam Sarvepalli scored 75 "Strong Match" for "Senior Data Engineer - Snowflake, dbt & Snowflake Cortex" although nothing in the profile shows
// Snowflake Cortex, Document AI or any AI feature. Causes: "Snowflake Cortex" inherited Snowflake's competitors (Teradata) as "direct equivalents", "Azure" inherited
// Snowflake through "Azure Synapse", generic factors (years, soft skills, wording overlap with responsibilities) averaged the gap away.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { withAiScope } from "@/server/ai/scope";
import type { JobDetails } from "@/server/repositories/jobRepository";
import { judgeCandidate } from "./aiJudge";
import { equivalentsOf, findEquivalent } from "./equivalents";
import { evaluateCandidate, gradeTerm, pillarGaps, type CandidateFacts } from "./evaluate";
import { featureGrade, featureTerm } from "./features";
import { defaultRubric } from "./rubric";

const TITLE = "Senior Data Engineer - Snowflake, dbt & Snowflake Cortex";
const DESC = `Own the Snowflake data platform. 5+ years required.
Responsibilities
- Build and maintain ELT pipelines in Snowflake with dbt.
- Build Cortex LLM functions in Snowflake for text summarisation and classification.
- Implement Cortex Search and RAG over enterprise documents.
- Create Cortex Analyst semantic models in YAML for natural language analytics.
- Use Snowflake Document AI to extract fields from invoices.
- Apply Cortex ML Functions for forecasting and anomaly detection.
- Store embeddings using the VECTOR data type in Snowflake.
- Automate workloads with Snowflake Tasks and Streams.
- Collaborate with stakeholders and communicate clearly with the business.
- Mentor junior engineers and lead delivery.`;
const job = {
  id: "j", organizationId: "o", title: TITLE, description: DESC,
  requiredSkills: ["Snowflake", "dbt", "Snowflake Cortex", "Snowflake Document AI", "Snowflake Tasks", "SQL", "Python"], preferredSkills: ["Azure", "GCP", "Airflow"], languages: [], locations: ["Hyderabad"], remoteAllowed: false, technologies: [], handsOn: [],
  experienceYears: 5, seniority: "Senior", workMode: null, employmentType: null, source: "manual", sourceFileName: null, createdAt: new Date(),
} as unknown as JobDetails;
const rubric = defaultRubric(job);
const sj = { title: job.title, description: job.description, requiredSkills: job.requiredSkills, preferredSkills: job.preferredSkills, languages: [], locations: job.locations, remoteAllowed: false, experienceYears: 5, seniority: "Senior" };

// 9 years, Informatica / Teradata / Snowflake / Azure / AWS, production support, collaboration wording; nothing about AI, Cortex, dbt.
const nagabrahmam: CandidateFacts = {
  name: "Nagabrahmam Sarvepalli", role: "Senior Data Engineer", company: "Capgemini", skills: ["Informatica", "Teradata", "Snowflake", "SQL", "Azure", "AWS", "Python", "Unix"], expYears: 9, currentCtcLpa: null, expectedCtcLpa: null, noticeDays: null,
  location: "Hyderabad", education: "B.Tech",
  text: "9 years in data warehousing. Built ETL pipelines in Informatica PowerCenter loading Teradata and Snowflake on Azure. L1 L2 L3 production support, incident management and SLA monitoring. Wrote complex SQL and Python scripts, migrated Teradata workloads to Snowflake, scheduled loads with Control-M. Collaborated with stakeholders, led a team of 4, presented to clients, worked closely with the business and cross-functional teams in agile scrum. Mentored junior engineers and documented processes.",
};

describe("named features are not their platform, and no competitor stands in for them", () => {
  it("Snowflake Cortex and Document AI have no equivalents (Teradata is not evidence for them)", () => {
    assert.deepEqual(equivalentsOf("Snowflake Cortex"), []);
    assert.deepEqual(equivalentsOf("Snowflake Document AI"), []);
    assert.deepEqual(equivalentsOf("Snowflake Tasks"), []);
    assert.equal(findEquivalent(nagabrahmam.text, "Snowflake Cortex"), null);
    // "Azure" is not "Azure Synapse": it must not inherit the warehouse group, and a warehouse is never evidence for a cloud
    assert.ok(!equivalentsOf("Azure").includes("snowflake"));
    // genuine substitutes still work, exactly
    assert.ok(equivalentsOf("Snowflake").includes("bigquery"));
    assert.ok(equivalentsOf("Tableau").includes("power bi"));
  });
  it("feature terms are recognised, products in their own right are not", () => {
    assert.deepEqual(featureTerm("Snowflake Cortex"), { base: "snowflake", feature: ["cortex"] });
    assert.deepEqual(featureTerm("AWS Lambda"), { base: "aws", feature: ["lambda"] });
    assert.equal(featureTerm("Azure Synapse"), null);
    assert.equal(featureTerm("Azure DevOps"), null);
    assert.equal(featureTerm("Google Cloud Platform"), null);
    assert.equal(featureTerm("Snowflake Data Warehouse"), null);
    assert.equal(featureTerm("Snowflake"), null);
    assert.equal(featureGrade("Experience with Snowflake and Teradata", "Snowflake Cortex"), "missing");
    assert.equal(featureGrade("Used Snowflake and tasks scheduling daily", "Snowflake Tasks"), "implicit");
  });
  it("grades each requirement honestly", () => {
    const h = nagabrahmam.text;
    assert.equal(gradeTerm(h, "Snowflake Cortex", "skill").level, "MISSING");
    assert.equal(gradeTerm(h, "Snowflake Document AI", "skill").level, "MISSING");
    assert.equal(gradeTerm(h, "Snowflake", "skill").level, "DIRECT");
    assert.equal(gradeTerm(h, "GCP", "nice").level, "IMPLICIT", "another cloud is comparable, not the same: partial credit only");
    assert.equal(gradeTerm(h, "dbt", "skill").level, "MISSING");
  });
});

describe("the case: 9 years of Informatica / Teradata, no Cortex, no dbt", () => {
  const r = evaluateCandidate(sj, rubric, nagabrahmam);
  it("is not a Strong Match", () => {
    assert.ok(r.total <= 58, `capped below Strong: ${r.total}`);
    assert.notEqual(r.band, "strong");
  });
  it("names the pillars it could not find, from the job title", () => {
    assert.deepEqual(pillarGaps(TITLE, r.dimensions.skills!.items!).sort(), ["Snowflake Cortex", "dbt"].sort());
    assert.ok(r.concerns[0]!.startsWith("No sign of"), r.concerns[0]);
    assert.match(r.concerns[0]!, /Snowflake Cortex/);
  });
  it("Cortex duties are not reflected just because the wording overlaps", () => {
    const duties = r.dimensions.responsibilities!.items!;
    const cortex = duties.filter((d) => /Cortex|Document AI|VECTOR/.test(d.item));
    assert.ok(cortex.length >= 5, String(cortex.length));
    assert.ok(cortex.every((d) => d.level === "MISSING"), JSON.stringify(cortex.map((d) => [d.item.slice(0, 30), d.level])));
    assert.ok(r.dimensions.responsibilities!.score! < 60, `responsibilities ${r.dimensions.responsibilities!.score}`);
  });
  it("generic factors cannot reach the top any more", () => {
    assert.ok(r.dimensions.softskills!.score! <= 90);
    assert.ok(r.dimensions.experience!.score! < 90, `9 years of the wrong kind: ${r.dimensions.experience!.score}`);
  });
  it("a candidate who really shows the pillars is still a strong match (the gate is not a blanket penalty)", () => {
    const real: CandidateFacts = { ...nagabrahmam, name: "Real One", skills: ["Snowflake", "dbt", "SQL", "Python", "Airflow", "Azure"], text: "9 years. Built Snowflake data platform with dbt models and Airflow. Built Snowflake Cortex LLM functions for text classification, implemented Cortex Search for RAG over documents, created Cortex Analyst semantic models in YAML, used Snowflake Document AI for invoice extraction and Cortex ML Functions for forecasting, stored embeddings in the VECTOR data type, automated pipelines with Snowflake Tasks and Streams. Led a team of 4, mentored engineers, presented to stakeholders." };
    const s = evaluateCandidate(sj, rubric, real);
    assert.ok(s.total >= 75, String(s.total));
    assert.deepEqual(pillarGaps(TITLE, s.dimensions.skills!.items!), []);
  });
  it("two missing pillars is a weak match", () => {
    const none: CandidateFacts = { ...nagabrahmam, skills: ["Informatica", "Teradata", "SQL"], text: "9 years of Informatica and Teradata ETL, production support, SQL." };
    const s = evaluateCandidate(sj, rubric, none);
    assert.ok(s.total <= 48, String(s.total));
    assert.equal(s.band === "strong" || s.band === "potential" && s.total > 48, false);
  });
});

describe("the AI judge cannot be more generous than the rules allow", () => {
  const realFetch = globalThis.fetch;
  beforeEach(() => {
    process.env.GROQ_API_KEY = "platform-groq-key-0000000000";
    process.env.GROQ_MODELS = "openai/gpt-oss-20b";
    const reply = {
      candidateName: "Nagabrahmam Sarvepalli", recruiter_summary: "Strong data engineer.", holistic_recruiter_score: 85,
      dimensions: { skills: { score: 85, reason: "x", evidence: [] }, experience: { score: 90, reason: "x", evidence: [] }, projects: { score: 80, reason: "x", evidence: [] }, education: { score: 100, reason: "x", evidence: [] }, tools: { score: 70, reason: "x", evidence: [] }, softskills: { score: 100, reason: "x", evidence: [] }, responsibilities: { score: 91, reason: "x", evidence: [] } },
      evidence: {
        skills: [
          { item: "Snowflake", level: "DIRECT", candidate_evidence: "Snowflake" },
          { item: "dbt", level: "MISSING", candidate_evidence: "" },
          { item: "Snowflake Cortex", level: "TRANSFERABLE", candidate_evidence: "Teradata, a direct equivalent" },
          { item: "Snowflake Document AI", level: "TRANSFERABLE", candidate_evidence: "Teradata, a direct equivalent" },
          { item: "Snowflake Tasks", level: "TRANSFERABLE", candidate_evidence: "Teradata, a direct equivalent" },
          { item: "SQL", level: "DIRECT", candidate_evidence: "SQL" }, { item: "Python", level: "DIRECT", candidate_evidence: "Python" },
          { item: "Azure", level: "DIRECT", candidate_evidence: "Azure" }, { item: "GCP", level: "TRANSFERABLE", candidate_evidence: "AWS, a direct equivalent" }, { item: "Airflow", level: "TRANSFERABLE", candidate_evidence: "Control-M, a scheduler" },
        ],
        responsibilities: job.description.split("\n").filter((l) => l.startsWith("- ")).map((l) => ({ item: l.slice(2), level: "DIRECT", candidate_evidence: "Built ETL pipelines" })),
      },
    };
    globalThis.fetch = (async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }), { status: 200 })) as typeof fetch;
  });
  afterEach(() => { globalThis.fetch = realFetch; });
  it("downgrades 'Teradata is a direct equivalent' claims, cloud swaps and wording-only duties, and applies the pillar gate", async () => {
    const j = await withAiScope(() => judgeCandidate(sj, rubric, nagabrahmam));
    assert.ok(j.engine !== "rules", j.engine);
    const level = (n: string) => j.result.dimensions.skills!.items!.find((i) => i.item === n)!.level;
    assert.equal(level("Snowflake Cortex"), "MISSING");
    assert.equal(level("Snowflake Document AI"), "MISSING");
    assert.equal(level("GCP"), "IMPLICIT");
    assert.equal(level("Snowflake"), "DIRECT");
    const duties = j.result.dimensions.responsibilities!.items!;
    assert.ok(duties.filter((d) => /Cortex|Document AI|VECTOR/.test(d.item)).every((d) => d.level === "MISSING"));
    assert.ok(j.result.total <= 58, `AI path capped too: ${j.result.total} (${j.result.band})`);
    assert.notEqual(j.result.band, "strong");
  });
});
