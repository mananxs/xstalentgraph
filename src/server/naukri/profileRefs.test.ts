import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FRESH_MS, isErrorPageUrl, isTemporaryLink, linkState, refsFromUrl, sameReferences } from "./profileRefs";

const sessionLink = "https://resdex.naukri.com/v3/profile?resId=R1&uname=U1&searchParamStr=SP&sid=77&AT=1700000000";
const now = Date.parse("2026-12-06T10:00:00Z");

describe("profile references", () => {
  it("keeps the identity of the person, not the session", () => {
    assert.deepEqual(refsFromUrl(sessionLink), { resId: "R1", uname: "U1" });
    assert.deepEqual(refsFromUrl("https://resdex.naukri.com/x?RESID=abc&candidateId=9"), { resId: "abc", candidateId: "9" });
    assert.deepEqual(refsFromUrl("not a url"), {});
    assert.deepEqual(refsFromUrl(null), {});
  });
  it("knows which links are temporary", () => {
    assert.equal(isTemporaryLink(sessionLink), true);
    assert.equal(isTemporaryLink("https://resdex.naukri.com/v3/profile?resId=R1"), false);
    assert.equal(isErrorPageUrl("https://resdex.naukri.com/v3/error?errcode=linkUnavailable"), true);
  });
  it("a session link is opened directly only while it is fresh", () => {
    const fresh = new Date(now - 10 * 60_000);
    const old = new Date(now - FRESH_MS - 60_000);
    assert.equal(linkState({ url: sessionLink, urlCheckedAt: fresh }, now), "ok");
    assert.equal(linkState({ url: sessionLink, urlCheckedAt: old }, now), "stale");
    assert.equal(linkState({ url: sessionLink, urlCheckedAt: null }, now), "stale");
    assert.equal(linkState({ url: sessionLink, urlStatus: "expired", urlCheckedAt: fresh }, now), "expired");
    assert.equal(linkState({ url: "https://resdex.naukri.com/v3/error?errcode=linkUnavailable" }, now), "expired");
    assert.equal(linkState({ url: null }, now), "expired");
  });
  it("other platforms and link without session parameters are always fine", () => {
    assert.equal(linkState({ url: "https://www.linkedin.com/in/someone", urlCheckedAt: null }, now), "ok");
    assert.equal(linkState({ url: "https://resdex.naukri.com/v3/profile?resId=R1", urlCheckedAt: null }, now), "ok");
  });
  it("a replacement link must be the same person: different ids are refused, no ids = cannot tell", () => {
    assert.equal(sameReferences({ resId: "R1" }, { resId: "R1", uname: "x" }), true);
    assert.equal(sameReferences({ resId: "R1" }, { resId: "R2" }), false, "never redirect to a different candidate");
    assert.equal(sameReferences({ uname: "U1" }, { uname: "U1" }), true);
    assert.equal(sameReferences({}, { resId: "R1" }), null);
  });
  it("Shine links: the candidate id is kept as a reference and a session link goes stale like a Resdex one", () => {
    const url = "https://recruiter.shine.com/recruiter/search/profile/TOKEN/?pg=1&pos=2&suid=a&search_id=a&candidate_id=687b90d3418542effba680ed";
    assert.deepEqual(refsFromUrl(url), { candidateId: "687b90d3418542effba680ed" });
    assert.equal(linkState({ url, urlCheckedAt: new Date(now - 10 * 3600_000) }, now), "stale");
    assert.equal(linkState({ url, urlCheckedAt: new Date(now - 600_000) }, now), "ok");
    assert.equal(linkState({ url, urlStatus: "expired", urlCheckedAt: new Date(now) }, now), "expired");
    assert.equal(sameReferences({ candidateId: "a1" }, { candidateId: "b2" }), false, "never another Shine candidate");
  });
});
