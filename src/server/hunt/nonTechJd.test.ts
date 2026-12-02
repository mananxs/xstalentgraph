import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { aliasesOf, heuristicExtractJd, skillsFromSections, textHasSkill } from "@/server/ai/heuristic";
import { buildMicroQueries } from "@/server/sourcing/providers/search/xrayQueries";
import type { JobDetails } from "@/server/repositories/jobRepository";
import { evaluateCandidate, type CandidateFacts } from "./evaluate";
import { defaultRubric } from "./rubric";

const JD = `Job Title: MDM SaaS (Cloud) Product 360
Location: Saudi Arabia
Notice Period: 30 Days
Job Description:
Looking for an experienced MDM SaaS (Cloud) Product 360 professional with hands-on experience in Master Data Management, product data management, data integration, data migration, and data governance.
Required Skills:

* MDM SaaS (Cloud)
* Product 360
* Master Data Management
* Product Data Management
* Data Integration
* Data Governance
`;

describe("JDs with no programming language (data / finance / sales ...)", () => {
  it("reads the skills listed under the JD's own heading, exactly as worded", () => {
    const jd = heuristicExtractJd(JD);
    assert.equal(jd.title, "MDM SaaS (Cloud) Product 360");
    assert.deepEqual(jd.requiredSkills, ["MDM SaaS (Cloud)", "Product 360", "Master Data Management", "Product Data Management", "Data Integration", "Data Governance"]);
    assert.deepEqual(jd.locations, ["Saudi Arabia"]);
    assert.deepEqual(jd.languages, [], "no language is needed");
  });
  it("handles other ways of writing a skills section", () => {
    const a = skillsFromSections("About us\nWe are great.\nKey Skills: SAP FICO, Month-end close, IFRS\nResponsibilities:\n- Close books");
    assert.deepEqual(a.required, ["SAP FICO", "Month-end close", "IFRS"]);
    const b = skillsFromSections("Must have:\n• Salesforce CPQ\n• B2B SaaS selling\nNice to have\n- Gainsight\n- MEDDIC\nBenefits:\n- Health cover");
    assert.deepEqual(b.required, ["Salesforce CPQ", "B2B SaaS selling"]);
    assert.deepEqual(b.preferred, ["Gainsight", "MEDDIC"]);
    const c = skillsFromSections("Required skills:\nYou will own the whole accounting lifecycle for several entities across regions and report to the CFO every month.\nMore prose.");
    assert.deepEqual(c.required, [], "a prose paragraph is not a skill list");
  });
  it("recognises the bracketed and abbreviated wordings candidates really use", () => {
    assert.ok(aliasesOf("MDM SaaS (Cloud)").includes("MDM SaaS"));
    assert.ok(textHasSkill("Delivered Informatica MDM SaaS for a retailer", "MDM SaaS (Cloud)"));
    assert.ok(textHasSkill("Configured P360 for supplier onboarding", "Product 360"));
    assert.ok(textHasSkill("Led MDM programmes across regions", "Master Data Management"));
    assert.ok(textHasSkill("Owned product information management (PIM) data models", "Product Data Management"));
    assert.ok(!textHasSkill("Frontend developer using React", "Master Data Management"));
  });
  it("searches only where the job is, not in Indian tech hubs", () => {
    const base = { title: "MDM SaaS (Cloud) Product 360", requiredSkills: ["MDM SaaS (Cloud)", "Product 360"], preferredSkills: [], languages: [], remoteAllowed: false, seniority: null };
    const gulf = buildMicroQueries({ ...base, locations: ["Saudi Arabia"] }, { maxQueries: 20 });
    assert.ok(gulf.length > 0 && gulf.every((q) => /Saudi Arabia/.test(q) && /Riyadh/.test(q)), gulf[0]);
    assert.ok(gulf.every((q) => !/Bengaluru|Bangalore|Pune|Hyderabad/.test(q)));
    const india = buildMicroQueries({ ...base, locations: ["Pune"] }, { maxQueries: 20 });
    assert.ok(india.some((q) => /Bengaluru/.test(q)), "an Indian job still spreads over the Indian hubs");
  });
  it("builds a sensible rubric and scores a matching candidate far above an unrelated one", () => {
    const jd = heuristicExtractJd(JD);
    const job = { id: "j", organizationId: "o", title: jd.title, description: jd.description, requiredSkills: jd.requiredSkills, preferredSkills: [], languages: [], locations: jd.locations, remoteAllowed: false, technologies: [], handsOn: [], experienceYears: null, seniority: null, workMode: null, employmentType: null, source: "pasted", sourceFileName: null, createdAt: new Date() } as unknown as JobDetails;
    const rubric = defaultRubric(job);
    assert.equal(rubric.dimensions.find((d) => d.key === "availability")!.config.maxNoticeDays, 30, "notice period read from the JD");
    assert.equal(rubric.dimensions.find((d) => d.key === "skills")!.config.mustHave!.length, 6);
    const sj = { title: job.title, description: job.description, requiredSkills: jd.requiredSkills, preferredSkills: [], languages: [], locations: ["Saudi Arabia"], remoteAllowed: false, experienceYears: null, seniority: null };
    const good: CandidateFacts = { name: "Omar Khan", role: "MDM Lead", company: "Acme", skills: [], expYears: 9, currentCtcLpa: null, expectedCtcLpa: null, noticeDays: 30, location: "Riyadh, Saudi Arabia", text: "MDM Lead. Delivered Informatica MDM SaaS and Product 360 (P360) implementations: product data management, data integration with ERP, data migration of 2M SKUs and data governance with stewardship workflows. Led a team of 6; cut onboarding time by 40%." };
    const bad: CandidateFacts = { name: "Ravi Teja", role: "Frontend Developer", company: "Zoho", skills: [], expYears: 4, currentCtcLpa: null, expectedCtcLpa: null, noticeDays: 30, location: "Chennai", text: "Frontend developer building React dashboards and design systems." };
    const g = evaluateCandidate(sj, rubric, good);
    const b = evaluateCandidate(sj, rubric, bad);
    assert.ok(g.matchedSkills.length >= 5, `matched: ${g.matchedSkills.join(", ")}`);
    assert.ok(g.total >= 60 && g.total > b.total + 35, `${g.total} vs ${b.total}`);
    assert.ok(b.total <= 30 && b.tier !== "strong");
  });
});
