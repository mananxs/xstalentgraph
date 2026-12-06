import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { matchResumeName, parseNaukriResumeName } from "./resumeName";

describe("Naukri resume file names", () => {
  it("reads the name and the experience out of the real format", () => {
    const p = parseNaukriResumeName("Naukri_DeepakChaturvedi[3y_5m].pdf")!;
    assert.deepEqual([p.name, p.key, p.years, p.months, p.expYears, p.ext], ["Deepak Chaturvedi", "deepakchaturvedi", 3, 5, 3.4, "pdf"]);
    const q = parseNaukriResumeName("C:\\Users\\hr\\Downloads\\Naukri_AshaRao[10y_0m].docx")!;
    assert.deepEqual([q.name, q.expYears, q.ext], ["Asha Rao", 10, "docx"]);
    assert.equal(parseNaukriResumeName("Naukri_RaviKumar[7y].pdf")!.expYears, 7);
    assert.equal(parseNaukriResumeName("Naukri_Meera Nair[2y_11m] (1).PDF")!.name, "Meera Nair");
    assert.equal(parseNaukriResumeName("Naukri_PriyaS.pdf")!.expYears, null);
  });
  it("ignores every other file", () => {
    for (const f of ["resume.pdf", "Deepak_CV.pdf", "naukri.txt", "Naukri_X[3y_5m].exe", "Naukri_[3y_5m].pdf"]) assert.equal(parseNaukriResumeName(f), null, f);
  });
  const file = parseNaukriResumeName("Naukri_DeepakChaturvedi[3y_5m].pdf")!;
  it("a confident match needs the name AND an agreeing experience", () => {
    assert.equal(matchResumeName(file, { id: "1", name: "Deepak Chaturvedi", experienceYears: 3.4 })!.confidence, "high");
    assert.equal(matchResumeName(file, { id: "1", name: "DEEPAK  chaturvedi", experienceYears: 4 })!.confidence, "high", "within one year");
    assert.equal(matchResumeName(file, { id: "1", name: "Deepak Chaturvedi", experienceYears: 9 })!.confidence, "low", "same name, other person");
    assert.equal(matchResumeName(file, { id: "1", name: "Deepak Chaturvedi", experienceYears: null })!.confidence, "possible");
  });
  it("other people do not match", () => {
    assert.equal(matchResumeName(file, { id: "1", name: "Ravi Kumar", experienceYears: 3.4 }), null);
    assert.equal(matchResumeName(file, { id: "1", name: null, experienceYears: 3 }), null);
    assert.equal(matchResumeName(file, { id: "1", name: "Deepak Sharma", experienceYears: 3.4 })!.confidence, "low", "first name only");
  });
});
