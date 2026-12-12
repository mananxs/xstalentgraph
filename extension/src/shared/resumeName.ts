/** Naukri names a downloaded resume `Naukri_DeepakChaturvedi[3y_5m].pdf`: name, then experience in brackets. (The platform has the same parser and does the matching.) */
export interface NaukriResumeName {
  name: string;
  years: number | null;
  months: number | null;
  expText: string;
}
const NAME_RE = /^naukri[_\s-]+([A-Za-z][^\[\]]*?)\s*(?:\[\s*(\d{1,2})\s*y(?:ears?)?(?:[_\s-]*(\d{1,2})\s*m(?:onths?)?)?\s*\])?\s*(?:\(\d+\))?\.(pdf|docx?|rtf|txt)$/i;

export function parseNaukriResumeName(path: string): NaukriResumeName | null {
  const base = path.replace(/^.*[\\/]/, "").trim();
  const m = NAME_RE.exec(base);
  if (!m) return null;
  const name = m[1]!.replace(/[_\-.]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\s+/g, " ").trim();
  if (name.length < 2) return null;
  const years = m[2] !== undefined ? Number(m[2]) : null;
  const months = m[3] !== undefined ? Number(m[3]) : years !== null ? 0 : null;
  return { name, years, months, expText: years === null ? "" : `${years}y ${months ?? 0}m` };
}

export interface PendingResume {
  /** "dl-<chrome download id>" */
  id: string;
  fileName: string;
  name: string;
  expText: string;
  status: "matching" | "ready" | "nomatch" | "attached" | "error";
  candidates: Array<{ candidateId: string; matchId: string; jobId: string; jobTitle: string; name: string | null; headline: string | null; expYears: number | null; hasResume: boolean; resumeScore: number | null; confidence: "high" | "possible" | "low"; reasons: string[] }>;
  /** Where the browser saved the file (read from disk when the recruiter allowed file access for the extension). */
  localPath?: string;
  /** Where Naukri served it from (used only when the recruiter asks to fetch it again). */
  url?: string;
  mime?: string;
  attached?: { candidateId: string; name: string | null; resumeScore: number | null };
  error?: string;
  at: number;
}
