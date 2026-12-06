/**
 * Naukri names every downloaded resume like `Naukri_DeepakChaturvedi[3y_5m].pdf`: the candidate's name (words joined, each starting with a capital)
 * and, in brackets, their experience in years and months. That is enough to find the candidate and to check it is the right one.
 */
export interface NaukriResumeName {
  /** "Deepak Chaturvedi" */
  name: string;
  /** The name without spaces, lower case: the comparison key. */
  key: string;
  years: number | null;
  months: number | null;
  /** Experience in years (3y 5m -> 3.4). */
  expYears: number | null;
  ext: string;
}

const NAME_RE = /^naukri[_\s-]+([A-Za-z][^\[\]]*?)\s*(?:\[\s*(\d{1,2})\s*y(?:ears?)?(?:[_\s-]*(\d{1,2})\s*m(?:onths?)?)?\s*\])?\s*(?:\(\d+\))?\.(pdf|docx?|rtf|txt)$/i;

/** Parses a Naukri resume file name. null when it is not one (any other file name). */
export function parseNaukriResumeName(fileName: string): NaukriResumeName | null {
  const base = fileName.replace(/^.*[\\/]/, "").trim();
  const m = NAME_RE.exec(base);
  if (!m) return null;
  const rawName = m[1]!.replace(/[_\-.]+/g, " ").trim();
  // "DeepakChaturvedi" -> "Deepak Chaturvedi"; names that already have spaces are kept.
  const name = rawName.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\s+/g, " ").trim();
  if (name.length < 2) return null;
  const years = m[2] !== undefined ? Number(m[2]) : null;
  const months = m[3] !== undefined ? Number(m[3]) : years !== null ? 0 : null;
  return { name, key: name.toLowerCase().replace(/[^a-z]/g, ""), years, months, expYears: years === null ? null : Math.round((years + (months ?? 0) / 12) * 10) / 10, ext: m[4]!.toLowerCase() };
}

export interface NameCandidate {
  id: string;
  name: string | null;
  experienceYears: number | null;
}

export type Confidence = "high" | "possible" | "low";
export interface NameMatch {
  confidence: Confidence;
  reasons: string[];
  /** For ordering only. */
  rank: number;
}

const key = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^a-z]/g, "");

/**
 * How well a candidate fits a resume file name. HIGH needs the same name AND an experience that agrees (within one year of the "[3y_5m]" in the file name):
 * the name alone never makes a confident match (two people can share a name), and a resume is never attached to a candidate without the recruiter's
 * confirmation unless there is exactly one HIGH match.
 */
export function matchResumeName(file: NaukriResumeName, c: NameCandidate): NameMatch | null {
  const ck = key(c.name);
  if (!ck) return null;
  const reasons: string[] = [];
  let rank = 0;
  const fileTokens = file.name.toLowerCase().split(/\s+/).filter((t) => t.length > 1);
  const candTokens = (c.name ?? "").toLowerCase().replace(/[^a-z ]/g, " ").split(/\s+/).filter((t) => t.length > 1);
  if (ck === file.key) { reasons.push("same name"); rank += 10; }
  else if (fileTokens.length > 1 && fileTokens.every((t) => candTokens.includes(t))) { reasons.push("all name parts found"); rank += 6; }
  else if (fileTokens.length > 1 && candTokens.length > 1 && fileTokens[0] === candTokens[0] && fileTokens[fileTokens.length - 1] === candTokens[candTokens.length - 1]) { reasons.push("first and last name"); rank += 5; }
  else if (fileTokens.some((t) => t.length > 3 && candTokens.includes(t))) { reasons.push("part of the name"); rank += 2; }
  else return null;
  let expOk: boolean | null = null;
  if (file.expYears !== null && c.experienceYears !== null && c.experienceYears >= 0) {
    const diff = Math.abs(file.expYears - c.experienceYears);
    expOk = diff <= 1;
    reasons.push(expOk ? `experience agrees (${c.experienceYears} vs ${file.expYears} years)` : `experience differs (${c.experienceYears} vs ${file.expYears} years)`);
    rank += expOk ? 5 : -4;
  }
  const nameStrong = rank >= 10 || reasons[0] === "all name parts found";
  const confidence: Confidence = nameStrong && expOk === true ? "high" : nameStrong && expOk === null ? "possible" : nameStrong ? "low" : "low";
  return { confidence, reasons, rank };
}
