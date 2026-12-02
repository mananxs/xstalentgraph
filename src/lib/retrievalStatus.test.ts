import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { describeRetrieval, latestByCandidate, STUCK_AFTER_MS, type RetrievalReq } from "./retrievalStatus";

const now = Date.parse("2026-12-02T10:00:00Z");
const req = (status: string, over: Partial<RetrievalReq> = {}): RetrievalReq => ({ id: "r", candidateId: "c", status, reason: null, updatedAt: new Date(now - 5_000).toISOString(), ...over });

describe("describeRetrieval", () => {
  it("a fresh pending request is in progress", () => assert.deepEqual([describeRetrieval(req("pending"), now).inProgress, describeRetrieval(req("pending"), now).tone], [true, "indigo"]));
  it("a pending request the extension never answered says so instead of spinning forever", () => {
    const v = describeRetrieval(req("pending", { updatedAt: new Date(now - STUCK_AFTER_MS - 1000).toISOString() }), now);
    assert.equal(v.inProgress, false);
    assert.equal(v.tone, "amber");
    assert.match(v.label, /No answer/);
  });
  it("done is green with no reason; partial / unavailable are amber and keep the reason; failed is red", () => {
    assert.equal(describeRetrieval(req("done"), now).tone, "green");
    assert.deepEqual([describeRetrieval(req("partial", { reason: "CV not retrieved: 403" }), now).tone, describeRetrieval(req("partial", { reason: "CV not retrieved: 403" }), now).detail], ["amber", "CV not retrieved: 403"]);
    assert.equal(describeRetrieval(req("unavailable", { reason: "link expired" }), now).detail, "link expired");
    assert.equal(describeRetrieval(req("failed", { reason: "x" }), now).tone, "red");
  });
});

describe("latestByCandidate", () => {
  it("keeps the newest request (first in the list) of each candidate", () => {
    const m = latestByCandidate([req("done", { id: "new" }), req("failed", { id: "old" }), req("pending", { id: "o", candidateId: "d" })]);
    assert.equal(m.c!.id, "new");
    assert.equal(m.d!.id, "o");
  });
});
