import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evaluateCandidate, type CandidateFacts } from "./evaluate";
import { defaultRubric, readJdConstraints, sanitizeRubric } from "./rubric";
import type { JobDetails } from "@/server/repositories/jobRepository";

const job = {
  id: "j", organizationId: "o", title: "Senior SRE", description: "Own reliability. Up to 30 LPA. Notice period 30 days. B.Tech required.",
  requiredSkills: ["Kubernetes", "Go", "AWS"], preferredSkills: ["Terraform"], languages: [], locations: ["Hyderabad"], remoteAllowed: false, technologies: [], handsOn: [],
  experienceYears: 5, seniority: null, workMode: null, employmentType: null, source: "manual", sourceFileName: null, createdAt: new Date(),
} as unknown as JobDetails;
const rubric = defaultRubric(job);
const scoringJob = { title: job.title, description: job.description, requiredSkills: job.requiredSkills, preferredSkills: job.preferredSkills, languages: [], locations: job.locations, remoteAllowed: false, experienceYears: 5, seniority: null };

const strong: CandidateFacts = {
  name: "A", role: "SRE", company: "Acme", skills: ["Kubernetes", "Go", "AWS", "Terraform"], expYears: 7, currentCtcLpa: 24, expectedCtcLpa: 28, noticeDays: 30,
  location: "Hyderabad", education: "B.Tech Computer Science", text: "Built Kubernetes platform on AWS with Go and Terraform, cut deploy time 40% and reduced incidents by 60%. Led SRE team.",
};

describe("JD constraints", () => {
  it("reads budget, notice and education only when the JD states them", () => {
    assert.deepEqual(readJdConstraints(job.description), { minLpa: null, maxLpa: 30, maxNoticeDays: 30, education: ["B.Tech"] });
    assert.deepEqual(readJdConstraints("Great job."), { minLpa: null, maxLpa: null, maxNoticeDays: null, education: [] });
  });
});

describe("evaluateCandidate", () => {
  it("scores a complete strong candidate as a strong match with full evidence", () => {
    const r = evaluateCandidate(scoringJob, rubric, strong);
    assert.equal(r.tier, "strong");
    assert.ok(r.total >= 75, String(r.total));
    assert.equal(r.evidenceCoverage, 1);
    assert.deepEqual(r.missingInfo, []);
  });

  it("an UNKNOWN expected CTC is missing information, never a mismatch (and it is only a flag by default)", () => {
    const r = evaluateCandidate(scoringJob, rubric, { ...strong, expectedCtcLpa: null, currentCtcLpa: null });
    assert.equal(r.dimensions.compensation!.status, "missing");
    assert.ok(!r.concerns.some((c) => c.startsWith("Compensation")));
    assert.ok(r.total >= 70, `score must not drop because CTC is unknown: ${r.total}`);
  });

  it("a KNOWN expectation above budget is a flagged mismatch that never changes the score, and nobody can give it a weight", () => {
    const flagged = evaluateCandidate(scoringJob, rubric, { ...strong, expectedCtcLpa: 50 });
    assert.equal(flagged.dimensions.compensation!.status, "mismatch");
    assert.ok(flagged.concerns.some((c) => c.startsWith("Compensation fit") && c.includes("flag only")));
    assert.equal(flagged.total, evaluateCandidate(scoringJob, rubric, strong).total);
    const tried = sanitizeRubric({ dimensions: [{ key: "compensation", weight: 20, enabled: true, config: { maxLpa: 30 } }] }, rubric);
    assert.equal(tried.dimensions.find((d) => d.key === "compensation")!.weight, 0);
    assert.equal(evaluateCandidate(scoringJob, tried, { ...strong, expectedCtcLpa: 50 }).total, flagged.total);
  });

  it("the standard rubric: seven scored factors with the fixed weights worth 100, three flags worth 0", () => {
    const scored = rubric.dimensions.filter((d) => d.enabled);
    assert.deepEqual(scored.map((d) => [d.key, d.weight]), [["skills", 30], ["experience", 20], ["responsibilities", 15], ["projects", 15], ["education", 5], ["tools", 10], ["softskills", 5]]);
    assert.equal(scored.reduce((s, d) => s + d.weight, 0), 100);
    assert.deepEqual(rubric.dimensions.filter((d) => !d.enabled).map((d) => [d.key, d.weight]), [["compensation", 0], ["availability", 0], ["location", 0]]);
  });

  it("ONE matching factor can never make a candidate look like a perfect fit (the 90-from-career-alone bug)", () => {
    // Exactly the target title and nothing else: no skills, no years, no projects, no tools, no education.
    const titleOnly = evaluateCandidate(scoringJob, rubric, { skills: [], role: "Senior SRE", expYears: null, currentCtcLpa: null, expectedCtcLpa: null, noticeDays: null, text: "Senior SRE" });
    assert.ok(titleOnly.total <= 30, `one factor must not carry the score: ${titleOnly.total}`);
    assert.notEqual(titleOnly.tier, "strong");
    assert.ok(titleOnly.missingInfo.length >= 4, "everything unproven is listed as missing");
    // Every factor shown: strong fit.
    assert.ok(evaluateCandidate(scoringJob, rubric, strong).total > titleOnly.total + 40);
  });

  it("a candidate who proves more factors scores higher than one who proves fewer", () => {
    const some = evaluateCandidate(scoringJob, rubric, { ...strong, education: undefined, text: "SRE at Acme. Kubernetes, Go." });
    const all = evaluateCandidate(scoringJob, rubric, strong);
    assert.ok(all.total > some.total);
    assert.ok(all.evidenceCoverage > some.evidenceCoverage);
  });

  it("a card with little data is Needs More Info / Provisional instead of a confident score", () => {
    const sparse = evaluateCandidate(scoringJob, rubric, { skills: [], expYears: null, currentCtcLpa: null, expectedCtcLpa: null, noticeDays: null, text: "" });
    assert.equal(sparse.tier, "needs_info");
    const partial = evaluateCandidate(scoringJob, rubric, { ...strong, education: undefined, skills: [], expYears: null, text: "SRE at Acme." });
    assert.ok(["provisional", "needs_info"].includes(partial.tier), partial.tier);
  });

  it("a wrong city is a mismatch; remote jobs forgive it", () => {
    const far = evaluateCandidate(scoringJob, rubric, { ...strong, location: "Pune" });
    assert.equal(far.dimensions.location!.status, "mismatch");
    const remote = evaluateCandidate({ ...scoringJob, remoteAllowed: true }, sanitizeRubric({ dimensions: [{ key: "location", weight: 10, enabled: true, config: { remote: true } }] }, rubric), { ...strong, location: "Pune" });
    assert.equal(remote.dimensions.location!.status, "confirmed");
  });

  it("an irrelevant candidate is weak and capped by the must-have gate", () => {
    const r = evaluateCandidate(scoringJob, rubric, { ...strong, skills: ["Sales", "Presentation"], role: "Manager", text: "Sales manager with presentation skills and client relationships." });
    assert.equal(r.band, "weak");
    assert.ok(r.total < 55);
  });

  it("weights, switches and custom criteria cannot be changed by anyone", () => {
    const tampered = sanitizeRubric({ dimensions: [{ key: "skills", weight: 100, enabled: true, config: {} }, { key: "projects", weight: 0, enabled: false, config: {} }, { key: "location", weight: 40, enabled: true, config: {} }], custom: [{ name: "On-call", weight: 20, keywords: ["on-call", "pager"] }] }, rubric);
    assert.deepEqual(tampered.dimensions.map((d) => [d.key, d.weight, d.enabled]), rubric.dimensions.map((d) => [d.key, d.weight, d.enabled]));
    assert.equal(tampered.custom.length, 0);
    assert.equal(evaluateCandidate(scoringJob, tampered, strong).total, evaluateCandidate(scoringJob, rubric, strong).total);
  });

  it("sanitizeRubric keeps the job's TARGETS (what to look for) but ignores weights", () => {
    const r = sanitizeRubric({ dimensions: [{ key: "skills", weight: 9999, enabled: true, config: { mustHave: ["Go", " "] } }, { key: "bogus", weight: 5 }], custom: [{ name: "", keywords: ["x"] }] }, rubric);
    assert.equal(r.dimensions.find((d) => d.key === "skills")!.weight, 30);
    assert.deepEqual(r.dimensions.find((d) => d.key === "skills")!.config.mustHave, ["Go"]);
    assert.equal(r.dimensions.length, 10);
    assert.equal(r.custom.length, 0);
  });

  it("a candidate matching ONLY the skills is not placed above a well-rounded candidate (the reported bug)", () => {
    const skillsOnly: CandidateFacts = { name: "S", skills: ["Kubernetes", "Go", "AWS", "Terraform"], expYears: null, currentCtcLpa: null, expectedCtcLpa: null, noticeDays: null, text: "Kubernetes, Go, AWS, Terraform." };
    const rounded: CandidateFacts = { ...strong, skills: ["Kubernetes", "Go", "AWS"], text: "SRE at Acme for 7 years. Built Kubernetes platform on AWS with Go, cut deploy time 40%. Led SRE team of 6, presented to stakeholders. Own reliability for payments." };
    const a = evaluateCandidate(scoringJob, rubric, skillsOnly);
    const b = evaluateCandidate(scoringJob, rubric, rounded);
    assert.ok(a.total <= 55 && a.tier !== "strong", `skills alone must not carry the score: ${a.total} ${a.tier}`);
    assert.ok(b.total > a.total + 15, `${b.total} vs ${a.total}`);
  });

  it("education & certifications: judged only on what the job asks for", () => {
    const job2 = { ...scoringJob, description: "PMP certified project manager. MBA preferred." };
    const rub = defaultRubric({ ...job, description: job2.description, title: "Project Manager" } as unknown as JobDetails);
    const ed = rub.dimensions.find((d) => d.key === "education")!;
    assert.deepEqual(ed.config.certifications, ["PMP"]);
    assert.deepEqual(ed.config.required, ["MBA"]);
    const yes = evaluateCandidate(job2, rub, { skills: [], expYears: 8, currentCtcLpa: null, expectedCtcLpa: null, noticeDays: null, education: "MBA, Finance", text: "Project manager with PMP certification who delivered 12 programmes on time and budget for banking clients." });
    const no = evaluateCandidate(job2, rub, { skills: [], expYears: 8, currentCtcLpa: null, expectedCtcLpa: null, noticeDays: null, education: "B.A. History", text: "Project manager who delivered 12 programmes on time and budget for banking clients." });
    assert.equal(yes.dimensions.education!.score, 100);
    assert.ok(no.dimensions.education!.score! <= 30);
    const none = evaluateCandidate(scoringJob, defaultRubric({ ...job, description: "Own reliability." } as unknown as JobDetails), strong);
    assert.equal(none.dimensions.education!.status, "skipped", "nothing asked for = left out, not zero");
  });

  it("role & responsibility alignment compares the JD's duties with what the person did", () => {
    const desc = "About us\nResponsibilities:\n- Lead data migration from legacy ERP to the cloud\n- Define data governance policies and stewardship workflows\n- Manage stakeholder communication with business owners\nRequirements:\n- 5 years";
    const rub = defaultRubric({ ...job, title: "MDM Lead", description: desc } as unknown as JobDetails);
    const duties = rub.dimensions.find((d) => d.key === "responsibilities")!.config.responsibilities!;
    assert.equal(duties.length, 3);
    const sj2 = { ...scoringJob, title: "MDM Lead", description: desc };
    const did: CandidateFacts = { skills: [], expYears: 6, currentCtcLpa: null, expectedCtcLpa: null, noticeDays: null, role: "MDM Lead", text: "Led data migration of a legacy ERP to the cloud for a retailer, defined data governance policies and stewardship workflows, and handled stakeholder communication with business owners." };
    const didnt: CandidateFacts = { ...did, role: "Frontend Developer", text: "Built responsive React interfaces and design systems for a consumer mobile app used by millions of people every day." };
    const a = evaluateCandidate(sj2, rub, did).dimensions.responsibilities!;
    const b = evaluateCandidate(sj2, rub, didnt).dimensions.responsibilities!;
    assert.ok(a.score! >= 80, `${a.score}`);
    assert.ok(b.score! <= 30, `${b.score}`);
  });

  it("soft skills are read from what the person did, and with no sign they are neutral, never zero and never 'missing information'", () => {
    const led: CandidateFacts = { ...strong, text: strong.text + " Mentored four engineers and presented the roadmap to executives; worked cross-functionally with product." };
    const withSigns = evaluateCandidate(scoringJob, rubric, led);
    assert.equal(withSigns.dimensions.softskills!.status, "confirmed");
    assert.ok(withSigns.dimensions.softskills!.score! >= 70);
    const silent: CandidateFacts = { ...strong, text: "Built Kubernetes platform on AWS with Go and Terraform, cut deploy time 40% and reduced incidents by 60%." };
    const r = evaluateCandidate(scoringJob, rubric, silent);
    assert.equal(r.dimensions.softskills!.status, "missing");
    assert.ok(!r.missingInfo.includes("Communication, leadership & soft skills"), "not listed as missing information");
    const perfectSoft = evaluateCandidate(scoringJob, rubric, { ...silent, text: silent.text + " Led a team, presented to stakeholders, collaborated cross-functionally." });
    assert.ok(perfectSoft.total >= r.total && perfectSoft.total - r.total <= 5, `${perfectSoft.total} vs ${r.total}`);
    assert.ok(r.total > 0);
  });
});

describe("legacy rubric upgrade", () => {
  it("upgrades the previous seven-dimension format to the standard one and keeps what the recruiter set", async () => {
    const { isLegacyRubric, upgradeRubric } = await import("./rubric");
    const legacy = {
      dimensions: [
        { key: "skills", label: "Skills", weight: 30, enabled: true, config: { mustHave: ["Go", "Rust"], nice: ["Terraform"] } },
        { key: "experience", label: "Experience", weight: 20, enabled: true, config: { minYears: 8, maxYears: 12 } },
        { key: "compensation", label: "Compensation", weight: 10, enabled: true, config: { maxLpa: 40 } },
        { key: "availability", label: "Availability", weight: 10, enabled: true, config: { maxNoticeDays: 45 } },
        { key: "location", label: "Location", weight: 10, enabled: true, config: { locations: ["Pune"], remote: true } },
        { key: "education", label: "Education", weight: 5, enabled: true, config: { required: ["B.Tech"] } },
        { key: "career", label: "Career Background", weight: 15, enabled: true, config: { targetTitles: ["Staff SRE"], industries: ["Fintech"] } },
      ],
      custom: [{ name: "On-call", weight: 5, keywords: ["pager"] }],
    } as unknown as ReturnType<typeof defaultRubric>;
    assert.equal(isLegacyRubric(legacy), true);
    assert.equal(isLegacyRubric(rubric), false);
    // A rubric in the current format whose weight was edited is replaced too.
    const edited = { ...rubric, dimensions: rubric.dimensions.map((d) => (d.key === "skills" ? { ...d, weight: 60 } : d)) };
    assert.equal(isLegacyRubric(edited), true);
    assert.equal(upgradeRubric(edited, job).dimensions.find((d) => d.key === "skills")!.weight, 30);
    const up = upgradeRubric(legacy, job);
    assert.equal(isLegacyRubric(up), false);
    const get = (k: string) => up.dimensions.find((d) => d.key === k)!;
    assert.deepEqual(get("skills").config.mustHave, ["Go", "Rust"]);
    assert.equal(get("experience").config.minYears, 8);
    assert.deepEqual(get("experience").config.targetTitles, ["Staff SRE"]);
    assert.deepEqual(get("experience").config.industries, ["Fintech"]);
    assert.equal(get("compensation").config.maxLpa, 40);
    assert.deepEqual(get("location").config.locations, ["Pune"]);
    assert.equal(up.custom.length, 0, "custom criteria are dropped");
    assert.equal(up.dimensions.filter((d) => d.enabled).reduce((s, d) => s + d.weight, 0), 100);
  });
});
