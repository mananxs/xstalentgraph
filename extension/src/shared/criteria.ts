/**
 * What Naukri says it searched for. The results page prints the criteria it really ran, e.g.
 *   "Google Cloud Platform" AND Terraform AND (Docker OR Kubernetes), Noida, Ghaziabad, <=24 Lacs, 12-16 yrs
 * (keywords, then the places, then the salary, then the experience). Reading that line after pressing Search proves which filters Naukri APPLIED,
 * whatever the form showed: a salary limit or a place that is missing from it was not applied.
 */
export interface Criteria {
  keywords: string;
  locations: string[];
  minSalary: number | null;
  maxSalary: number | null;
  minExp: number | null;
  maxExp: number | null;
}

const NUM = "(\\d+(?:\\.\\d+)?)";
const SAL_RANGE = new RegExp(`^${NUM}\\s*-\\s*${NUM}\\s*lacs?$`, "i");
const SAL_MAX = new RegExp(`^<=?\\s*${NUM}\\s*lacs?$`, "i");
const SAL_MIN = new RegExp(`^>=?\\s*${NUM}\\s*lacs?$`, "i");
const EXP_RANGE = new RegExp(`^${NUM}\\s*-\\s*${NUM}\\s*yrs?$`, "i");
const EXP_MAX = new RegExp(`^<=?\\s*${NUM}\\s*yrs?$`, "i");
const EXP_MIN = new RegExp(`^>=?\\s*${NUM}\\s*yrs?$`, "i");

/** Splits on commas that are outside quotes and brackets. */
function topLevel(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  let depth = 0;
  let quote = false;
  for (const ch of text) {
    if (ch === '"') quote = !quote;
    else if (!quote && ch === "(") depth += 1;
    else if (!quote && ch === ")") depth = Math.max(0, depth - 1);
    if (ch === "," && !quote && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter(Boolean);
}

export function parseSearchCriteria(text: string): Criteria {
  const c: Criteria = { keywords: "", locations: [], minSalary: null, maxSalary: null, minExp: null, maxExp: null };
  const rest: string[] = [];
  for (const seg of topLevel(text.replace(/\s+/g, " ").trim())) {
    let m: RegExpExecArray | null;
    if ((m = SAL_RANGE.exec(seg))) { c.minSalary = Number(m[1]); c.maxSalary = Number(m[2]); }
    else if ((m = SAL_MAX.exec(seg))) c.maxSalary = Number(m[1]);
    else if ((m = SAL_MIN.exec(seg))) c.minSalary = Number(m[1]);
    else if ((m = EXP_RANGE.exec(seg))) { c.minExp = Number(m[1]); c.maxExp = Number(m[2]); }
    else if ((m = EXP_MAX.exec(seg))) c.maxExp = Number(m[1]);
    else if ((m = EXP_MIN.exec(seg))) c.minExp = Number(m[1]);
    else rest.push(seg);
  }
  c.keywords = rest[0] ?? "";
  c.locations = rest.slice(1);
  return c;
}

/**
 * Compares what was asked with what Naukri ran. `hard` problems mean the search is NOT the one asked for in a way that changes who comes (a missing
 * salary limit, no place, the wrong place); `soft` ones are reported only.
 */
export function compareCriteria(want: { locations?: string[]; maxSalary?: number | null; minSalary?: number | null; minExp?: number | null; maxExp?: number | null }, got: Criteria, matches: (place: string, shown: string[]) => boolean): { hard: string[]; soft: string[] } {
  const hard: string[] = [];
  const soft: string[] = [];
  if (want.maxSalary != null) {
    if (got.maxSalary === null) hard.push(`the salary limit (${want.maxSalary} Lacs) is missing`);
    else if (got.maxSalary > want.maxSalary + 0.01) hard.push(`the salary limit is ${got.maxSalary} Lacs, not ${want.maxSalary}`);
  }
  if (want.minSalary != null && got.minSalary === null) soft.push(`the minimum salary (${want.minSalary} Lacs) is missing`);
  const places = (want.locations ?? []).filter(Boolean);
  if (places.length) {
    const missing = places.filter((p) => !matches(p, got.locations));
    if (got.locations.length === 0) hard.push(`no location was applied (wanted ${places.join(", ")})`);
    else if (missing.length === places.length) hard.push(`the location is ${got.locations.join(", ")}, not ${places.join(", ")}`);
    else if (missing.length) soft.push(`these places are missing: ${missing.join(", ")}`);
  }
  if (want.minExp != null && got.minExp !== null && Math.abs(got.minExp - want.minExp) > 0.01) soft.push(`minimum experience is ${got.minExp}, not ${want.minExp}`);
  if (want.maxExp != null && got.maxExp !== null && Math.abs(got.maxExp - want.maxExp) > 0.01) soft.push(`maximum experience is ${got.maxExp}, not ${want.maxExp}`);
  if ((want.minExp != null || want.maxExp != null) && got.minExp === null && got.maxExp === null) soft.push("no experience range was applied");
  return { hard, soft };
}
