import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analysisDigest, analyzeLinkedInProfile, detectWorkMode, parseDuration, parseMonth, titleSimilarity, type AnalyzerJob } from "./analyzer";
import type { LinkedInProfile } from "./profileMapper";

const NOW = new Date("2026-12-17T00:00:00Z");
const job: AnalyzerJob = {
  title: "Senior Data Engineer", description: "Build pipelines on Snowflake with Python and Airflow. Hybrid in Pune. B.Tech.", requiredSkills: ["Python", "Snowflake", "Airflow"],
  preferredSkills: ["dbt", "Kafka"], languages: ["Python"], locations: ["Pune"], remoteAllowed: false, workMode: "hybrid", experienceYears: 5, seniority: "Senior",
};
const base: LinkedInProfile = { linkedinId: "x", fullName: "X", headline: null, summary: null, location: null, avatarUrl: null, skills: [], experienceYears: null, emails: [], phoneNumbers: [], profileUrl: "https://www.linkedin.com/in/x", personalWebsite: null, otherLinks: [] };
const strongProfile: LinkedInProfile = {
  ...base, headline: "Senior Data Engineer | Snowflake | Python", location: "Pune, Maharashtra, India", skills: ["Python", "Snowflake", "SQL", "Airflow"],
  summary: "Data engineer who builds pipelines.",
  experiences: [
    { title: "Senior Data Engineer", company: "Acme", fromDate: "Jan 2021", toDate: "Present", duration: null, location: "Pune, Maharashtra, India · Hybrid", description: "Built Snowflake pipelines in Python orchestrated with Airflow; reduced cost 30%." },
    { title: "Data Engineer", company: "Globex", fromDate: "Jun 2018", toDate: "Dec 2020", duration: null, location: "Hyderabad, India · On-site", description: "Python ETL and SQL warehouses." },
  ],
  educations: [{ school: "IIT Bombay", degree: "B.Tech Computer Science", fromDate: "2014", toDate: "2018", description: null }],
};

describe("small readers", () => {
  it("dates, durations, work modes and titles", () => {
    assert.deepEqual(parseMonth("Jan 2020"), { y: 2020, m: 0 });
    assert.deepEqual(parseMonth("September 2019"), { y: 2019, m: 8 });
    assert.deepEqual(parseMonth("2021"), { y: 2021, m: 0 });
    assert.equal(parseDuration("2 yrs 3 mos"), 27);
    assert.equal(parseDuration("8 months"), 8);
    assert.equal(detectWorkMode("Pune, India · Hybrid"), "hybrid");
    assert.equal(detectWorkMode("Remote"), "remote");
    assert.equal(detectWorkMode("Mumbai · On-site"), "onsite");
    assert.equal(detectWorkMode("Mumbai"), "unknown");
    assert.ok(titleSimilarity("Software Engineer", "Software Developer") >= 0.5);
    assert.ok(titleSimilarity("Business Development Executive", "Marketing & Business Development Intern") >= 0.4);
    assert.ok(titleSimilarity("Accountant", "Data Engineer") < 0.2);
  });
});

describe("LinkedIn analyzer", () => {
  it("ranks a profile whose roles PROVE the skills above one that only lists them", () => {
    const strong = analyzeLinkedInProfile(job, strongProfile, NOW);
    const listed = analyzeLinkedInProfile(job, {
      ...base, headline: "Data Enthusiast", location: "Pune, Maharashtra, India", skills: ["Python", "Snowflake", "Airflow", "dbt", "Kafka"],
      experiences: [{ title: "Operations Analyst", company: "Foo", fromDate: "Jan 2020", toDate: "Present", duration: null, location: "Pune, India", description: "Handled reports and operations." }],
    }, NOW);
    assert.ok(strong.score > listed.score + 25, `${strong.score} vs ${listed.score}`);
    assert.equal(strong.skills.find((s) => s.skill === "Snowflake")!.level, "strong");
    assert.equal(listed.skills.find((s) => s.skill === "Snowflake")!.level, "listed");
    assert.ok(listed.concerns.some((c) => /Listed but not shown in any role/.test(c)));
    assert.equal(strong.band, "strong");
  });
  it("reads each role's location and work mode, and judges them against the job", () => {
    const a = analyzeLinkedInProfile(job, strongProfile, NOW);
    assert.deepEqual(a.roles.map((r) => [r.company, r.workMode]), [["Acme", "hybrid"], ["Globex", "onsite"]]);
    assert.equal(a.workMode.job.mode, "hybrid");
    assert.equal(a.workMode.verdict, "match");
    assert.ok(a.workMode.history.hybrid > 0 && a.workMode.history.onsite > 0);
    // somewhere else, remote only: the job is hybrid in Pune
    const far = analyzeLinkedInProfile(job, { ...strongProfile, location: "Bengaluru, India", experiences: strongProfile.experiences!.map((e) => ({ ...e, location: "Bengaluru, India · Remote" })) }, NOW);
    assert.equal(far.workMode.verdict, "partial");
    // somewhere else, on-site: relocation needed
    const onsite = analyzeLinkedInProfile(job, { ...strongProfile, location: "Chennai, India", experiences: strongProfile.experiences!.map((e) => ({ ...e, location: "Chennai, India · On-site" })) }, NOW);
    assert.equal(onsite.workMode.verdict, "mismatch");
    assert.ok(a.score > far.score && far.score > onsite.score, `${a.score} > ${far.score} > ${onsite.score}`);
    // a remote job does not care
    const remote = analyzeLinkedInProfile({ ...job, workMode: "remote", locations: [] }, { ...strongProfile, location: "Chennai, India" }, NOW);
    assert.equal(remote.workMode.verdict, "match");
  });
  it("counts RELEVANT years once, not the total, and not overlaps twice", () => {
    const p: LinkedInProfile = {
      ...strongProfile,
      experiences: [
        { title: "Data Engineer", company: "A", fromDate: "Jan 2019", toDate: "Dec 2021", duration: null, location: "Pune", description: "Python Snowflake pipelines" },
        { title: "Data Engineer", company: "B", fromDate: "Jan 2021", toDate: "Dec 2022", duration: null, location: "Pune", description: "Python Airflow" }, // overlaps A for a year
        { title: "Sales Associate", company: "C", fromDate: "Jan 2012", toDate: "Dec 2018", duration: null, location: "Pune", description: "Retail sales" },
      ],
    };
    const a = analyzeLinkedInProfile(job, p, NOW);
    assert.equal(a.relevantYears, 4); // Jan 2019 - Dec 2022, overlap counted once
    assert.ok((a.totalYears ?? 0) > 10);
  });
  it("a bare headline is provisional: capped and clearly flagged", () => {
    const a = analyzeLinkedInProfile(job, { ...base, headline: "Senior Data Engineer | Snowflake | Python", location: "Pune" }, NOW);
    assert.equal(a.thin, true);
    assert.ok(a.score <= 60);
    assert.ok(a.concerns.some((c) => /provisional/.test(c)));
  });
  it("level matters: an intern is not ranked like a senior for a senior job", () => {
    const intern = analyzeLinkedInProfile(job, { ...strongProfile, experiences: [{ ...strongProfile.experiences![0]!, title: "Data Engineering Intern", fromDate: "Jun 2026", toDate: "Present" }] }, NOW);
    const senior = analyzeLinkedInProfile(job, strongProfile, NOW);
    assert.ok(senior.score > intern.score);
  });
  it("gives the evidence an AI or a recruiter needs as plain lines", () => {
    const text = analysisDigest(analyzeLinkedInProfile(job, strongProfile, NOW));
    assert.match(text, /Role: Senior Data Engineer at Acme/);
    assert.match(text, /Pune, Maharashtra, India, hybrid/);
    assert.match(text, /Skill depth:/);
    assert.match(text, /Relevant experience:/);
  });
});
