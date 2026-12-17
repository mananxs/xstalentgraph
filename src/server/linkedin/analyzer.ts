/**
 * LinkedIn profile analyzer. It reads the COMPLETE profile (headline, about, every role with its dates, location and work mode, skills,
 * education, certifications) and ranks it against ONE job. It is deterministic and offline (no AI, no cost, same answer every time), so its
 * result can always be explained line by line.
 *
 * What it looks at, and why a search snippet or a keyword count is not enough:
 *   - SKILLS are graded by where they are proven: used in a role (with how long and how recently), only listed, or not shown at all.
 *   - ROLES: the current and past titles against the job's title and level, and how much of the career is actually relevant to it.
 *   - DEPTH: the years of RELEVANT experience (overlaps counted once), not the total years.
 *   - LOCATION & WORK MODE: each role's place and remote / hybrid / on-site arrangement against what the job needs.
 * Nothing here sends anything anywhere. Contact details never enter the analysis.
 */
import { textHasSkill } from "@/server/ai/heuristic";
import type { LinkedInProfile } from "./profileMapper";

/* ───────────────────────── shapes ───────────────────────── */

export type WorkMode = "remote" | "hybrid" | "onsite" | "unknown";

export interface AnalyzerJob {
  title: string;
  description: string;
  requiredSkills: string[];
  preferredSkills: string[];
  languages: string[];
  locations: string[];
  remoteAllowed: boolean;
  /** "remote" | "hybrid" | "onsite" | "on-site" | free text; null when the job does not say. */
  workMode?: string | null;
  experienceYears?: number | null;
  seniority?: string | null;
}

export interface RoleAnalysis {
  title: string;
  company: string;
  from: string | null;
  to: string | null;
  /** Months in the role; null when the dates were not readable. */
  months: number | null;
  current: boolean;
  location: string;
  workMode: WorkMode;
  /** 0-100: how close the role is to this job (title function + the job's skills used in it). */
  relevance: number;
  /** The job's skills this role shows. */
  skills: string[];
  /** The role's own level ("senior", "lead", "intern", ...), when its title says one. */
  level: string | null;
}

export type SkillLevel = "strong" | "used" | "listed" | "none";
export interface SkillEvidence {
  skill: string;
  must: boolean;
  level: SkillLevel;
  /** Months of the roles that show it (overlaps are not merged here, this is "how much of the career touches it"). */
  months: number;
  /** Year it was last used in a role (the current year for a current role); null when only listed. */
  lastUsed: number | null;
  where: Array<"role" | "skills" | "headline" | "about" | "certification">;
}

export interface AnalysisDimension {
  key: "skills" | "title" | "depth" | "location" | "education";
  label: string;
  /** 0-100, or null when the profile cannot show it. */
  score: number | null;
  weight: number;
  status: "confirmed" | "mismatch" | "missing" | "skipped";
  note: string;
  evidence: string[];
}

export interface WorkModeReport {
  /** What the job needs. */
  job: { mode: WorkMode; places: string[] };
  /** Where the person is now. */
  current: { location: string; mode: WorkMode; company: string };
  /** Months worked in each arrangement across the roles that state one. */
  history: { remote: number; hybrid: number; onsite: number; unknown: number };
  /** Cities the person has worked in, most recent first. */
  cities: string[];
  verdict: "match" | "partial" | "mismatch" | "unknown";
  note: string;
}

export interface LinkedInAnalysis {
  version: 1;
  /** 0-100. */
  score: number;
  band: "strong" | "potential" | "weak";
  /** 0-1: how much of the profile was available to read (a bare headline is not an analysis). */
  completeness: number;
  /** True when no work history was available: the score is then provisional and capped. */
  thin: boolean;
  summary: string;
  dimensions: AnalysisDimension[];
  roles: RoleAnalysis[];
  skills: SkillEvidence[];
  workMode: WorkModeReport;
  totalYears: number | null;
  relevantYears: number | null;
  strengths: string[];
  concerns: string[];
}

/* ───────────────────────── small helpers ───────────────────────── */

const MONTHS: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
const clamp = (n: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, n));
const fold = (t: string) => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9+#. ]/g, " ").replace(/\s+/g, " ").trim();
const uniq = <T,>(a: T[]) => [...new Set(a)];

/** "Jan 2020", "January 2020", "2020", "01/2020" -> { y, m } (month 0-11; 0 when only the year is known). */
export function parseMonth(text: string | null | undefined): { y: number; m: number } | null {
  const t = (text ?? "").trim().toLowerCase();
  if (!t) return null;
  const named = /([a-z]{3,9})\.?\s*,?\s*((?:19|20)\d{2})/.exec(t);
  if (named) {
    const m = MONTHS[named[1]!.slice(0, 4) === "sept" ? "sept" : named[1]!.slice(0, 3)];
    if (m !== undefined) return { y: Number(named[2]), m };
  }
  const slash = /(\d{1,2})\s*[/-]\s*((?:19|20)\d{2})/.exec(t);
  if (slash && Number(slash[1]) >= 1 && Number(slash[1]) <= 12) return { y: Number(slash[2]), m: Number(slash[1]) - 1 };
  const year = /\b((?:19|20)\d{2})\b/.exec(t);
  return year ? { y: Number(year[1]), m: 0 } : null;
}

const isPresent = (t: string | null | undefined) => /^(present|current|now|till date|to date|ongoing)$/i.test((t ?? "").trim());

/** A duration like "2 yrs 3 mos", "1 year", "8 months" in months. */
export function parseDuration(text: string | null | undefined): number | null {
  const t = (text ?? "").toLowerCase();
  const y = /(\d+(?:\.\d+)?)\s*(?:y|yr|yrs|year|years)\b/.exec(t);
  const m = /(\d+)\s*(?:m|mo|mos|month|months)\b/.exec(t);
  if (!y && !m) return null;
  return Math.round((y ? Number(y[1]) * 12 : 0) + (m ? Number(m[1]) : 0));
}

/** Remote / hybrid / on-site from any text (a location line, a title, the first lines of a description). */
export function detectWorkMode(text: string | null | undefined): WorkMode {
  const t = (text ?? "").toLowerCase();
  if (!t) return "unknown";
  if (/\bhybrid\b/.test(t)) return "hybrid";
  if (/\b(remote|work from home|wfh|work-from-home|fully remote|virtual)\b/.test(t)) return "remote";
  if (/\b(on[- ]?site|onsite|in[- ]office|work from office|wfo|office[- ]based)\b/.test(t)) return "onsite";
  return "unknown";
}

const LEVELS: Array<[RegExp, string]> = [
  [/\b(intern(?:ship)?|trainee|apprentice|fresher|graduate)\b/, "intern"],
  [/\b(junior|jr\.?|associate|entry)\b/, "junior"],
  [/\b(principal|staff|head|director|vp|vice president|chief|cto|ceo)\b/, "principal"],
  [/\b(lead|manager|architect)\b/, "lead"],
  [/\b(senior|sr\.?)\b/, "senior"],
];
const LEVEL_RANK: Record<string, number> = { intern: 0, junior: 1, mid: 2, senior: 3, lead: 4, principal: 5 };
export function levelOf(text: string | null | undefined): string | null {
  const t = (text ?? "").toLowerCase();
  for (const [re, name] of LEVELS) if (re.test(t)) return name;
  return null;
}

const STOP = new Set(["and", "of", "the", "for", "at", "in", "to", "a", "an", "with", "&", "-", "–", "/"]);
const LEVEL_WORDS = new Set(["senior", "sr", "junior", "jr", "lead", "principal", "staff", "head", "associate", "intern", "internship", "trainee", "fresher", "graduate", "manager", "i", "ii", "iii"]);
/** Titles that name the same function in different words. */
const FUNCTION_SYNONYMS: Array<string[]> = [
  ["developer", "engineer", "programmer", "swe", "sde", "coder"],
  ["business development", "bd", "sales", "growth", "account executive", "lead generation", "bde"],
  ["data scientist", "ml engineer", "machine learning engineer", "ai engineer", "data science"],
  ["devops", "sre", "site reliability", "platform engineer", "infrastructure"],
  ["recruiter", "talent acquisition", "hr", "human resources", "sourcer"],
  ["qa", "tester", "quality assurance", "sdet", "test engineer"],
  ["frontend", "front end", "front-end", "ui", "react"],
  ["backend", "back end", "back-end", "server side"],
  ["marketing", "digital marketing", "growth marketing", "seo", "content"],
];

function functionTokens(title: string): string[] {
  return fold(title).split(" ").filter((w) => w && !STOP.has(w) && !LEVEL_WORDS.has(w));
}

/** 0-1: how much the role's function is the job's function (token overlap with synonym help). */
export function titleSimilarity(roleTitle: string, jobTitle: string): number {
  const a = functionTokens(roleTitle);
  const b = functionTokens(jobTitle);
  if (!a.length || !b.length) return 0;
  const canon = (w: string) => {
    const g = FUNCTION_SYNONYMS.findIndex((grp) => grp.some((s) => s === w || s.split(" ").includes(w)));
    return g >= 0 ? `~${g}` : w;
  };
  const A = new Set(a.map(canon));
  const B = new Set(b.map(canon));
  const phraseA = fold(roleTitle);
  const phraseB = fold(jobTitle);
  const phraseHit = FUNCTION_SYNONYMS.findIndex((grp) => grp.some((s) => s.includes(" ") && phraseA.includes(s)) && grp.some((s) => phraseB.includes(s)));
  const hit = [...B].filter((w) => A.has(w)).length;
  const base = hit / B.size;
  return clamp(phraseHit >= 0 ? Math.max(base, 0.8) : base, 0, 1);
}

/* ───────────────────────── roles ───────────────────────── */

function monthIndex(d: { y: number; m: number }): number {
  return d.y * 12 + d.m;
}

/** Month interval of a role, or null when its dates cannot be read. `now` closes a current role. */
function intervalOf(e: { fromDate: string | null; toDate: string | null; duration: string | null }, now: Date): { from: number; to: number } | null {
  const nowIdx = now.getFullYear() * 12 + now.getMonth();
  const from = parseMonth(e.fromDate);
  const toText = e.toDate;
  const to = isPresent(toText) ? { y: now.getFullYear(), m: now.getMonth() } : parseMonth(toText);
  // LinkedIn counts both end months: "Jan 2019 - Dec 2021" is 36 months, so an end month is inclusive (+1).
  if (from && to) return { from: monthIndex(from), to: Math.max(monthIndex(to), monthIndex(from)) + 1 };
  if (from && !toText) {
    const dur = parseDuration(e.duration);
    return { from: monthIndex(from), to: dur !== null ? monthIndex(from) + dur : nowIdx + 1 };
  }
  if (!from && !toText) {
    const dur = parseDuration(e.duration);
    return dur !== null ? { from: nowIdx + 1 - dur, to: nowIdx + 1 } : null;
  }
  return null;
}

function roleSkills(text: string, job: AnalyzerJob): string[] {
  const all = uniq([...job.requiredSkills, ...job.languages, ...job.preferredSkills].map((s) => s.trim()).filter(Boolean));
  return all.filter((s) => textHasSkill(text, s));
}

function analyseRoles(profile: LinkedInProfile, job: AnalyzerJob, now: Date): Array<RoleAnalysis & { span: { from: number; to: number } | null }> {
  const required = uniq([...job.requiredSkills, ...job.languages].map((s) => s.trim()).filter(Boolean));
  return (profile.experiences ?? [])
    .filter((e) => e.title || e.company)
    .map((e) => {
      const span = intervalOf(e, now);
      const text = `${e.title ?? ""}\n${e.description ?? ""}`;
      const skills = roleSkills(text, job);
      const fn = titleSimilarity(e.title ?? "", job.title);
      const reqShare = required.length ? skills.filter((s) => required.some((r) => fold(r) === fold(s))).length / required.length : 0;
      const relevance = Math.round(clamp((required.length ? 0.55 * fn + 0.45 * reqShare : fn) * 100));
      const mode = detectWorkMode(e.location) !== "unknown" ? detectWorkMode(e.location) : detectWorkMode(`${e.title ?? ""} ${(e.description ?? "").slice(0, 400)}`);
      return {
        title: e.title ?? "",
        company: e.company ?? "",
        from: e.fromDate,
        to: e.toDate,
        months: span ? span.to - span.from : null,
        current: isPresent(e.toDate) || (!e.toDate && !!span && span.to >= now.getFullYear() * 12 + now.getMonth()),
        location: (e.location ?? "").replace(/\s*·\s*(remote|hybrid|on[- ]?site)\s*$/i, "").trim(),
        workMode: mode,
        relevance,
        skills,
        level: levelOf(e.title),
        span,
      };
    })
    .sort((a, b) => (b.span?.to ?? 0) - (a.span?.to ?? 0));
}

/** Months covered by the given intervals, overlaps counted once. */
function unionMonths(spans: Array<{ from: number; to: number }>): number {
  const sorted = [...spans].sort((a, b) => a.from - b.from);
  let total = 0;
  let end = -Infinity;
  for (const s of sorted) {
    const from = Math.max(s.from, end);
    if (s.to > from) total += s.to - from;
    end = Math.max(end, s.to);
  }
  return total;
}

/* ───────────────────────── skills ───────────────────────── */

function analyseSkills(profile: LinkedInProfile, job: AnalyzerJob, roles: ReturnType<typeof analyseRoles>, now: Date): SkillEvidence[] {
  const required = uniq([...job.requiredSkills, ...job.languages].map((s) => s.trim()).filter(Boolean));
  const preferred = uniq(job.preferredSkills.map((s) => s.trim()).filter((s) => s && !required.some((r) => fold(r) === fold(s))));
  const listed = (profile.skills ?? []).join(", ");
  const head = profile.headline ?? "";
  const about = profile.summary ?? "";
  const certs = (profile.certifications ?? []).map((c) => `${c.name} ${c.issuer ?? ""}`).join(", ");
  const nowYear = now.getFullYear();
  const out: SkillEvidence[] = [];
  for (const [skills, must] of [[required, true], [preferred, false]] as const) {
    for (const skill of skills) {
      const inRoles = roles.filter((r) => r.skills.some((s) => fold(s) === fold(skill)));
      const where: SkillEvidence["where"] = [];
      if (inRoles.length) where.push("role");
      if (textHasSkill(listed, skill)) where.push("skills");
      if (textHasSkill(head, skill)) where.push("headline");
      if (textHasSkill(about, skill)) where.push("about");
      if (certs && textHasSkill(certs, skill)) where.push("certification");
      const months = inRoles.reduce((s, r) => s + (r.months ?? 0), 0);
      const lastEnd = inRoles.reduce((m, r) => Math.max(m, r.span ? Math.floor(r.span.to / 12) : 0), 0);
      const lastUsed = inRoles.length ? (inRoles.some((r) => r.current) ? nowYear : lastEnd || null) : null;
      let level: SkillLevel = "none";
      if (inRoles.length && (months >= 12 || inRoles.some((r) => r.current))) level = "strong";
      else if (inRoles.length) level = "used";
      else if (where.length) level = "listed";
      out.push({ skill, must, level, months, lastUsed, where });
    }
  }
  return out;
}

const LEVEL_CREDIT: Record<SkillLevel, number> = { strong: 1, used: 0.8, listed: 0.5, none: 0 };

/* ───────────────────────── work mode and location ───────────────────────── */

const WORK_MODE_WORDS = /\b(fully remote|remote[- ]first|remote position|work from home|wfh|100% remote|remote)\b/i;

/** What the JD says about the arrangement. The job's own field wins; otherwise the description is read. */
export function jobWorkMode(job: AnalyzerJob): WorkMode {
  const own = detectWorkMode(job.workMode ?? "");
  if (own !== "unknown") return own;
  const text = `${job.title}\n${job.description}`;
  const found = detectWorkMode(text);
  if (found !== "unknown") return found;
  return job.remoteAllowed && WORK_MODE_WORDS.test(text) ? "remote" : "unknown";
}

const cityOf = (loc: string): string => fold(loc.split(",")[0] ?? "");
const sameRegion = (a: string, b: string): boolean => {
  const x = fold(a);
  const y = fold(b);
  if (!x || !y) return false;
  return x.includes(y) || y.includes(x) || cityOf(a) === cityOf(b);
};
const NCR = ["delhi", "new delhi", "noida", "greater noida", "gurugram", "gurgaon", "ghaziabad", "faridabad", "ncr"];
const inNcr = (loc: string) => NCR.some((c) => fold(loc).split(/[ ,]+/).join(" ").includes(c));
const placeMatches = (where: string, wanted: string): boolean => sameRegion(where, wanted) || (inNcr(where) && inNcr(wanted)) || (fold(wanted) === "bangalore" && fold(where).includes("bengaluru")) || (fold(wanted) === "bengaluru" && fold(where).includes("bangalore")) || (fold(wanted) === "gurugram" && fold(where).includes("gurgaon")) || (fold(wanted) === "gurgaon" && fold(where).includes("gurugram"));

function analyseWorkMode(profile: LinkedInProfile, job: AnalyzerJob, roles: ReturnType<typeof analyseRoles>): { report: WorkModeReport; dim: AnalysisDimension } {
  const wanted = job.locations.map((l) => l.trim()).filter(Boolean);
  const mode = jobWorkMode(job);
  const cur = roles.find((r) => r.current) ?? roles[0];
  const here = (profile.location ?? "").trim() || cur?.location || "";
  const history = { remote: 0, hybrid: 0, onsite: 0, unknown: 0 };
  for (const r of roles) history[r.workMode] += r.months ?? 0;
  const cities = uniq(roles.map((r) => r.location.split(",")[0]?.trim() ?? "").filter(Boolean));
  const openToMove = /open to relocat|willing to relocat|ready to relocat|relocation/i.test(`${profile.headline ?? ""} ${profile.summary ?? ""}`);
  const base = { job: { mode, places: wanted }, current: { location: here, mode: cur?.workMode ?? ("unknown" as WorkMode), company: cur?.company ?? "" }, history, cities };

  let verdict: WorkModeReport["verdict"] = "unknown";
  let score: number | null = null;
  let note = "";
  const evidence: string[] = [];
  const local = wanted.length > 0 && (placeMatches(here, wanted[0]!) || wanted.some((w) => placeMatches(here, w)));
  const everThere = wanted.length > 0 && roles.some((r) => wanted.some((w) => placeMatches(r.location, w)));

  if (wanted.length === 0 && mode === "unknown") {
    return { report: { ...base, verdict: "unknown", note: "The job names no location or work mode." }, dim: { key: "location", label: "Location & work mode", score: null, weight: 0, status: "skipped", note: "The job names no location or work mode.", evidence: [] } };
  }
  if (mode === "remote") {
    score = 100;
    verdict = "match";
    note = history.remote > 0 ? `The job is remote and they have ${Math.round(history.remote / 12 * 10) / 10} years of remote work.` : "The job is remote, so where they live does not matter.";
    if (history.remote === 0 && roles.length) { score = 88; note = "The job is remote; none of their roles states remote work, but location is not a barrier."; }
  } else if (!here && !roles.some((r) => r.location)) {
    verdict = "unknown";
    note = `Location and work arrangement are not stated on the profile (the job is ${mode === "unknown" ? "in" : mode + " in"} ${wanted.join(" / ")}).`;
    score = null;
  } else if (local) {
    verdict = "match";
    score = 100;
    note = `Based in ${here || cur?.location}; the job is ${mode === "unknown" ? "in" : mode + " in"} ${wanted.join(" / ")}.`;
    if (cur?.workMode === "remote") { score = 82; note += " Their current role is remote, so they may prefer it."; }
    if (history.onsite + history.hybrid > 0) evidence.push(`${Math.round((history.onsite + history.hybrid) / 12 * 10) / 10} years in on-site / hybrid roles`);
  } else if (everThere) {
    verdict = "partial";
    score = openToMove ? 68 : 55;
    note = `Based in ${here || "another place"} now, but has worked in ${wanted.join(" / ")} before${openToMove ? " and says they are open to relocating" : ""}.`;
  } else if (openToMove) {
    verdict = "partial";
    score = 50;
    note = `Based in ${here}; says they are open to relocating to ${wanted.join(" / ")}.`;
  } else {
    // elsewhere: a remote-only person can still be hired into a hybrid role if it is in their country, an on-site one cannot
    verdict = cur?.workMode === "remote" && mode === "hybrid" ? "partial" : "mismatch";
    score = verdict === "partial" ? 45 : 25;
    note = `Based in ${here || "another place"}, the job is ${mode === "unknown" ? "in" : mode + " in"} ${wanted.join(" / ")}. Relocation would be needed.`;
  }
  if (cur?.workMode && cur.workMode !== "unknown") evidence.push(`Current role (${cur.company || cur.title}) is ${cur.workMode}${cur.location ? ` in ${cur.location}` : ""}`);
  if (cities.length) evidence.push(`Cities worked in: ${cities.slice(0, 5).join(", ")}`);
  return {
    report: { ...base, verdict, note },
    dim: { key: "location", label: "Location & work mode", score, weight: 15, status: score === null ? "missing" : verdict === "mismatch" ? "mismatch" : "confirmed", note, evidence },
  };
}

/* ───────────────────────── the analysis ───────────────────────── */

const WEIGHTS = { skills: 40, title: 20, depth: 20, location: 15, education: 5 } as const;

function degreeWanted(description: string): boolean {
  return /\b(b\.?tech|b\.?e\.?|bachelor|b\.?sc|m\.?tech|m\.?sc|mba|master|degree|graduate in|engineering degree|computer science)\b/i.test(description);
}

export function analyzeLinkedInProfile(job: AnalyzerJob, profile: LinkedInProfile, now: Date = new Date()): LinkedInAnalysis {
  const roles = analyseRoles(profile, job, now);
  const skills = analyseSkills(profile, job, roles, now);
  const nowYear = now.getFullYear();
  const thin = roles.length === 0;

  /* skills dimension */
  let skillScore: number | null = null;
  const skillEvidence: string[] = [];
  if (skills.length) {
    let got = 0;
    let max = 0;
    for (const s of skills) {
      const w = s.must ? 2 : 1;
      max += w;
      let credit = LEVEL_CREDIT[s.level];
      if (s.level === "strong" && s.lastUsed !== null && nowYear - s.lastUsed > 5) credit *= 0.7; // a skill last used long ago counts for less
      got += w * credit;
    }
    skillScore = Math.round((got / max) * 100);
    const strong = skills.filter((s) => s.level === "strong" || s.level === "used").map((s) => s.skill);
    const listedOnly = skills.filter((s) => s.level === "listed").map((s) => s.skill);
    const none = skills.filter((s) => s.level === "none" && s.must).map((s) => s.skill);
    if (strong.length) skillEvidence.push(`Used in roles: ${strong.slice(0, 8).join(", ")}`);
    if (listedOnly.length) skillEvidence.push(`Only listed (not shown in a role): ${listedOnly.slice(0, 6).join(", ")}`);
    if (none.length) skillEvidence.push(`No sign of: ${none.slice(0, 6).join(", ")}`);
  }
  const skillDim: AnalysisDimension = {
    key: "skills", label: "Skills proven in roles", score: skillScore, weight: WEIGHTS.skills,
    status: skillScore === null ? "skipped" : thin && skillScore < 50 ? "missing" : skillScore >= 50 ? "confirmed" : "mismatch",
    note: skillScore === null ? "The job lists no skills." : `${skills.filter((s) => s.level === "strong" || s.level === "used").length} of ${skills.length} skills are shown in a role, ${skills.filter((s) => s.level === "listed").length} only listed.`,
    evidence: skillEvidence,
  };

  /* title / role dimension */
  const current = roles.find((r) => r.current) ?? roles[0];
  const past = roles.filter((r) => r !== current);
  let titleScore: number | null = null;
  const titleEvidence: string[] = [];
  if (current) {
    const bestPast = past.reduce((m, r) => Math.max(m, r.relevance), 0);
    titleScore = Math.round(current.relevance * 0.65 + bestPast * 0.35);
    // level fit: the job's level against the person's current level
    const want = levelOf(`${job.seniority ?? ""} ${job.title}`);
    const have = current.level ?? "mid";
    if (want && LEVEL_RANK[want] !== undefined && LEVEL_RANK[have] !== undefined) {
      const gap = LEVEL_RANK[have]! - LEVEL_RANK[want]!;
      if (gap === 0) titleEvidence.push(`Level matches (${want})`);
      else if (Math.abs(gap) >= 2) { titleScore = Math.max(0, titleScore - 15); titleEvidence.push(`Level differs: they are ${have}, the job is ${want}`); }
      else titleScore = Math.max(0, titleScore - 5);
    }
    titleEvidence.unshift(`Current role: ${current.title}${current.company ? ` at ${current.company}` : ""} (${current.relevance}% close to the job)`);
    if (bestPast > current.relevance) titleEvidence.push(`A past role is closer to the job (${bestPast}%)`);
  } else if (profile.headline) {
    const fn = titleSimilarity(profile.headline, job.title);
    titleScore = Math.round(fn * 60); // a headline alone is weak evidence: capped
    titleEvidence.push(`Headline only: "${profile.headline}"`);
  }
  const titleDim: AnalysisDimension = {
    key: "title", label: "Role and level fit", score: titleScore, weight: WEIGHTS.title,
    status: titleScore === null ? "missing" : titleScore >= 50 ? "confirmed" : "mismatch",
    note: titleScore === null ? "No role or headline to compare." : titleScore >= 70 ? "Their roles are close to this job." : titleScore >= 45 ? "Partly the same field." : "Their roles are in a different field.",
    evidence: titleEvidence,
  };

  /* depth: years of RELEVANT experience, overlaps counted once */
  const relevantSpans = roles.filter((r) => r.relevance >= 45 && r.span).map((r) => r.span!) ;
  const allSpans = roles.filter((r) => r.span).map((r) => r.span!);
  const relevantYears = allSpans.length ? Math.round((unionMonths(relevantSpans) / 12) * 10) / 10 : null;
  const totalYears = allSpans.length ? Math.round((unionMonths(allSpans) / 12) * 10) / 10 : profile.experienceYears;
  let depthScore: number | null = null;
  const depthEvidence: string[] = [];
  if (relevantYears !== null) {
    const need = job.experienceYears && job.experienceYears > 0 ? job.experienceYears : null;
    if (need) depthScore = Math.round(clamp((relevantYears / need) * 100));
    else if (/\b(intern|trainee|fresher|graduate)\b/i.test(`${job.title} ${job.seniority ?? ""}`)) depthScore = relevantYears > 0 || (totalYears ?? 0) <= 2 ? 100 : 70;
    else depthScore = relevantYears >= 8 ? 100 : relevantYears >= 5 ? 88 : relevantYears >= 3 ? 72 : relevantYears >= 1 ? 50 : 20;
    depthEvidence.push(`${relevantYears} years in roles relevant to this job (${totalYears ?? "?"} years in total)${need ? `, the job asks for ${need}` : ""}`);
  } else if (profile.experienceYears !== null && profile.experienceYears !== undefined) {
    depthScore = job.experienceYears ? Math.round(clamp((profile.experienceYears / job.experienceYears) * 80)) : 50; // total years only, no dates: discounted
    depthEvidence.push(`${profile.experienceYears} years in total (no dated roles, so relevance is not known)`);
  }
  const depthDim: AnalysisDimension = {
    key: "depth", label: "Relevant experience", score: depthScore, weight: WEIGHTS.depth,
    status: depthScore === null ? "missing" : depthScore >= 50 ? "confirmed" : "mismatch",
    note: depthScore === null ? "Experience dates are not on the profile." : relevantYears !== null ? `${relevantYears} relevant years.` : "Only a total is known.",
    evidence: depthEvidence,
  };

  /* location and work mode */
  const wm = analyseWorkMode(profile, job, roles);

  /* education (a small, informational factor) */
  const schools = (profile.educations ?? []).filter((e) => e.school || e.degree);
  const eduWanted = degreeWanted(job.description);
  const eduDim: AnalysisDimension = eduWanted
    ? { key: "education", label: "Education", score: schools.length ? 100 : null, weight: WEIGHTS.education, status: schools.length ? "confirmed" : "missing", note: schools.length ? `${schools[0]!.degree ?? "Education"} at ${schools[0]!.school ?? "?"}` : "No education on the profile.", evidence: schools.slice(0, 2).map((e) => [e.degree, e.school].filter(Boolean).join(", ")) }
    : { key: "education", label: "Education", score: null, weight: 0, status: "skipped", note: "The job asks for no particular education.", evidence: [] };

  const dimensions = [skillDim, titleDim, depthDim, wm.dim, eduDim];
  const active = dimensions.filter((d) => d.weight > 0 && d.status !== "skipped");
  const known = active.filter((d) => d.score !== null);
  const totalWeight = active.reduce((s, d) => s + d.weight, 0);
  // A factor the profile cannot show earns nothing (like the standard rubric); skipped factors are not counted at all.
  let score = totalWeight ? known.reduce((s, d) => s + d.weight * (d.score ?? 0), 0) / totalWeight : 0;
  if (thin) score = Math.min(score, 60); // a headline and a snippet can never prove a fit

  /* completeness of what was available to read */
  const present = [
    !!profile.headline, !!profile.summary, roles.length > 0, roles.filter((r) => r.months !== null).length >= Math.max(1, roles.length * 0.7), (profile.experiences ?? []).some((e) => (e.description ?? "").length > 40),
    (profile.skills ?? []).length > 0, (profile.educations ?? []).length > 0, !!profile.location || roles.some((r) => r.location),
  ];
  const completeness = Math.round((present.filter(Boolean).length / present.length) * 100) / 100;

  const must = skills.filter((s) => s.must);
  const strengths: string[] = [];
  const concerns: string[] = [];
  const strong = must.filter((s) => s.level === "strong");
  if (strong.length) strengths.push(`Proven in roles: ${strong.slice(0, 5).map((s) => `${s.skill}${s.months ? ` (${Math.round(s.months / 12 * 10) / 10}y)` : ""}`).join(", ")}`);
  if (relevantYears !== null && relevantYears >= (job.experienceYears ?? 3)) strengths.push(`${relevantYears} years of relevant experience`);
  if (wm.report.verdict === "match") strengths.push(wm.report.note);
  if (titleScore !== null && titleScore >= 75 && current) strengths.push(`Current role (${current.title}) is close to this job`);
  const missing = must.filter((s) => s.level === "none").map((s) => s.skill);
  if (missing.length) concerns.push(`No sign of: ${missing.slice(0, 6).join(", ")}`);
  const listedOnly = must.filter((s) => s.level === "listed").map((s) => s.skill);
  if (listedOnly.length) concerns.push(`Listed but not shown in any role: ${listedOnly.slice(0, 5).join(", ")}`);
  if (wm.report.verdict === "mismatch" || wm.report.verdict === "partial") concerns.push(wm.report.note);
  if (titleScore !== null && titleScore < 45) concerns.push("Current and past roles are in a different field");
  if (depthScore !== null && depthScore < 50 && relevantYears !== null) concerns.push(`Only ${relevantYears} relevant years${job.experienceYears ? ` (the job asks for ${job.experienceYears})` : ""}`);
  if (thin) concerns.push("No work history was available: this is a provisional ranking from the headline only. Capture or paste the full profile.");
  else if (completeness < 0.6) concerns.push("The profile is only partly filled in, so some factors could not be judged.");

  const band: LinkedInAnalysis["band"] = score >= 75 ? "strong" : score >= 55 ? "potential" : "weak";
  const summary = thin
    ? "Only a headline or snippet was available, so the fit is provisional."
    : `${Math.round(score)}/100: ${strong.length}/${must.length || 0} must-have skills shown in roles, ${relevantYears ?? "?"} relevant years, ${wm.report.verdict === "unknown" ? "location not stated" : wm.report.verdict === "match" ? "location fits" : "location needs attention"}.`;

  return {
    version: 1,
    score: Math.round(score),
    band,
    completeness,
    thin,
    summary,
    dimensions,
    roles: roles.map(({ span: _span, ...r }) => r),
    skills,
    workMode: wm.report,
    totalYears: totalYears ?? null,
    relevantYears,
    strengths: strengths.slice(0, 5),
    concerns: concerns.slice(0, 6),
  };
}

/** The analysis as plain evidence lines, for the AI and the evidence grader to read (roles with their place and work mode, skill depth). */
export function analysisDigest(a: LinkedInAnalysis): string {
  const lines: string[] = ["LinkedIn analysis:"];
  for (const r of a.roles.slice(0, 12)) {
    const dur = r.months !== null ? ` ${Math.round(r.months / 12 * 10) / 10}y` : "";
    lines.push(`- Role: ${r.title}${r.company ? ` at ${r.company}` : ""} (${[r.from, r.to].filter(Boolean).join(" - ")}${dur})${r.location ? `, ${r.location}` : ""}${r.workMode !== "unknown" ? `, ${r.workMode}` : ""}${r.skills.length ? `; shows ${r.skills.slice(0, 8).join(", ")}` : ""}`);
  }
  const shown = a.skills.filter((s) => s.level !== "none");
  if (shown.length) lines.push(`Skill depth: ${shown.slice(0, 14).map((s) => `${s.skill} (${s.level}${s.months ? `, ${Math.round(s.months / 12 * 10) / 10}y` : ""})`).join("; ")}`);
  if (a.relevantYears !== null) lines.push(`Relevant experience: ${a.relevantYears} years of ${a.totalYears ?? "?"}`);
  lines.push(`Work arrangement: ${a.workMode.note}`);
  return lines.join("\n");
}
