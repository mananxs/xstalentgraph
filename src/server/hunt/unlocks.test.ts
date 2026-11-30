import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { alreadyScoredEnough, richerText } from "./tasks";
import { istDayStart } from "./unlocks";

describe("India-time day for the unlock cap", () => {
  it("the day starts at 00:00 IST (18:30 UTC the evening before)", () => {
    assert.equal(istDayStart(new Date("2026-12-01T03:00:00Z")).toISOString(), "2026-11-30T18:30:00.000Z"); // 08:30 IST on 1 Dec
    assert.equal(istDayStart(new Date("2026-12-01T18:29:59Z")).toISOString(), "2026-11-30T18:30:00.000Z"); // 23:59:59 IST still 1 Dec
    assert.equal(istDayStart(new Date("2026-12-01T18:30:00Z")).toISOString(), "2026-12-01T18:30:00.000Z"); // midnight IST: 2 Dec begins
  });
});

describe("score stability across searches", () => {
  it("richerText: only clearly more information counts", () => {
    assert.equal(richerText("a".repeat(500), "a".repeat(450)), false);
    assert.equal(richerText("a".repeat(900), "a".repeat(500)), true);
    assert.equal(richerText("a".repeat(150), "a".repeat(20)), true);
    assert.equal(richerText("a".repeat(60), "a".repeat(20)), false, "too small a difference");
  });
  const prev = { status: "completed", model: "ai:gpt", rubricVersion: 3, scoredTextLen: 600 };
  it("a person already scored by the AI under this rubric keeps the score unless the text is clearly richer", () => {
    assert.equal(alreadyScoredEnough(prev, 3, 620), true);
    assert.equal(alreadyScoredEnough(prev, 3, 300), true, "a thinner card from another search changes nothing");
    assert.equal(alreadyScoredEnough(prev, 3, 1500), false, "a much fuller profile is judged again");
  });
  it("is judged again when the rubric changed, when the first score was only rules, or when it never completed", () => {
    assert.equal(alreadyScoredEnough(prev, 4, 600), false);
    assert.equal(alreadyScoredEnough({ ...prev, model: "xs-hunt-standard" }, 3, 600), false);
    assert.equal(alreadyScoredEnough({ ...prev, status: "pending" }, 3, 600), false);
    assert.equal(alreadyScoredEnough(null, 3, 600), false);
  });
});
