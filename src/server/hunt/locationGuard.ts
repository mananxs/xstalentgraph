/**
 * Location is the main parameter of a search: a candidate is kept only when their CURRENT location or one of their PREFERRED locations is one of the
 * places the search asked for. This runs on the platform, whatever the job site did with its own location filter.
 * Unknown is not a mismatch: a card that states no location at all is kept (it is counted as unknown by the caller, never silently dropped).
 */
import { placeNames } from "@/shared/locations";

const fold = (t: string) => t.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
/** "Anywhere in India", "Any International Location", "Pan India": a region, not a place, so nothing can be checked against it. */
const REGION = /^(anywhere|any international|pan india|all india|india$|remote)/;
/** The Delhi region: Naukri lists people as "Delhi / NCR" and the search may ask for any city in it. */
const NCR = new Set(["delhi", "new delhi", "noida", "greater noida", "gurugram", "gurgaon", "ghaziabad", "faridabad", "ncr", "delhi ncr", "manesar", "sonipat", "bahadurgarh", "loni"]);

export function wantedPlaces(locations: readonly string[]): string[] | null {
  const own = locations.map(fold).filter(Boolean);
  if (!own.length || own.some((p) => REGION.test(p))) return null; // nothing to enforce
  const names = new Set<string>();
  for (const raw of locations) for (const n of placeNames(raw)) names.add(fold(n));
  for (const p of own) names.add(p);
  if ([...names].some((n) => NCR.has(n))) for (const n of NCR) if (n === "ncr" || n === "delhi ncr") names.add(n);
  return [...names].filter(Boolean);
}

function segments(text: string): string[] {
  return text.split(/[,;/|]|\band\b/i).map(fold).filter(Boolean);
}

function matches(segment: string, wanted: readonly string[]): boolean {
  return wanted.some((w) => segment === w || ` ${segment} `.includes(` ${w} `));
}

export interface PlaceVerdict {
  /** keep the card? */
  keep: boolean;
  /** why: "current" and "preferred" are matches, "unknown" is a card with no location, "other" is a mismatch. */
  reason: "no-rule" | "current" | "preferred" | "unknown" | "other";
}

export function locationVerdict(card: { location?: string | null; prefLocations?: string | null }, locations: readonly string[]): PlaceVerdict {
  const wanted = wantedPlaces(locations);
  if (!wanted) return { keep: true, reason: "no-rule" };
  const current = segments(card.location ?? "");
  const preferred = segments(card.prefLocations ?? "");
  if (!current.length && !preferred.length) return { keep: true, reason: "unknown" };
  if (current.some((s) => matches(s, wanted))) return { keep: true, reason: "current" };
  if (preferred.some((s) => matches(s, wanted))) return { keep: true, reason: "preferred" };
  return { keep: false, reason: "other" };
}
