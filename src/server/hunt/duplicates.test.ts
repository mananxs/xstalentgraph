import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { groupDuplicates } from "./duplicates";

const row = (id: string, name: string, o: Record<string, unknown> = {}) => ({ id, name, headline: null, experienceYears: null, location: null, sources: ["naukri"], emails: [], phoneNumbers: [], phone: null, createdAt: new Date("2026-01-01"), matches: [], ...o }) as never;

describe("duplicate candidates", () => {
  it("same e-mail or phone = high confidence, even with a different spelling", () => {
    const g = groupDuplicates([row("a", "Asha Verma", { emails: ["a@x.com"] }), row("b", "Asha V", { emails: ["A@X.com"] }), row("c", "Ravi Kumar", { phoneNumbers: ["+91 99999 11111"] }), row("d", "Ravi K Kumar", { phone: "09999911111" })]);
    assert.equal(g.length, 2);
    assert.ok(g.every((x) => x.confidence === "high"));
  });
  it("same name and company = high; Naukri and Shine records are grouped", () => {
    const g = groupDuplicates([row("a", "Poonam Vashist", { headline: "Tech Lead at Aon", sources: ["naukri"] }), row("b", "Poonam Vashist", { headline: "Technical Lead at AON", sources: ["shine"] })]);
    assert.equal(g.length, 1);
    assert.deepEqual(g[0]!.reasons, ["same name and company"]);
  });
  it("same name, close experience and city = only 'possible'", () => {
    const g = groupDuplicates([row("a", "Amit Shah", { experienceYears: 7, location: "Bengaluru" }), row("b", "Amit Shah", { experienceYears: 7.5, location: "Bangalore" })]);
    assert.equal(g[0]!.confidence, "possible");
  });
  it("NEVER groups on name alone, or different companies / experience", () => {
    assert.equal(groupDuplicates([row("a", "Amit Shah"), row("b", "Amit Shah")]).length, 0);
    assert.equal(groupDuplicates([row("a", "Amit Shah", { headline: "Dev at Acme" }), row("b", "Amit Shah", { headline: "Dev at Globex" })]).length, 0);
    assert.equal(groupDuplicates([row("a", "Amit Shah", { experienceYears: 3, location: "Pune" }), row("b", "Amit Shah", { experienceYears: 12, location: "Pune" })]).length, 0);
  });
  it("site banner text is not a person: 'AI found' candidates are never grouped", () => {
    assert.equal(groupDuplicates([row("a", "AI found", { headline: "Dev at Acme" }), row("b", "AI found", { headline: "Dev at Acme" })]).length, 0);
  });
});
