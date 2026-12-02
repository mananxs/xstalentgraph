import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeLocation, primaryLocation, searchLocations } from "./locations";

describe("normalizeLocation", () => {
  it("is case-insensitive and alias-aware", () => {
    for (const raw of ["bangalore", "BANGALORE", "Bengaluru", "  BeNgAlUrU ", "Bengaluru, India", "Bengaluru, Karnataka, India", "blr"]) {
      const n = normalizeLocation(raw);
      assert.equal(n.city, "Bengaluru", raw);
      assert.equal(n.countryCode, "IN", raw);
      assert.equal(n.label, "Bengaluru, India", raw);
    }
    assert.equal(normalizeLocation("nyc").label, "New York, United States");
    assert.equal(normalizeLocation("NEW YORK").countryCode, "US");
    assert.equal(normalizeLocation("SF").city, "San Francisco");
    assert.equal(normalizeLocation("Gurgaon").city, "Gurugram");
    assert.equal(normalizeLocation("RIYADH").countryCode, "SA");
    assert.equal(normalizeLocation("ksa").label, "Saudi Arabia");
    assert.deepEqual(normalizeLocation("saudi arabia").terms, ["Saudi Arabia", "Riyadh", "Jeddah", "Dammam", "Al Khobar"]);
    assert.equal(normalizeLocation("UAE").countryCode, "AE");
    assert.equal(normalizeLocation("Zürich").city, "Zurich");
  });
  it("treats Remote as no country, and unknown text as unknown", () => {
    const r = normalizeLocation("REMOTE");
    assert.deepEqual([r.kind, r.countryCode, r.label], ["remote", null, "Remote"]);
    const u = normalizeLocation("Kochchi Village");
    assert.deepEqual([u.known, u.countryCode, u.label], [false, null, "Kochchi Village"]);
    assert.equal(normalizeLocation("").label, "");
    assert.equal(normalizeLocation(null).known, false);
  });
  it("picks the city over the country in 'City, Country'", () => {
    assert.equal(normalizeLocation("Pune, India").kind, "city");
    assert.equal(normalizeLocation("India").kind, "country");
  });
});

describe("searchLocations", () => {
  it("answers from the first letter, in any case", () => {
    assert.ok(searchLocations("b").some((l) => l.city === "Bengaluru"));
    assert.deepEqual(searchLocations("BANG").map((l) => l.label)[0], "Bengaluru, India");
    assert.ok(searchLocations("ban").some((l) => l.label === "Bengaluru, India"), "alias 'bangalore' starts with 'ban'");
    assert.ok(searchLocations("sa").some((l) => l.label === "Saudi Arabia"));
    assert.ok(searchLocations("NEW").map((l) => l.label).includes("New York, United States"));
    assert.ok(searchLocations("york").some((l) => l.city === "New York"), "start of any word");
    assert.equal(searchLocations("r")[0] !== undefined, true);
    assert.ok(searchLocations("rem").some((l) => l.kind === "remote"));
  });
  it("is empty for nothing typed and for nonsense, and capped", () => {
    assert.deepEqual(searchLocations(""), []);
    assert.deepEqual(searchLocations("zzzzqq"), []);
    assert.ok(searchLocations("a", 5).length <= 5);
  });
  it("exact names rank first", () => {
    assert.equal(searchLocations("pune")[0]!.city, "Pune");
    assert.equal(searchLocations("india")[0]!.kind, "country");
  });
});

describe("primaryLocation", () => {
  it("prefers a known place", () => {
    assert.equal(primaryLocation(["Somewhere", "bangalore"]).city, "Bengaluru");
    assert.equal(primaryLocation([]).label, "");
  });
});
