// Server-side pure rules for the Naukri retrieval fixes. Run: npx tsx --test tests/hunt-retrieval.test.ts
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { naukriNotReadyMessage } from "./naukriReadiness";
import { resumeSource } from "./resumeSource";

describe("naukriNotReadyMessage", () => {
  it("signed in is ready", () => assert.equal(naukriNotReadyMessage("signed_in"), null));
  it("a captcha is never described as a sign-in problem, and is left to the recruiter", () => {
    const m = naukriNotReadyMessage("captcha")!;
    assert.match(m, /security check/);
    assert.match(m, /yourself/);
    assert.doesNotMatch(m, /Sign in/i);
  });
  it("each other state says what to do", () => {
    assert.match(naukriNotReadyMessage("signed_out")!, /signed out/i);
    assert.match(naukriNotReadyMessage("expired")!, /expired/i);
    assert.match(naukriNotReadyMessage("no_tab")!, /open resdex/i);
    assert.match(naukriNotReadyMessage("unknown")!, /cannot read your Resdex tab/);
    assert.match(naukriNotReadyMessage("anything-else")!, /cannot read/);
  });
});

describe("resumeSource", () => {
  const none = { hasFile: false, resumeText: null, profileText: null, fullProfile: false };
  it("file wins, then CV text, then the profile text of a retrieved full profile", () => {
    assert.equal(resumeSource({ ...none, hasFile: true, resumeText: "x" }), "file");
    assert.equal(resumeSource({ ...none, resumeText: "cv text", profileText: "p", fullProfile: true }), "resume-text");
    assert.equal(resumeSource({ ...none, profileText: "profile", fullProfile: true }), "profile-text");
  });
  it("list-card text is not a retrieved profile, and blank text is nothing", () => {
    assert.equal(resumeSource({ ...none, profileText: "card text", fullProfile: false }), "none");
    assert.equal(resumeSource({ ...none, resumeText: "   ", profileText: " ", fullProfile: true }), "none");
    assert.equal(resumeSource(none), "none");
  });
});
