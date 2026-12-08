import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readBudget } from "./rubric";

describe("the budget a JD states", () => {
  it("reads a bracket in the usual spellings", () => {
    for (const t of ["CTC: 12-15 LPA", "Budget 12 - 15 Lacs", "Salary: \u20b912\u201315 lakhs per annum", "12 to 15 LPA", "Compensation INR 12L - 15L", "Offer: 12-15 LPA (negotiable)"]) {
      assert.deepEqual(readBudget(t), { minLpa: 12, maxLpa: 15 }, t);
    }
  });
  it("reads a single cap", () => {
    assert.deepEqual(readBudget("Up to 30 LPA"), { minLpa: null, maxLpa: 30 });
    assert.deepEqual(readBudget("Budget: 18.5 lakhs"), { minLpa: null, maxLpa: 18.5 });
  });
  it("never mistakes years of experience for money, and invents nothing", () => {
    assert.deepEqual(readBudget("5-8 years of experience in Java"), { minLpa: null, maxLpa: null });
    assert.deepEqual(readBudget("Great team, remote friendly."), { minLpa: null, maxLpa: null });
    assert.deepEqual(readBudget("Experience: 3 to 7 years. CTC 12-15 LPA"), { minLpa: 12, maxLpa: 15 });
  });
});
