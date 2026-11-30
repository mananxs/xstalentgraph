import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resultMatchesCard } from "../src/shared/util";

const card = "Santhosh Kumar\n7y 0m  ₹ 12 Lacs  Hyderabad\nCurrent DevOps Engineer at Aptly Tech";

describe("resultMatchesCard", () => {
  it("accepts a result about the same person", () => assert.ok(resultMatchesCard({ fullName: "Santhosh Kumar", currentCompany: "Aptly Tech" }, card)));
  it("rejects another candidate's result (the reported bug)", () => assert.equal(resultMatchesCard({ fullName: "Pooja Jaiswar", currentCompany: "Capgemini" }, card), false));
  it("rejects right name but wrong company", () => assert.equal(resultMatchesCard({ fullName: "Santhosh Kumar", currentCompany: "Capgemini" }, card), false));
  it("cannot judge a result with no extracted block or no name, so accepts it", () => {
    assert.ok(resultMatchesCard(undefined, card));
    assert.ok(resultMatchesCard({ fullName: "" }, card));
  });
  it("tolerates a surname-only difference of case/punctuation", () => assert.ok(resultMatchesCard({ fullName: "santhosh  kumar." }, card)));
});

import { attemptsFor, buildUrl, candidateParams, classifyUrl, flattenToText, hasCandidateParams, htmlToText, humanDelay, idsFromUrls, learnIds, listingToCards, problemOf, sanitizeHeaders } from "../src/shared/gateway";

describe("gateway helpers", () => {
  const base = "https://resdex.naukri.com/cloudgateway-resdex/recruiter-js-profile-services/v0/companies/11/recruiters/22/jsprofile";
  it("classifies the gateway calls by path", () => {
    assert.equal(classifyUrl(base), "profile");
    assert.equal(classifyUrl(`${base}/htmlcv`), "htmlcv");
    assert.equal(classifyUrl(`${base}/download/resume?AT=1&resId=x`), "resume");
    assert.equal(classifyUrl("https://resdex.naukri.com/cloudgateway-resdex/recruiter-js-profile-listing-services/v0/simCvs/results"), "simcv");
    assert.equal(classifyUrl("https://resdex.naukri.com/cloudgateway-resdex/recruiter-js-profile-listing-services/v0/search"), "listing");
    assert.equal(classifyUrl("https://example.com/x"), null);
  });
  it("learns the company / recruiter ids from the page's own calls, never from a constant", () => {
    assert.deepEqual(learnIds(`${base}/htmlcv`), { companyId: "11", recruiterId: "22" });
    assert.deepEqual(idsFromUrls(["https://x/y", base]), { companyId: "11", recruiterId: "22" });
    assert.equal(idsFromUrls(["https://x/y"]), null);
  });
  it("reads the candidate's parameters from a link, case-insensitively", () => {
    const p = candidateParams("https://resdex.naukri.com/profile?RESID=abc&Uname=u1&searchParamStr=sp&sid=9&other=1");
    assert.deepEqual(p, { resId: "abc", uname: "u1", searchParamStr: "sp", sid: "9" });
    assert.ok(hasCandidateParams(p));
    assert.ok(!hasCandidateParams(candidateParams("https://resdex.naukri.com/profile?x=1")));
    assert.deepEqual(candidateParams(null), {});
  });
  it("builds the URLs with the learned ids, the candidate's params and AT = the current time", () => {
    const ids = { companyId: "11", recruiterId: "22" };
    const p = { resId: "r1", uname: "u1", searchParamStr: "sp", sid: "s1" };
    const now = 1_800_000_000_500;
    assert.equal(buildUrl("profile", ids, p, now), `${base}?resId=r1&uname=u1&searchParamStr=sp&sid=s1`);
    assert.equal(buildUrl("htmlcv", ids, p, now), `${base}/htmlcv?resId=r1&uname=u1&searchParamStr=sp&sid=s1`);
    assert.equal(buildUrl("resume", ids, p, now), `${base}/download/resume?AT=1800000000&resId=r1&uname=u1&searchParamStr=sp&sid=s1`);
    assert.match(buildUrl("simcv", ids, p, now), /simCvs\/results\?resId=r1&searchParamStr=sp&sid=s1$/);
    const a = attemptsFor("profile", ids, p, now);
    assert.deepEqual(a.map((x) => x.method), ["GET", "POST"]);
    assert.deepEqual(a[1]!.body, p);
    assert.ok(!a[1]!.url.includes("?"));
  });
  it("replays only safe headers and recognises session / rate problems", () => {
    assert.deepEqual(sanitizeHeaders({ Cookie: "a=b", Host: "x", AppId: "1", "Content-Type": "application/json", "Sec-Fetch-Mode": "cors", Authorization: "Bearer t" }), { appid: "1", "content-type": "application/json", authorization: "Bearer t" });
    assert.equal(problemOf(429), "rate");
    assert.equal(problemOf(403), "session");
    assert.equal(problemOf(200, "<html><title>Naukri Log in</title>"), "session");
    assert.equal(problemOf(200, '{"ok":true}'), null);
    assert.equal(problemOf(500), null);
  });
  it("turns profile JSON and an HTML CV into plain text", () => {
    const t = flattenToText({ name: "A B", skills: ["Go", "AWS"], experience: [{ companyName: "Acme", designation: "SRE" }], resId: "x".repeat(60), uid: 5 });
    assert.match(t, /name: A B/);
    assert.match(t, /skills: Go, AWS/);
    assert.match(t, /company Name: Acme/);
    assert.ok(!t.includes("xxxxxxxx"), "opaque tokens are left out");
    assert.equal(htmlToText("<html><head><title>x</title></head><body><h1>Asha</h1><p>SRE &amp; DevOps</p><script>bad()</script></body></html>"), "Asha\nSRE & DevOps");
  });
  it("reads candidates out of a listing reply whatever the field names are", () => {
    const json = { data: { resdexResults: [
      { name: "Asha Rao", totalExperience: "7 Yrs", currentCompany: "Acme", designation: "Senior SRE", currentLocation: "Pune", keySkills: ["Kubernetes", "Go"], ctc: "18 Lacs", noticePeriod: "30 days" },
      { name: "Asha Rao", totalExperience: "7 Yrs", currentCompany: "Acme" },
      { fullName: "Ravi K", experience: "5", organisation: "Zoho", skills: "Java" },
      { unrelated: true },
    ] } };
    const cards = listingToCards(json);
    assert.equal(cards.length, 2, "de-duplicated, unrelated rows skipped");
    assert.match(cards[0]!.rawText, /^Asha Rao\n7 Yrs {2}₹ 18 Lacs {2}Pune\nCurrent Senior SRE at Acme/);
    assert.match(cards[0]!.rawText, /Key skills: Kubernetes, Go/);
    assert.deepEqual(listingToCards({ nothing: [] }), []);
  });
  it("paces openings like a person: 4 to 9 seconds", () => {
    assert.equal(humanDelay(() => 0), 4000);
    assert.equal(humanDelay(() => 1), 9000);
  });
});
