import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildMicroQueries, isEntryLevel, seniorityOf } from "./xrayQueries";

const job = (title: string, extra: Record<string, unknown> = {}) => ({ title, requiredSkills: ["Python", "SQL"], preferredSkills: [], languages: [], locations: ["Pune"], seniority: null, ...extra }) as never;

describe("LinkedIn X-ray searches for entry-level jobs", () => {
  it("recognises interns, trainees, freshers and graduates", () => {
    for (const t of ["Data Science Intern", "Software Engineering Internship", "Graduate Trainee - Java", "Fresher Python Developer", "Entry-level Analyst"]) assert.ok(isEntryLevel(job(t)), t);
    assert.ok(!isEntryLevel(job("Senior Data Scientist")));
  });
  it("searches how interns describe themselves, and rules senior people out", () => {
    const qs = buildMicroQueries(job("Data Science Intern"));
    assert.ok(qs.length > 0);
    for (const q of qs) {
      assert.match(q, /"Intern" OR "Internship" OR "Trainee" OR "Student"/);
      assert.match(q, /-senior -lead -manager/);
    }
    assert.ok(qs.slice(0, 4).some((q) => q.includes('"Data Science"')), "the strict queries keep the role words, without the level word glued on");
  });
  it("does not change the searches of an experienced job", () => {
    const qs = buildMicroQueries(job("Senior Data Scientist"));
    assert.ok(qs.every((q) => !/Intern|-senior/.test(q)));
    assert.ok(qs[0]!.includes('"Senior Data Scientist"') || qs.some((q) => q.includes("Senior")));
  });
  it("an entry-level job has no 'Senior'-style label", () => assert.equal(seniorityOf(job("Marketing Intern")), null));
});
