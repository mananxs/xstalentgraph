import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cleanShineLink, decideShineSession, readShineContext, shineExperience, shineNextPageUrl, shineSalaryLpa } from "../src/shared/shine";

// Invented people and numbers, shaped like the real Shine page data.
const ctx = JSON.stringify({
  candidateCount: 246, currentPage: 3, totalPages: 7, resultsPerPage: 40, csrfToken: "SECRET-TOKEN",
  candidates: [
    { id: "687b90d3418542effba680ed", name: "Asha Verma ", designation: JSON.stringify([{ jt: "Senior Data Lead", c: "Acme Corp" }, { jt: "Data Architect", c: "Globex" }]), experience: "15 Yrs 6 Month", location: "Hyderabad", salary: "Rs. 56-60 Lacs", masked_mobile: "+91 99xxxxx435", full_mobile: "+91-9999900000", immediate_joiner: true, preferred_location: "Bangalore, Hyderabad", skills: [{ name: "snowflake", exp: "2.3" }, { name: "python", exp: "0" }], education: [{ degree: "MS/M.Sc (Science)", specialization: "Computers", institute: "•\tSome University", yop: "2015" }], open_to_contractual: false },
    { id: "52e8fcb353941a5fd4a403b3", name: "Ravi K", designation: "[]", experience: "7 Yrs 8 Month", location: "Bangalore", salary: "Rs. 0", skills: [], education: [] },
    { id: "4974090", name: "Old Profile", designation: "[]", experience: "11 Yrs 9 Month", location: "Pune", salary: "Rs. 24 Lacs", skills: [], education: [] },
    { id: "bad id", name: "Nope" },
  ],
});

describe("Shine page data", () => {
  const d = readShineContext(ctx, { "687b90d3418542effba680ed": "https://recruiter.shine.com/recruiter/search/profile/TOKEN/?candidate_id=687b90d3418542effba680ed" })!;
  it("reads valid candidates and paging, skips malformed ones", () => {
    assert.equal(d.cards.length, 3); // older profiles have short numeric ids; only a malformed id is skipped
    assert.deepEqual([d.candidateCount, d.currentPage, d.totalPages, d.resultsPerPage], [246, 3, 7, 40]);
  });
  it("maps career facts and keeps Shine's own id", () => {
    const c = d.cards[0]!;
    assert.equal(c.externalId, "687b90d3418542effba680ed");
    assert.equal(c.cardKey, "shine_687b90d3418542effba680ed");
    assert.equal(c.parsed.fullName, "Asha Verma");
    assert.equal(c.parsed.headline, "Senior Data Lead at Acme Corp");
    assert.equal(c.parsed.previous, "Data Architect at Globex");
    assert.equal(c.parsed.expYears, 15.5);
    assert.equal(c.parsed.currentCtcLpa, 58);
    assert.equal(c.parsed.noticeDays, 0);
    assert.match(c.rawText, /snowflake \(2\.3Y\)/);
    assert.match(c.rawText, /Education: MS\/M\.Sc/);
    assert.ok(!c.rawText.includes("•"));
    assert.ok(c.profileUrl?.includes("candidate_id=687b90d3418542effba680ed"));
  });
  it("never carries a phone number or the page token", () => {
    const all = JSON.stringify(d);
    assert.ok(!/99999|9999900000|99xxxxx|SECRET-TOKEN|csrf/i.test(all));
  });
  it("undisclosed salary is unknown, not zero", () => {
    assert.equal(d.cards[1]!.parsed.currentCtcLpa, -1);
    assert.equal(d.cards[1]!.profileUrl, null);
  });
  it("garbage input is null", () => assert.equal(readShineContext("not json"), null));
});

describe("Shine links", () => {
  it("drops the highlight list, keeps the token and ids", () => {
    const u = cleanShineLink("https://recruiter.shine.com/recruiter/search/profile/TOK/?hiq=a%2Cb%2Cc&pg=1&candidate_id=abc123");
    assert.ok(!u.includes("hiq"));
    assert.ok(u.includes("TOK") && u.includes("candidate_id=abc123"));
  });
});

describe("Shine numbers", () => {
  it("experience", () => {
    assert.equal(shineExperience("15 Yrs 0 Month"), 15);
    assert.equal(shineExperience("7 Yrs 8 Month"), 7.7);
    assert.equal(shineExperience("nothing"), -1);
  });
  it("salary", () => {
    assert.equal(shineSalaryLpa("Rs. 4.5 Lacs"), 4.5);
    assert.equal(shineSalaryLpa("Rs. 91-95 Lacs"), 93);
    assert.equal(shineSalaryLpa("Rs. 0"), -1);
  });
});

describe("Shine paging", () => {
  const url = "https://recruiter.shine.com/recruiter/search/advanced/?suid=abc&page=2#";
  it("builds the next page of the same search", () => {
    const n = new URL(shineNextPageUrl(url, 2, 7)!);
    assert.equal(n.searchParams.get("page"), "3");
    assert.equal(n.searchParams.get("suid"), "abc");
    assert.equal(n.hash, "");
  });
  it("stops on the last page and on foreign URLs", () => {
    assert.equal(shineNextPageUrl(url, 7, 7), null);
    assert.equal(shineNextPageUrl("https://example.com/recruiter/search/advanced/?page=1", 1, 3), null);
  });
});

describe("Shine session", () => {
  const base = { url: "https://recruiter.shine.com/recruiter/search/advanced/", text: "", hasPassword: false, hasRecruiterUi: false, cardCount: 0 };
  it("signed in on the search page or with cards", () => {
    assert.equal(decideShineSession({ ...base, hasRecruiterUi: true }), "signed_in");
    assert.equal(decideShineSession({ ...base, cardCount: 5 }), "signed_in");
  });
  it("signed out on a login page", () => {
    assert.equal(decideShineSession({ ...base, url: "https://recruiter.shine.com/recruiter/login/", hasPassword: true }), "signed_out");
  });
  it("unknown while loading", () => assert.equal(decideShineSession(base), "unknown"));
  it("expiry wording counts", () => assert.equal(decideShineSession({ ...base, hasRecruiterUi: true, text: "Your session has expired" }), "expired"));
});
