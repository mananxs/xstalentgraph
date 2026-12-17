import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isGenericTerm, readBoolean, relaxLadder, writeBoolean } from "./relax";

const QUERY = 'communication AND interpersonal AND persuasion AND (negotiation OR "B2B sales" OR "lead generation" OR "business development" OR research OR "cold calling")';
const base = { booleanQuery: QUERY, allKeywords: ["communication", "interpersonal", "persuasion"], anyKeywords: ["negotiation", "B2B sales", "lead generation", "business development", "research", "cold calling"], excludeKeywords: [] as string[], designations: ["Marketing & Business Development Intern"], education: "", maxNoticeDays: null, minExp: 0, maxExp: 1, locations: ["Jaipur"], maxSalary: 15 };
const priority = ["lead generation", "business development", "B2B sales", "cold calling", "negotiation", "research"];

describe("zero-result relaxation", () => {
  it("reads and writes a Naukri Boolean query without changing its meaning", () => {
    const c = readBoolean(QUERY)!;
    assert.deepEqual(c.all, ["communication", "interpersonal", "persuasion"]);
    assert.equal(c.any[0]!.length, 6);
    assert.equal(writeBoolean(c), QUERY.replace('research OR', "research OR"));
    assert.equal(readBoolean('java AND (spring OR "spring boot") NOT php')!.not[0], "php");
    assert.equal(readBoolean("(a AND b) OR (c AND d)"), null, "a shape it does not understand is left alone");
  });
  it("drops the generic words first: the soft skills that emptied the search", () => {
    assert.ok(isGenericTerm("Communication") && isGenericTerm("interpersonal skills") && !isGenericTerm("lead generation"));
    const steps = relaxLadder(base, { site: "naukri", priority, title: "Marketing & Business Development Intern" });
    assert.equal(steps[0]!.label, "dropped generic words");
    assert.deepEqual(steps[0]!.dropped.sort(), ["communication", "interpersonal", "persuasion"]);
    assert.equal(steps[0]!.filters.booleanQuery, '(negotiation OR "B2B sales" OR "lead generation" OR "business development" OR research OR "cold calling")');
    assert.deepEqual(steps[0]!.filters.designations, base.designations, "the soft filters go in their own, later step");
  });
  it("then the soft filters, then the weakest keywords, then the title alone; never location, experience or budget", () => {
    const steps = relaxLadder(base, { site: "naukri", priority, title: "Business Development Intern" });
    assert.ok(steps.length >= 3 && steps.length <= 6);
    assert.deepEqual(steps[1]!.filters.designations, []);
    assert.match(steps[1]!.label, /soft filters/);
    for (const s of steps) {
      assert.deepEqual([s.filters.locations, s.filters.minExp, s.filters.maxExp, s.filters.maxSalary], [["Jaipur"], 0, 1, 15], "hard conditions are never relaxed");
    }
    const last = steps[steps.length - 1]!;
    assert.equal(last.label, "searched the job title alone");
    assert.equal(last.filters.booleanQuery, '"Business Development Intern"');
    // trimmed steps keep the JOB's strongest terms, not the first ones
    const trimmed = steps.find((s) => /strongest/.test(s.label))!;
    assert.match(trimmed.filters.booleanQuery!, /lead generation/);
  });
  it("Shine: the all / any / exclude boxes are relaxed the same way", () => {
    const steps = relaxLadder({ ...base, excludeKeywords: ["fresher"] }, { site: "shine", priority, title: "BD Intern" });
    assert.deepEqual(steps[0]!.filters.allKeywords, []);
    assert.equal(steps[0]!.filters.anyKeywords!.length, 6);
    assert.deepEqual(steps[0]!.filters.excludeKeywords, ["fresher"]);
    assert.deepEqual(steps[1]!.filters.excludeKeywords, []);
  });
  it("a search with nothing to relax gives no steps, and an unreadable query only relaxes the soft filters", () => {
    assert.deepEqual(relaxLadder({ booleanQuery: "java", allKeywords: ["java"], anyKeywords: [], excludeKeywords: [], designations: [], education: "", maxNoticeDays: null }, { site: "naukri", priority: ["java"], title: "" }), []);
    const odd = relaxLadder({ ...base, booleanQuery: "(a AND b) OR (c AND d)" }, { site: "naukri", priority: [], title: "Dev" });
    assert.match(odd[0]!.label, /soft filters/);
    assert.equal(odd[0]!.filters.booleanQuery, "(a AND b) OR (c AND d)");
  });
});
