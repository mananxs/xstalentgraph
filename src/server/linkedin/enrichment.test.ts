import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildLinkedInProfileText } from "@/server/ai/profileText";
import { mapEnrichedProfile } from "./profileMapper";

const worker = {
  linkedinUrl: "https://in.linkedin.com/in/Asha-Rao-12/?trk=x",
  name: "Asha Rao",
  headline: null,
  location: "Pune, India",
  about: "Platform engineer. Write to asha@example.com or +91 98765 43210.",
  experiences: [
    { title: "Senior SRE", company: "Acme", fromDate: "Jan 2020", toDate: "Present", description: "Built Kubernetes platform on AWS; cut incidents 60%." },
    { title: "SRE", company: "Zoho", fromDate: "2017", toDate: "Dec 2019", description: null },
    { title: null, company: null },
  ],
  educations: [{ school: "COEP", degree: "B.Tech", fromDate: "2012", toDate: "2016" }],
  skills: ["Go", "Kubernetes", "go"],
  certifications: [{ name: "CKA", issuer: "CNCF", issuedDate: "2022" }, { name: "" }],
  connections: null,
  avatarUrl: null,
  emails: ["Asha@Example.com"],
  phones: ["+91 98765 43210"],
};

describe("enrichment payload mapping", () => {
  it("maps the worker's JSON to a LinkedInProfile (id, headline, years, contacts, lists)", () => {
    const p = mapEnrichedProfile(worker, new Date("2026-11-01"))!;
    assert.equal(p.linkedinId, "asha-rao-12");
    assert.equal(p.profileUrl, "https://www.linkedin.com/in/asha-rao-12");
    assert.equal(p.headline, "Senior SRE at Acme", "derived from the latest role when the worker has no headline");
    assert.equal(p.fullName, "Asha Rao");
    assert.ok(p.experienceYears !== null && p.experienceYears >= 9 && p.experienceYears <= 9.9, `years from dates: ${p.experienceYears}`);
    assert.deepEqual(p.skills, ["Go", "Kubernetes"], "de-duplicated");
    assert.deepEqual(p.certifications, [{ name: "CKA", issuer: "CNCF", issuedDate: "2022" }], "empty names dropped");
    assert.equal(p.emails[0], "asha@example.com");
    assert.ok(p.phoneNumbers.length >= 1);
    assert.equal(p.experiences!.length, 3);
    assert.equal(p.connections, null);
  });
  it("accepts snake_case and tolerates missing / null fields", () => {
    const p = mapEnrichedProfile({ linkedin_url: "https://www.linkedin.com/in/x-y", experience: [{ position_title: "Dev", institution_name: "Co", from_date: "2020" }], education: null, skills: null })!;
    assert.equal(p.headline, "Dev at Co");
    assert.deepEqual(p.skills, []);
    assert.equal(p.educations!.length, 0);
    assert.equal(mapEnrichedProfile({ name: "No url" }), null);
    assert.equal(mapEnrichedProfile("nope"), null);
    assert.equal(mapEnrichedProfile({ linkedinUrl: "https://example.com/in/x" }), null);
  });
  it("builds the full profile text: work history, education, certifications, and no contact details", () => {
    const p = mapEnrichedProfile(worker, new Date("2026-11-01"))!;
    const t = buildLinkedInProfileText({ headline: p.headline, summary: p.summary, location: p.location, skills: p.skills, experienceYears: p.experienceYears, experiences: p.experiences, educations: p.educations, certifications: p.certifications });
    assert.match(t, /Work history:\n- Senior SRE at Acme \(Jan 2020 - Present\): Built Kubernetes platform on AWS; cut incidents 60%\./);
    assert.match(t, /- SRE at Zoho \(2017 - Dec 2019\)/);
    assert.match(t, /Education: B\.Tech, COEP \(2016\)/);
    assert.match(t, /Certifications: CKA - CNCF/);
    assert.match(t, /Skills: Go, Kubernetes/);
    assert.ok(!/asha@example\.com|98765/.test(t), "contact details never reach the scorer");
  });
  it("keeps the old Google-only text unchanged", () => {
    assert.equal(buildLinkedInProfileText({ headline: "SRE", summary: null, location: "Pune", skills: [], experienceYears: null }), "Bio: SRE\nLocation: Pune");
  });
});
