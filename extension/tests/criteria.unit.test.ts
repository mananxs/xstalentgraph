import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compareCriteria, parseSearchCriteria } from "../src/shared/criteria";
import { placeNames } from "../src/shared/locations";

// Lines copied from Naukri's real results pages (saved by the recruiter).
const WITH_PLACE = '"Google Cloud Platform" AND Terraform AND Python AND (Docker OR Kubernetes OR CI/CD OR "Cloud Migration" OR "GCP Professional Cloud Architect certification" OR Azure), Anywhere in India, <=24 Lacs, 12-16 yrs';
const NO_PLACE = '"Google Cloud Platform" AND Terraform AND Python AND (Docker OR Kubernetes OR CI/CD OR "Cloud Migration" OR "GCP Professional Cloud Architect certification" OR Azure), <=24 Lacs, 12-16 yrs';
const matches = (p: string, shown: string[]) => shown.some((s) => placeNames(p).includes(s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim()));

describe("what Naukri says it searched", () => {
  it("reads keywords, place, salary and experience from the real header", () => {
    const c = parseSearchCriteria(WITH_PLACE);
    assert.deepEqual([c.locations, c.maxSalary, c.minSalary, c.minExp, c.maxExp], [["Anywhere in India"], 24, null, 12, 16]);
    assert.match(c.keywords, /^"Google Cloud Platform" AND Terraform/);
  });
  it("reads a region option together with cities (a real line)", () => {
    const c = parseSearchCriteria('"Google Cloud Platform" AND Terraform AND Python AND (Docker OR Kubernetes OR CI/CD OR "Cloud Migration" OR "GCP Professional Cloud Architect certification" OR Azure), Anywhere in India, Hyderabad, Bengaluru, <=24 Lacs, 12-16 yrs');
    assert.deepEqual([c.locations, c.maxSalary, c.minExp, c.maxExp], [["Anywhere in India", "Hyderabad", "Bengaluru"], 24, 12, 16]);
    assert.deepEqual(compareCriteria({ locations: ["Bangalore", "Hyderabad"], maxSalary: 24 }, c, matches), { hard: [], soft: [] });
  });
  it("a search without a place has no places", () => assert.deepEqual(parseSearchCriteria(NO_PLACE).locations, []));
  it("reads several places and a salary range", () => {
    const c = parseSearchCriteria("Java, Noida, Ghaziabad, Loni, 10-15 Lacs, 2-6 yrs");
    assert.deepEqual([c.locations, c.minSalary, c.maxSalary, c.minExp, c.maxExp], [["Noida", "Ghaziabad", "Loni"], 10, 15, 2, 6]);
  });
  it("a missing salary limit or place is a HARD problem; the wrong limit too", () => {
    assert.deepEqual(compareCriteria({ maxSalary: 15, locations: ["Noida"] }, parseSearchCriteria(WITH_PLACE), matches).hard.length, 2, "limit 24 not 15, and the place is Anywhere in India");
    assert.ok(compareCriteria({ maxSalary: 24, locations: ["Noida"] }, parseSearchCriteria(NO_PLACE), matches).hard.some((h) => /no location/.test(h)));
    assert.deepEqual(compareCriteria({ maxSalary: 24, minExp: 12, maxExp: 16 }, parseSearchCriteria(NO_PLACE), matches), { hard: [], soft: [] }, "exactly what was asked");
  });
  it("some places missing is only a warning; Bangalore = Bengaluru", () => {
    const r = compareCriteria({ locations: ["Bangalore", "Noida"] }, parseSearchCriteria("Java, Bengaluru"), matches);
    assert.deepEqual([r.hard, r.soft.length], [[], 1]);
  });
});
