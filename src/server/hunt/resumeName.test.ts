import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { guessNameFromResume } from "./resumeName";

describe("guessNameFromResume", () => {
  it("reads the name from the first lines of a CV", () => {
    assert.equal(guessNameFromResume("Manan Sharma\nB.Tech CSE | Jaipur\nmanan@example.com\n+91 98765 43210"), "Manan Sharma");
  });
  it("turns an upper-case name into a normal one and skips headings", () => {
    assert.equal(guessNameFromResume("RESUME\nCURRICULUM VITAE\nPRIYA NAIR\nSenior Engineer"), "Priya Nair");
  });
  it("returns null when no line looks like a name", () => {
    assert.equal(guessNameFromResume("Objective: build things\nEmail: a@b.com\n9876543210"), null);
  });
});
