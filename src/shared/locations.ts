/**
 * Locations: one small, dependency-free dataset used by the job form (autocomplete), the X-ray query builder and the Apify country code.
 * Everything is case-insensitive: "bangalore", "BANGALORE" and "Bengaluru, India" all resolve to the same canonical place.
 * (The extension carries a copy of this file: extension/src/shared/locations.ts. Keep them identical: `npm run sync:locations`.)
 */
export interface LocationEntry {
  kind: "city" | "country" | "remote";
  /** Canonical city name (null for a country or Remote). */
  city: string | null;
  country: string | null;
  /** ISO 3166-1 alpha-2 (the code Apify / search engines take). null for Remote. */
  countryCode: string | null;
  /** Other spellings people type, any case. */
  aliases: string[];
  /** Words people write on a LinkedIn profile for this place (used in X-ray OR groups). Default: the city, or the country + its main cities. */
  terms?: string[];
}

const city = (c: string, country: string, countryCode: string, aliases: string[] = [], terms?: string[]): LocationEntry => ({ kind: "city", city: c, country, countryCode, aliases, terms });
const nation = (country: string, countryCode: string, aliases: string[] = [], terms?: string[]): LocationEntry => ({ kind: "country", city: null, country, countryCode, aliases, terms });

export const LOCATIONS: readonly LocationEntry[] = [
  // India
  city("Bengaluru", "India", "IN", ["bangalore", "bangaluru", "blr", "bengalooru"]),
  city("Mumbai", "India", "IN", ["bombay", "navi mumbai", "thane"]),
  city("Delhi NCR", "India", "IN", ["delhi", "new delhi", "ncr", "national capital region"], ["Delhi", "New Delhi", "Delhi NCR"]),
  city("Gurugram", "India", "IN", ["gurgaon"], ["Gurugram", "Gurgaon"]),
  city("Noida", "India", "IN", ["greater noida"]),
  city("Hyderabad", "India", "IN", ["hyd", "secunderabad"]),
  city("Pune", "India", "IN", ["poona"]),
  city("Chennai", "India", "IN", ["madras"]),
  city("Kolkata", "India", "IN", ["calcutta"]),
  city("Ahmedabad", "India", "IN", ["amdavad"]),
  city("Jaipur", "India", "IN"),
  city("Kochi", "India", "IN", ["cochin", "ernakulam"]),
  city("Chandigarh", "India", "IN", ["mohali", "panchkula"]),
  city("Indore", "India", "IN"),
  city("Coimbatore", "India", "IN"),
  city("Thiruvananthapuram", "India", "IN", ["trivandrum"]),
  nation("India", "IN", ["bharat", "ind"]),
  // United States
  city("San Francisco", "United States", "US", ["sf", "san fran", "bay area", "san francisco bay area", "silicon valley"], ["San Francisco", "San Francisco Bay Area"]),
  city("New York", "United States", "US", ["nyc", "new york city", "ny", "manhattan", "brooklyn"], ["New York", "New York City"]),
  city("Seattle", "United States", "US"),
  city("Austin", "United States", "US"),
  city("Boston", "United States", "US"),
  city("Chicago", "United States", "US"),
  city("Los Angeles", "United States", "US", ["la"]),
  city("Dallas", "United States", "US", ["dallas-fort worth", "dfw"]),
  city("Atlanta", "United States", "US"),
  city("Denver", "United States", "US"),
  nation("United States", "US", ["usa", "us", "u.s.", "u.s.a.", "america", "united states of america"]),
  // United Kingdom & Ireland
  city("London", "United Kingdom", "GB", ["greater london"]),
  city("Manchester", "United Kingdom", "GB"),
  city("Edinburgh", "United Kingdom", "GB"),
  nation("United Kingdom", "GB", ["uk", "u.k.", "great britain", "gb", "england", "britain"]),
  city("Dublin", "Ireland", "IE"),
  nation("Ireland", "IE"),
  // Canada
  city("Toronto", "Canada", "CA", ["gta", "greater toronto area"]),
  city("Vancouver", "Canada", "CA"),
  city("Montreal", "Canada", "CA", ["montréal"]),
  nation("Canada", "CA"),
  // Gulf
  city("Dubai", "United Arab Emirates", "AE"),
  city("Abu Dhabi", "United Arab Emirates", "AE", ["abudhabi"]),
  nation("United Arab Emirates", "AE", ["uae", "u.a.e.", "emirates"], ["United Arab Emirates", "Dubai", "Abu Dhabi", "Sharjah"]),
  city("Riyadh", "Saudi Arabia", "SA", ["ar riyadh"]),
  city("Jeddah", "Saudi Arabia", "SA", ["jiddah", "jedda"]),
  city("Dammam", "Saudi Arabia", "SA", ["al khobar", "khobar", "dhahran", "eastern province"], ["Dammam", "Al Khobar", "Dhahran"]),
  nation("Saudi Arabia", "SA", ["ksa", "saudi", "kingdom of saudi arabia"], ["Saudi Arabia", "Riyadh", "Jeddah", "Dammam", "Al Khobar"]),
  city("Doha", "Qatar", "QA"),
  nation("Qatar", "QA", [], ["Qatar", "Doha"]),
  nation("Kuwait", "KW", ["kuwait city"]),
  city("Manama", "Bahrain", "BH"),
  nation("Bahrain", "BH", [], ["Bahrain", "Manama"]),
  city("Muscat", "Oman", "OM"),
  nation("Oman", "OM", [], ["Oman", "Muscat"]),
  // Asia-Pacific
  nation("Singapore", "SG", ["sg", "sgp"]),
  city("Kuala Lumpur", "Malaysia", "MY", ["kl"]),
  nation("Malaysia", "MY"),
  city("Manila", "Philippines", "PH"),
  nation("Philippines", "PH"),
  city("Colombo", "Sri Lanka", "LK"),
  nation("Sri Lanka", "LK"),
  city("Dhaka", "Bangladesh", "BD"),
  nation("Bangladesh", "BD"),
  city("Karachi", "Pakistan", "PK"),
  city("Lahore", "Pakistan", "PK"),
  nation("Pakistan", "PK"),
  city("Tokyo", "Japan", "JP"),
  nation("Japan", "JP"),
  city("Sydney", "Australia", "AU"),
  city("Melbourne", "Australia", "AU"),
  nation("Australia", "AU", ["aus", "oz"]),
  city("Auckland", "New Zealand", "NZ"),
  nation("New Zealand", "NZ", ["nz"]),
  // Europe
  city("Berlin", "Germany", "DE"),
  city("Munich", "Germany", "DE", ["münchen", "muenchen"]),
  nation("Germany", "DE", ["deutschland"], ["Germany", "Berlin", "Munich"]),
  city("Paris", "France", "FR"),
  nation("France", "FR"),
  city("Amsterdam", "Netherlands", "NL"),
  nation("Netherlands", "NL", ["holland", "the netherlands"]),
  city("Zurich", "Switzerland", "CH", ["zürich"]),
  nation("Switzerland", "CH"),
  city("Madrid", "Spain", "ES"),
  nation("Spain", "ES"),
  city("Stockholm", "Sweden", "SE"),
  nation("Sweden", "SE"),
  // Africa & Americas
  city("Cairo", "Egypt", "EG"),
  nation("Egypt", "EG"),
  city("Johannesburg", "South Africa", "ZA"),
  city("Cape Town", "South Africa", "ZA"),
  nation("South Africa", "ZA", ["rsa"]),
  city("Lagos", "Nigeria", "NG"),
  nation("Nigeria", "NG"),
  city("Nairobi", "Kenya", "KE"),
  nation("Kenya", "KE"),
  city("São Paulo", "Brazil", "BR", ["sao paulo"]),
  nation("Brazil", "BR", ["brasil"]),
  city("Mexico City", "Mexico", "MX", ["cdmx"]),
  nation("Mexico", "MX"),
  // Remote
  { kind: "remote", city: null, country: null, countryCode: null, aliases: ["remote", "work from home", "wfh", "anywhere", "worldwide", "global", "fully remote", "remote-first"] },
];

export interface NormalizedLocation {
  /** What to show: "Bengaluru, India", "Saudi Arabia", "Remote", or the text as typed when it is not a known place. */
  label: string;
  city: string | null;
  country: string | null;
  /** null for Remote and for places outside the dataset. */
  countryCode: string | null;
  kind: "city" | "country" | "remote" | "unknown";
  /** True when the place is in the dataset. */
  known: boolean;
  /** Words for an X-ray OR group: ["Saudi Arabia", "Riyadh", ...]. */
  terms: string[];
}

const fold = (s: string): string =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9\s.-]/g, " ").replace(/\s+/g, " ").trim();

const labelOf = (e: LocationEntry): string => (e.kind === "remote" ? "Remote" : e.kind === "country" ? e.country! : `${e.city}, ${e.country}`);
const namesOf = (e: LocationEntry): string[] => [e.kind === "country" ? e.country! : e.city ?? "remote", ...e.aliases].map(fold);

const INDEX = new Map<string, LocationEntry>();
for (const entry of LOCATIONS) for (const name of namesOf(entry)) if (!INDEX.has(name)) INDEX.set(name, entry);

const termsOf = (e: LocationEntry): string[] => e.terms ?? (e.kind === "city" ? [e.city!] : e.kind === "country" ? [e.country!] : []);
const result = (e: LocationEntry): NormalizedLocation => ({ label: labelOf(e), city: e.city, country: e.country, countryCode: e.countryCode, kind: e.kind, known: true, terms: termsOf(e) });

/** Resolves any raw text ("bangalore", "BANGALORE", "Bengaluru, India", "nyc", "remote") to the canonical place. Unknown text is kept as typed. */
export function normalizeLocation(raw: string | null | undefined): NormalizedLocation {
  const text = (raw ?? "").trim();
  if (!text) return { label: "", city: null, country: null, countryCode: null, kind: "unknown", known: false, terms: [] };
  const whole = INDEX.get(fold(text));
  if (whole) return result(whole);
  // "Bengaluru, Karnataka, India": the first part that is a city wins, else any part that is a country, else any known place.
  const parts = text.split(/[,/|;]/).map(fold).filter(Boolean);
  const hits = parts.map((p) => INDEX.get(p)).filter((e): e is LocationEntry => Boolean(e));
  const best = hits.find((e) => e.kind === "city") ?? hits.find((e) => e.kind === "country") ?? hits[0];
  if (best) return result(best);
  return { label: text, city: null, country: null, countryCode: null, kind: "unknown", known: false, terms: [text] };
}

/** Suggestions for what has been typed so far, from the very first letter. Case-insensitive; matches the start of any word in a name or alias. */
export function searchLocations(prefix: string, limit = 8): NormalizedLocation[] {
  const q = fold(prefix);
  if (!q) return [];
  const scored: Array<{ e: LocationEntry; rank: number }> = [];
  LOCATIONS.forEach((e, index) => {
    let cls = Infinity;
    for (const name of namesOf(e)) {
      if (name === q) cls = Math.min(cls, 0);
      else if (name.startsWith(q)) cls = Math.min(cls, 1);
      else if (name.split(/[\s-]+/).some((w) => w.startsWith(q))) cls = Math.min(cls, 2);
    }
    // Same match quality: the order of the dataset decides (big hubs are listed first).
    if (cls < Infinity) scored.push({ e, rank: cls * 1000 + index });
  });
  return scored.sort((a, b) => a.rank - b.rank).slice(0, limit).map((s) => result(s.e));
}

/** The first location of a job that the dataset knows, else the first one typed. */
export function primaryLocation(locations: readonly string[]): NormalizedLocation {
  const all = locations.map(normalizeLocation).filter((l) => l.label);
  return all.find((l) => l.known) ?? all[0] ?? normalizeLocation("");
}

/** The short value stored on a job: "Bengaluru", "Saudi Arabia", "Remote", or the text as typed when the place is not in the dataset. */
export function locationValue(n: NormalizedLocation): string {
  return n.kind === "city" ? n.city! : n.kind === "country" ? n.country! : n.label;
}

/** Every spelling that identifies the same place as `raw` ("Bangalore" -> bangalore, bengaluru, blr ...), lower case, for matching a suggestion list. */
export function placeNames(raw: string): string[] {
  const n = normalizeLocation(raw);
  const base = fold(raw);
  if (!n.known) return base ? [base] : [];
  const entry = LOCATIONS.find((e) => (e.kind === "city" ? e.city : e.country) === (n.city ?? n.country));
  return [...new Set([base, ...(entry ? namesOf(entry) : [])])];
}
