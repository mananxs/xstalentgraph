// Session detection and Naukri link helpers (pure functions, no browser). CAPTCHA handling is detect-only: these tests prove the
// recruiter is told to solve it, and that a working page is not mistaken for one.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decideSession, isChallengeVisible, type WidgetFacts } from "../src/shared/session";
import { freshLinkFor, isCvButtonLabel, isProfilePagePath, linkProblem, looksLikeNaukriError, safeReturnUrl } from "../src/shared/naukriPage";

const base = { url: "https://resdex.naukri.com/v3/search", text: "", hasPassword: false, hasCaptchaFrame: false, hasSearchUi: false, cardCount: 0 };

describe("decideSession", () => {
  it("a working search page is signed in even if its text mentions captcha / sessions", () => {
    assert.equal(decideSession({ ...base, hasSearchUi: true, cardCount: 12, text: "Protected by reCAPTCHA. Candidate says: solved captcha systems. Your session notes" }), "signed_in");
  });
  it("a visible challenge widget is a captcha, even on a page that still has the search form", () => {
    assert.equal(decideSession({ ...base, hasSearchUi: true, hasCaptchaFrame: true }), "captcha");
  });
  it("a dialog that asks for the check is a captcha; a bare captcha page too", () => {
    assert.equal(decideSession({ ...base, hasSearchUi: true, cardCount: 5, dialogText: "Please verify you are a human to continue" }), "captcha");
    assert.equal(decideSession({ ...base, text: "Unusual traffic detected. Complete the CAPTCHA" }), "captcha");
  });
  it("expired / signed out / unknown", () => {
    assert.equal(decideSession({ ...base, text: "Your session has expired" }), "expired");
    assert.equal(decideSession({ ...base, url: "https://resdex.naukri.com/login" }), "signed_out");
    assert.equal(decideSession({ ...base, hasPassword: true }), "signed_out");
    assert.equal(decideSession({ ...base, url: "https://resdex.naukri.com/v3/error?errcode=linkUnavailable", text: "Uh-oh! This link is no longer valid" }), "unknown");
  });
});

describe("isChallengeVisible", () => {
  const shown: WidgetFacts = { src: "https://www.google.com/recaptcha/api2/bframe", label: "", insideBadge: false, display: "block", visibility: "visible", opacity: 1, rect: { top: 100, left: 100, bottom: 600, right: 500, width: 400, height: 500 }, viewport: { width: 1280, height: 800 } };
  it("a real, visible challenge counts", () => assert.ok(isChallengeVisible(shown)));
  it("the invisible reCAPTCHA badge / size=invisible frame does not", () => {
    assert.equal(isChallengeVisible({ ...shown, insideBadge: true }), false);
    assert.equal(isChallengeVisible({ ...shown, src: "https://www.google.com/recaptcha/api2/anchor?size=invisible&k=1" }), false);
    assert.equal(isChallengeVisible({ ...shown, src: "", label: "grecaptcha-badge" }), false);
  });
  it("hidden, transparent, tiny or off-screen widgets do not", () => {
    assert.equal(isChallengeVisible({ ...shown, visibility: "hidden" }), false);
    assert.equal(isChallengeVisible({ ...shown, display: "none" }), false);
    assert.equal(isChallengeVisible({ ...shown, opacity: 0 }), false);
    assert.equal(isChallengeVisible({ ...shown, rect: { ...shown.rect, width: 1, height: 1 } }), false);
    assert.equal(isChallengeVisible({ ...shown, rect: { top: -9999, left: -9999, bottom: -9400, right: -9500, width: 400, height: 500 } }), false);
  });
});

describe("Naukri link helpers", () => {
  it("recognises Naukri's expired-link page, and only that", () => {
    assert.equal(linkProblem("https://resdex.naukri.com/v3/error?errcode=linkUnavailable"), "linkUnavailable");
    assert.equal(linkProblem("https://resdex.naukri.com/v3/search?x=1"), null);
    assert.equal(linkProblem("https://example.com/error?errcode=x"), null);
    assert.equal(linkProblem(null), null);
  });
  it("detects an error / login page that came back where a profile was expected", () => {
    assert.ok(looksLikeNaukriError("<html>Uh-oh! This link is no longer valid. We are sorry, this link has expired."));
    assert.ok(looksLikeNaukriError("<html><title>Naukri Login</title>"));
    assert.equal(looksLikeNaukriError(JSON.stringify({ name: "A", skills: ["Go"], summary: "Led platform work." })), false);
  });
  it("never returns the tab to an error page", () => {
    assert.equal(safeReturnUrl("https://resdex.naukri.com/v3/error?errcode=linkUnavailable", "https://resdex.naukri.com/"), "https://resdex.naukri.com/");
    assert.equal(safeReturnUrl(null, "https://resdex.naukri.com/"), "https://resdex.naukri.com/");
    assert.equal(safeReturnUrl("https://resdex.naukri.com/v3/search", "h"), "https://resdex.naukri.com/v3/search");
  });
  it("takes a fresh link from the page only for one unambiguous card", () => {
    const cards = [{ rawText: "Asha Rao\n7y", profileUrl: "https://resdex.naukri.com/p?resId=1" }, { rawText: "Ravi K\n5y", profileUrl: "https://resdex.naukri.com/p?resId=2" }, { rawText: "Ravi K\n9y", profileUrl: "https://resdex.naukri.com/p?resId=3" }];
    assert.equal(freshLinkFor("asha  rao", cards), "https://resdex.naukri.com/p?resId=1");
    assert.equal(freshLinkFor("Ravi K", cards), null, "two cards with that name: ambiguous");
    assert.equal(freshLinkFor("Nobody", cards), null);
    assert.equal(freshLinkFor(null, cards), null);
  });
});

describe("isProfilePagePath", () => {
  it("Resdex's /v3/preview page is a candidate profile page; a search page is not", () => {
    assert.ok(isProfilePagePath("/v3/preview"));
    assert.ok(isProfilePagePath("/profile/abc"));
    assert.ok(isProfilePagePath("/v3/candidate-detail"));
    assert.equal(isProfilePagePath("/v3/search"), false);
    assert.equal(isProfilePagePath("/v3/previews-list"), false);
  });
});

describe("isCvButtonLabel", () => {
  it("matches Resdex's CV buttons and nothing else", () => {
    for (const l of ["Download Resume", "Attached CV", "View CV", "Download CV"]) assert.ok(isCvButtonLabel(l), l);
    for (const l of ["View phone number", "Search Resumes", "View IT skills", "Recruiters also viewed (200)"]) assert.equal(isCvButtonLabel(l), false, l);
  });
});


import { candidateFromUrls } from "../src/shared/gateway";
describe("candidateFromUrls", () => {
  const P = "https://resdex.naukri.com/cloudgateway-resdex/recruiter-js-profile-services/v0/companies/1/recruiters/2/jsprofile";
  it("takes the newest profile / CV call of the page and ignores other calls", () => {
    const urls = [`${P}?resId=A&uname=a&searchParamStr=s&sid=1`, `${P}/download/resume?AT=5&resId=B&uname=b&searchParamStr=s&sid=2`, "https://resdex.naukri.com/cloudgateway-resdex/recruiter-js-profile-listing-services/v0/simCvs/results?resId=Z&searchParamStr=s&sid=3", "https://resdex.naukri.com/v3/preview?uresid=1"];
    assert.deepEqual(candidateFromUrls(urls), { resId: "B", uname: "b", searchParamStr: "s", sid: "2" });
  });
  it("is null when the page made no candidate call", () => assert.equal(candidateFromUrls(["https://resdex.naukri.com/v3/preview?uresid=1"]), null));
});
