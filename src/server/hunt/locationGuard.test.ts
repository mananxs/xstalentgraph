import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { locationVerdict } from "./locationGuard";

describe("location is the main rule", () => {
  const jaipur = ["Jaipur"];
  it("keeps people currently in the place or preferring it, drops everyone else", () => {
    assert.equal(locationVerdict({ location: "Jaipur", prefLocations: "" }, jaipur).reason, "current");
    assert.equal(locationVerdict({ location: "Jaipur, Rajasthan" }, jaipur).keep, true);
    assert.equal(locationVerdict({ location: "Noida", prefLocations: "Jaipur; Delhi / NCR" }, jaipur).reason, "preferred");
    // the two cards from the real results page: Noida + Noida/Delhi, New Delhi + Delhi NCR
    assert.equal(locationVerdict({ location: "Noida", prefLocations: "Noida, Delhi / NCR" }, jaipur).keep, false);
    assert.equal(locationVerdict({ location: "New Delhi", prefLocations: "Delhi / NCR" }, jaipur).keep, false);
    assert.equal(locationVerdict({ location: "Bengaluru", prefLocations: "" }, jaipur).keep, false);
  });
  it("is not fooled by a longer place name", () => {
    assert.equal(locationVerdict({ location: "Jaipur Rural" }, ["Jaipur"]).keep, true); // same word
    assert.equal(locationVerdict({ location: "Gurugram" }, ["Noida"]).keep, false);
  });
  it("treats Bangalore and Bengaluru as one place and Delhi / NCR as the Delhi region", () => {
    assert.equal(locationVerdict({ location: "Bengaluru" }, ["Bangalore"]).keep, true);
    assert.equal(locationVerdict({ location: "Pune", prefLocations: "Delhi / NCR" }, ["Gurugram"]).reason, "preferred");
    assert.equal(locationVerdict({ location: "Gurgaon" }, ["Gurugram"]).keep, true);
  });
  it("several wanted places: any one is enough", () => {
    assert.equal(locationVerdict({ location: "Sanganer" }, ["Jaipur", "Sanganer", "Amber"]).keep, true);
    assert.equal(locationVerdict({ location: "Pune" }, ["Jaipur", "Sanganer"]).keep, false);
  });
  it("enforces nothing without a place, for a region, or for a card with no location", () => {
    assert.equal(locationVerdict({ location: "Pune" }, []).reason, "no-rule");
    assert.equal(locationVerdict({ location: "Pune" }, ["Anywhere in India"]).reason, "no-rule");
    assert.equal(locationVerdict({ location: "", prefLocations: "" }, jaipur).reason, "unknown");
  });
});
