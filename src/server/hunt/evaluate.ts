import { scoreCandidate, textHasSkill, type ScoringJob } from "@/server/ai/heuristic";
import { equivalentsOf, findEquivalent, isCloudTerm, TITLE_GROUPS } from "./equivalents";
import { featureGrade, featureTerm, isProductName } from "./features";
import { DIMENSION_LABEL, type CustomCriterion, type DimensionKey, type RubricData, type RubricDimension } from "./rubric";
import type { Tier } from "./stages";

/**
 * Standard evaluation engine of XS-Hunt: seven FIXED-weight dimensions (see rubric.ts) plus three unscored fit flags.
 *
 * Missing information is NOT a failure. Every dimension is classified as
 *   confirmed  - the profile gives real evidence and it fits,
 *   mismatch   - the profile gives real evidence and it does NOT fit,
 *   missing    - the profile does not say (excluded from the score, listed under "missing information"),
 *   skipped    - the rubric has nothing to compare against (no budget set, no education required ...).
 * The score is the weighted mean over ALL the rubric's scored factors, and a factor with no evidence earns nothing: one strong match
 * (say a perfect job title) can never make a candidate look like a perfect fit while everything else is unknown.
 * `evidenceCoverage` says how much of the rubric the profile actually proves, and it sets the tier ("Provisional" / "Needs more info").
 */
export interface CandidateFacts {
  name?: string;
  headline?: string;
  role?: string;
  company?: string;
  skills: string[];
  expYears: number | null;
  currentCtcLpa: number | null;
  expectedCtcLpa: number | null;
  noticeDays: number | null;
  location?: string;
  prefLocations?: string;
  education?: string;
  /** Free text of the card / profile / CV (contact details already removed by the caller when sent to an AI). */
  text: string;
}

/**
 * How strongly the profile backs one requirement (a skill, tool, title or responsibility). This replaces pass / fail:
 *   DIRECT       explicit, proven experience with exactly this                         credit 1.00
 *   TRANSFERABLE no exact keyword, but a direct industry equivalent (Snowflake <-> BigQuery, Lead Data Engineer <-> Staff Data Architect)  0.75
 *   IMPLICIT     not listed, but clearly implied by the projects / outcomes described   0.45
 *   MISSING      a true gap with no transferable equivalent                             0.00
 */
export type EvidenceLevel = "DIRECT" | "TRANSFERABLE" | "IMPLICIT" | "MISSING";
export const EVIDENCE_CREDIT: Readonly<Record<EvidenceLevel, number>> = Object.freeze({ DIRECT: 1, TRANSFERABLE: 0.75, IMPLICIT: 0.45, MISSING: 0 });
export type EvidenceKind = "skill" | "nice" | "tool" | "title" | "responsibility";
export interface EvidenceItem {
  /** The requirement exactly as the job states it. */
  item: string;
  kind: EvidenceKind;
  level: EvidenceLevel;
  /** What in the profile backs it (for TRANSFERABLE: the equivalent that was found and why it counts). Empty for MISSING. */
  candidate_evidence: string;
}

/**
 * "skipped" means NOT APPLICABLE: the job gives this factor nothing to compare (a blank requirement), so it is left out of the score and its
 * weight is shared proportionally by the other factors. It is never scored 0.
 */
export type DimensionStatus = "confirmed" | "mismatch" | "missing" | "skipped";
export interface DimensionResult {
  score: number | null;
  weight: number;
  status: DimensionStatus;
  evidence: string[];
  note: string;
  /** Per-requirement grading (skills, tools, titles, responsibilities). Absent on evaluations stored before this existed. */
  items?: EvidenceItem[];
  /** Share of the final 100 this factor carries after blank (not applicable) factors were left out. null for not applicable factors and flags. */
  effectiveWeight?: number | null;
  /** The parts of the experience factor (years, title, domain), kept so a later judgement can recombine them. */
  parts?: { years: number | null; title: number | null; domain: number | null };
}
export interface EvaluationResult {
  /** The final 0-100 score: 75 % rubric + 25 % holistic recruiter score when the AI gave one, else the rubric score alone. */
  total: number;
  /** The weighted rubric score alone (0-100). */
  rubricScore: number;
  /** A senior hiring manager's top-down 0-100 view of the candidate (AI only; null for the rule engine and older records). */
  holisticScore: number | null;
  /** Two or three sentences on why the candidate is (or is not) a fit. Empty for the rule engine and older records. */
  recruiterSummary: string;
  band: "strong" | "potential" | "weak";
  tier: Tier;
  evidenceCoverage: number;
  dimensions: Record<string, DimensionResult>;
  strengths: string[];
  concerns: string[];
  missingInfo: string[];
  matchedSkills: string[];
  missingSkills: string[];
  mustHaveCoverage: number;
}

/** What the soft-skills factor scores when the profile gives no sign either way. */
export const NEUTRAL_SOFT = 50;
/** Share of the final score that comes from the rubric; the rest is the holistic recruiter score. */
export const RUBRIC_SHARE = 0.75;
/**
 * Share of the checklist (rubric) score in the final number, by what was read. A PROFILE card is thin, so the checklist leads. A full RESUME shows the
 * whole person, which is what a senior reviewer (or any strong AI) judges, so the top-down holistic score counts as much as the checklist.
 */
export const RUBRIC_SHARE_BY_BASIS = { profile: 0.65, resume: 0.5 } as const;
export const STRONG_AT = 75;
export const POTENTIAL_AT = 55;
/** Below this share of the rubric backed by evidence the tier is "needs more info"; below PROVISIONAL_BELOW it is "provisional". */
export const NEEDS_INFO_BELOW = 0.4;
export const PROVISIONAL_BELOW = 0.7;

const low = (value: string | undefined) => (value ?? "").toLowerCase();
const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));
const CITY_ALIAS: Record<string, string> = { bangalore: "bengaluru", gurgaon: "gurugram", bombay: "mumbai", "new delhi": "delhi" };
const city = (value: string) => { const v = value.toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim(); return CITY_ALIAS[v] ?? v; };

function locationMatches(candidate: string, wanted: string[]): boolean {
  const places = candidate.split(/[,/|]+/).map(city).filter(Boolean);
  const targets = wanted.map(city).filter(Boolean);
  return places.some((place) => targets.some((target) => place.includes(target) || target.includes(place)));
}

function dimension(base: RubricDimension, score: number | null, status: DimensionStatus, note: string, evidence: string[] = []): DimensionResult {
  return { score, weight: base.enabled ? base.weight : 0, status, note, evidence };
}

const ACTION = /\b(built|developed|designed|implemented|led|architected|migrated|delivered|launched|created|optimi[sz]ed|reduced|improved|increased|managed|deployed|automated|integrated|owned|scaled|project)\b/i;
const GENERIC_TITLE_WORDS = new Set(["senior", "junior", "lead", "principal", "staff", "sr", "jr", "and", "the", "of", "at", "for", "manager", "engineer", "developer"]);

/** How closely a role text matches a target job title: the share of the title's meaningful words (and its last two words) present. */
function titleRelevance(roleText: string, titles: string[]): number | null {
  const hay = low(roleText);
  if (!hay.trim() || titles.length === 0) return null;
  let best = 0;
  for (const title of titles) {
    const words = low(title).split(/[^a-z0-9+#.]+/).filter((w) => w.length >= 2);
    if (!words.length) continue;
    const key = words.filter((w) => !GENERIC_TITLE_WORDS.has(w));
    const pool = key.length ? key : words;
    const hit = pool.filter((w) => hay.includes(w)).length / pool.length;
    const generic = words.filter((w) => GENERIC_TITLE_WORDS.has(w) && hay.includes(w)).length > 0 ? 0.1 : 0;
    best = Math.max(best, Math.min(1, hit * 0.9 + generic));
  }
  return clamp(best * 100);
}

/** What a profile says when the person has led, communicated or worked with others. Wording, not keywords on a list. */
export const SOFT_CUES: Record<string, RegExp> = {
  leadership: /\b(led|leading|leads|team lead|head of|headed|managed (?:a )?team|managing (?:a )?team|mentor\w*|coach\w*|supervis\w+|directed|people manager|line manager|ownership of|owned the)\b/i,
  communication: /\b(communicat\w+|presented|presentations?|presenting|workshops?|trained|training sessions?|public speaking|speaker|negotiat\w+|documentation|published|articles?|webinar|demo(?:ed|nstrated)? to)\b/i,
  "stakeholder management": /\b(stakeholders?|client[- ]facing|customer[- ]facing|clients?|business partners?|executives?|senior management|account management|requirements gathering)\b/i,
  collaboration: /\b(collaborat\w+|cross[- ]functional|partnered|coordinated|worked closely|worked with (?:the )?(?:business|teams?|product|design)|team of \d+|agile|scrum)\b/i,
};

const DUTY_STOP = new Set(["will", "should", "must", "with", "and", "the", "for", "from", "that", "this", "your", "our", "their", "into", "using", "across", "within", "also", "such", "based", "other", "work", "working", "team", "teams", "role", "ensure", "support", "responsible", "including"]);

/** Share (0-1) of a responsibility's meaningful words that the text shows (matched by their first five letters, so "migrating" fits "migration"). */
function dutyRatio(hay: string, duty: string): number {
  const words = [...new Set(duty.toLowerCase().split(/[^a-z0-9+#]+/).filter((w) => w.length >= 4 && !DUTY_STOP.has(w)))];
  if (words.length === 0) return 0;
  const h = hay.toLowerCase();
  return words.filter((w) => h.includes(w.slice(0, Math.min(5, w.length)))).length / words.length;
}
/** A responsibility counts as DIRECT when most of its words are shown, IMPLICIT when part of it is. */
const DUTY_DIRECT = 0.65;
const DUTY_PARTLY = 0.4;

/** The same thing under another name ("ELT" is written "ETL" in half of all profiles). */
const THING_SYNONYMS: Record<string, string[]> = { elt: ["etl"], etl: ["elt"], ml: ["machine learning"], ai: ["artificial intelligence"], llm: ["large language model", "llms"], rag: ["retrieval augmented generation", "retrieval-augmented generation"], nlp: ["natural language processing"] };

/**
 * A duty that names technologies is only done if those technologies are shown: ordinary words ("build", "pipelines", "data") never make up for a
 * missing "Cortex". Used for the rule engine's grade and for the AI's, so a general match of wording cannot hide a missing named technology.
 */
export function capDutyLevel(level: EvidenceLevel, duty: string, hay: string, jobSkills: readonly string[]): EvidenceLevel {
  if (level === "MISSING") return level;
  const named = jobSkills.filter((s) => textHasSkill(duty, s));
  const credit = named.length ? named.map((s) => EVIDENCE_CREDIT[gradeTerm(hay, s, "skill").level]).reduce((a, b) => a + b, 0) / named.length : null;
  // The platform's own name is context, not evidence of the feature a duty is about ("... VECTOR data type in Snowflake" is about VECTOR).
  const all = namedThings(duty);
  const things = all.filter((w) => !isProductName(w)).length ? all.filter((w) => !isProductName(w)) : all;
  const seen = (w: string) => hasWord(hay, w) || (THING_SYNONYMS[w] ?? []).some((s) => hay.toLowerCase().includes(s));
  const shownThings = things.length ? things.filter(seen).length / things.length : null;
  const cap = Math.min(credit === null ? 1 : credit >= 0.7 ? 1 : credit >= 0.3 ? 0.5 : 0, shownThings === null ? 1 : shownThings >= 0.67 ? 1 : shownThings >= 0.34 ? 0.5 : 0);
  if (cap === 0) return "MISSING";
  return cap < 1 && level === "DIRECT" ? "IMPLICIT" : level;
}

/** Capitalised / ALL-CAPS words inside a sentence ("Cortex", "RAG", "YAML", "Snowflake"): the names of technologies a duty is about. */
function namedThings(duty: string): string[] {
  const words = duty.split(/[^A-Za-z0-9+#.]+/).filter(Boolean);
  return [...new Set(words.slice(1).filter((w) => w.length >= 2 && (/^[A-Z][a-z]+[A-Za-z]*$/.test(w) || /^[A-Z0-9]{2,}$/.test(w)) && !/^(The|And|For|With|Use|Using|Build|Design|Work|Support|Ensure|Drive|Lead|Own)$/.test(w)).map((w) => w.toLowerCase()))];
}

const SENIORITY = /\b(senior|junior|lead|principal|staff|sr|jr|associate|chief|head of|vp|director of)\b/gi;

/** Mean credit (0-1) of graded items, or null when there are none. */
export const creditOf = (items: readonly EvidenceItem[]): number | null => (items.length ? items.reduce((sum, i) => sum + EVIDENCE_CREDIT[i.level], 0) / items.length : null);

/**
 * The score of a skills / tools / responsibilities factor from its graded items.
 * Skills: the core must-haves carry the score; nice-to-have skills are BONUS only (up to +10, never a penalty), and only count by themselves
 * when the job lists no must-haves.
 */
export function scoreFromItems(factor: "skills" | "tools" | "responsibilities", items: readonly EvidenceItem[]): number | null {
  if (items.length === 0) return null;
  if (factor === "skills") {
    const must = items.filter((i) => i.kind === "skill");
    const nice = items.filter((i) => i.kind === "nice");
    if (must.length > 0) return clamp(100 * creditOf(must)! + (nice.length > 0 ? 10 * creditOf(nice)! : 0));
    return clamp(100 * (creditOf(nice) ?? 0));
  }
  return clamp(100 * creditOf(items)!);
}

const LEVEL_WORD: Record<EvidenceLevel, string> = { DIRECT: "Direct", TRANSFERABLE: "Transferable", IMPLICIT: "Implied", MISSING: "No sign of" };
/** "Direct: Go, AWS. Transferable: Snowflake (shows BigQuery). Implied: Kafka. No sign of: dbt." */
export function describeItems(items: readonly EvidenceItem[]): string {
  const parts: string[] = [];
  for (const level of ["DIRECT", "TRANSFERABLE", "IMPLICIT", "MISSING"] as const) {
    const of = items.filter((i) => i.level === level);
    if (of.length === 0) continue;
    parts.push(`${LEVEL_WORD[level]}: ${of.slice(0, 6).map((i) => (level === "TRANSFERABLE" && i.candidate_evidence ? `${i.item} (${i.candidate_evidence.replace(/^shows\s+/i, "shows ").slice(0, 70)})` : i.item)).join(", ")}`);
  }
  return `${parts.join(". ")}.`;
}

/** Rule-engine grading of one skill or tool: exact (or alias) = DIRECT, a direct industry equivalent = TRANSFERABLE, else MISSING. */
export function gradeTerm(hay: string, term: string, kind: EvidenceKind): EvidenceItem {
  if (textHasSkill(hay, term)) return { item: term, kind, level: "DIRECT", candidate_evidence: `Shows ${term}` };
  // A named feature of a product ("Snowflake Cortex") is met only by the feature itself: a competing product is no evidence for it.
  const feature = featureGrade(hay, term);
  if (feature === "implicit") return { item: term, kind, level: "IMPLICIT", candidate_evidence: `Shows the platform and mentions ${featureTerm(term)!.feature.join(" ")}, but not ${term} itself` };
  if (feature === "missing") return { item: term, kind, level: "MISSING", candidate_evidence: "" };
  const eq = findEquivalent(hay, term);
  // Another cloud is a comparable platform, not the one the job needs: partial credit only.
  if (eq && isCloudTerm(term)) return { item: term, kind, level: "IMPLICIT", candidate_evidence: `Shows ${eq}, a comparable cloud (not ${term})` };
  if (eq) return { item: term, kind, level: "TRANSFERABLE", candidate_evidence: `Shows ${eq}, a direct equivalent` };
  return { item: term, kind, level: "MISSING", candidate_evidence: "" };
}

/**
 * Skills the JOB TITLE names (for example "Snowflake", "dbt" and "Snowflake Cortex" in "Senior Data Engineer, Snowflake, dbt & Snowflake Cortex") are
 * the pillars of the role. The ones the candidate shows no sign of at all.
 */
export function pillarGaps(jobTitle: string, items: readonly EvidenceItem[]): string[] {
  const title = jobTitle.toLowerCase();
  return items.filter((i) => i.kind === "skill" && i.level === "MISSING" && (textHasSkill(jobTitle, i.item) || title.includes(i.item.toLowerCase().trim()))).map((i) => i.item);
}

/** Rule-engine grading of one target title against the candidate's current role text. null = the role is not stated. */
export function gradeTitle(roleText: string, title: string): EvidenceItem | null {
  const rel = titleRelevance(roleText, [title]);
  if (rel === null) return null;
  const core = title.replace(/\(.*?\)/g, " ").replace(SENIORITY, " ").replace(/\s+/g, " ").trim();
  const roleLow = roleText.toLowerCase();
  // DIRECT needs every word of the title (seniority aside) in the role: "Senior Data Engineer" fits "Lead Data Engineer", "Staff Data Architect" does not.
  const words = core.toLowerCase().split(/[^a-z0-9+#.]+/).filter((w) => w.length >= 2);
  if (words.length > 0 && words.every((w) => roleLow.includes(w))) return { item: title, kind: "title", level: "DIRECT", candidate_evidence: `Current role: ${roleText.slice(0, 80)}` };
  const eq = core ? findEquivalent(roleText, core, TITLE_GROUPS) : null;
  if (eq) return { item: title, kind: "title", level: "TRANSFERABLE", candidate_evidence: `Current role (${roleText.slice(0, 60)}) is a direct equivalent: ${eq}` };
  if (rel >= 40) return { item: title, kind: "title", level: "IMPLICIT", candidate_evidence: `Current role (${roleText.slice(0, 60)}) is partly related` };
  return { item: title, kind: "title", level: "MISSING", candidate_evidence: "" };
}

/** The matched / missing skill lists and the must-have coverage (the mean credit of the must-haves, so an equivalent counts) from graded skills. */
export function skillsInfo(items: readonly EvidenceItem[], mustCount: number, hasText: boolean): { matchedSkills: string[]; missingSkills: string[]; mustHaveCoverage: number } {
  const must = items.filter((i) => i.kind === "skill");
  return {
    matchedSkills: items.filter((i) => i.level !== "MISSING").map((i) => i.item).slice(0, 12),
    missingSkills: must.filter((i) => i.level === "MISSING").map((i) => i.item).slice(0, 12),
    mustHaveCoverage: mustCount === 0 ? 1 : hasText ? Math.round((creditOf(must) ?? 0) * 100) / 100 : 0,
  };
}

export function evaluateCandidate(job: ScoringJob, rubric: RubricData, facts: CandidateFacts): EvaluationResult {
  const get = (key: DimensionKey): RubricDimension => rubric.dimensions.find((d) => d.key === key) ?? { key, label: DIMENSION_LABEL[key], weight: 0, enabled: false, config: {} };
  const text = facts.text;
  const headline = facts.headline ?? ([facts.role, facts.company].filter(Boolean).join(" at ") || "");
  const profileText = [
    headline && `Headline: ${headline}`,
    facts.location && `Location: ${facts.location}`,
    facts.skills.length > 0 && `Skills: ${facts.skills.join(", ")}`,
    facts.expYears !== null && `Experience: ${facts.expYears} years`,
    `Bio: ${text.replace(/\s+/g, " ").slice(0, 6000)}`,
  ].filter(Boolean).join("\n");

  const skillsCfg = get("skills").config;
  const must = skillsCfg.mustHave ?? job.requiredSkills;
  const nice = skillsCfg.nice ?? job.preferredSkills;
  const scoringJob: ScoringJob = { ...job, requiredSkills: must, preferredSkills: nice };
  const heur = scoreCandidate(scoringJob, profileText, { model: "xs-hunt" });
  const hasText = text.replace(/\s+/g, "").length > 80 || facts.skills.length > 0;
  const hay = `${profileText}\n${text}`;
  const coverage = (list: string[]) => (list.length ? list.filter((t) => textHasSkill(hay, t)).length / list.length : null);

  const dims: Record<string, DimensionResult> = {};

  // 1. Technical skills / core competencies: every must-have and nice-to-have is graded DIRECT / TRANSFERABLE / IMPLICIT / MISSING.
  const sk = get("skills");
  let skillItems: EvidenceItem[] = [];
  if (must.length + nice.length === 0) dims.skills = dimension(sk, null, "skipped", "The job lists no skills to compare (not applicable).");
  else if (!hasText) dims.skills = dimension(sk, null, "missing", "The profile shows no skills yet.");
  else {
    skillItems = [...must.map((t) => gradeTerm(hay, t, "skill")), ...nice.map((t) => gradeTerm(hay, t, "nice"))];
    const score = scoreFromItems("skills", skillItems)!;
    dims.skills = { ...dimension(sk, score, score >= 50 ? "confirmed" : "mismatch", describeItems(skillItems), skillItems.filter((i) => i.level !== "MISSING").map((i) => i.candidate_evidence).slice(0, 8)), items: skillItems };
  }

  // 2. Relevant experience & domain expertise: years against the requirement, how well the current role fits the target title(s) (an equivalent
  // title counts), and the industry / domain. A blank requirement (no minimum years, no titles) is simply not part of it.
  const ex = get("experience");
  const minY = ex.config.minYears ?? null;
  const titles = (ex.config.targetTitles ?? []).filter(Boolean);
  const inds = (ex.config.industries ?? []).filter(Boolean);
  // Years count for what they were spent on: with the job's must-have skills mostly missing, nine years are not nine relevant years.
  const mustCredit = skillItems.filter((i) => i.kind === "skill");
  const domainFit = mustCredit.length ? 0.55 + 0.45 * (creditOf(mustCredit) ?? 0) : 1;
  const yearsScore = minY === null || facts.expYears === null ? null : (() => {
    const ratio = facts.expYears / minY;
    const over = ex.config.maxYears && facts.expYears > ex.config.maxYears ? Math.max(70, 100 - (facts.expYears - ex.config.maxYears) * 5) : 100;
    return clamp((ratio >= 1 ? over : 100 * Math.pow(ratio, 1.5)) * domainFit);
  })();
  const roleText = [headline, facts.role].filter(Boolean).join(" ");
  const titleItems = titles.map((t) => gradeTitle(roleText, t)).filter((i): i is EvidenceItem => i !== null);
  // The candidate needs to fit ONE of the target titles, so the best one counts.
  const roleScore = titleItems.length > 0 ? clamp(100 * Math.max(...titleItems.map((i) => EVIDENCE_CREDIT[i.level]))) : null;
  // With no industry listed the rule engine reads the job's own domain; its answer is exactly 50 when the job names none, which means "no information", not "average".
  const domainScore: number | null = !hasText && !headline ? null : inds.length > 0 ? clamp((100 * inds.filter((i) => hasWord(hay, i)).length) / inds.length) : heur.breakdown.industry === 50 ? null : clamp(heur.breakdown.industry);
  if (minY === null && titles.length === 0 && inds.length === 0) dims.experience = dimension(ex, null, "skipped", "The job sets no experience requirement (not applicable).");
  else if (yearsScore === null && roleScore === null && domainScore === null) dims.experience = dimension(ex, null, "missing", "Years of experience, current role and domain are not stated.");
  else {
    // Years 40 %, role relevance 30 %, domain 30 %: only the parts that apply and that the profile can speak to are averaged.
    const parts: Array<[number, number]> = [];
    if (yearsScore !== null) parts.push([0.4, yearsScore]);
    if (roleScore !== null) parts.push([0.3, roleScore]);
    if (domainScore !== null) parts.push([0.3, domainScore]);
    const wsum = parts.reduce((a, [w]) => a + w, 0);
    const score = clamp(parts.reduce((a, [w, v]) => a + w * v, 0) / wsum);
    const best = titleItems.slice().sort((x, y) => EVIDENCE_CREDIT[y.level] - EVIDENCE_CREDIT[x.level])[0];
    const note = [
      yearsScore !== null ? `${facts.expYears} years against ${minY}+ required` : minY === null ? "no minimum years set" : "years not stated",
      best ? (best.level === "DIRECT" ? `current role matches ${best.item}` : best.level === "TRANSFERABLE" ? `current role is a direct equivalent of ${best.item}` : best.level === "IMPLICIT" ? `current role is partly related to ${best.item}` : `current role (${headline || facts.role || "n/a"}) is not related to ${best.item}`) : "role not stated",
      domainScore !== null ? (inds.length ? (domainScore > 0 ? `shows ${inds.filter((i) => hasWord(hay, i)).join(", ")} experience` : `no sign of ${inds.join(", ")}`) : domainScore >= 40 ? "background fits the job's industry" : "little sign of the job's industry") : "domain not shown",
    ].join("; ");
    dims.experience = { ...dimension(ex, score, score >= 60 ? "confirmed" : "mismatch", `${note}.`, [facts.expYears !== null ? `${facts.expYears} years` : "", headline, ...inds.filter((i) => hasWord(hay, i))].filter(Boolean)), items: titleItems, parts: { years: yearsScore, title: roleScore, domain: domainScore } };
  }

  // 2b. Role & responsibility alignment: how much of what this role is responsible for the candidate has already done.
  const rs = get("responsibilities");
  const duties = (rs.config.responsibilities ?? []).filter(Boolean);
  if (duties.length === 0) dims.responsibilities = dimension(rs, null, "skipped", "The job lists no responsibilities to compare (not applicable).");
  else if (!hasText) dims.responsibilities = dimension(rs, null, "missing", "The profile does not describe what the person did day to day (open the full profile or CV).");
  else {
    const allSkills = [...must, ...nice, ...(get("tools").config.tools ?? [])];
    const dutyItems: EvidenceItem[] = duties.map((d) => {
      const r = dutyRatio(hay, d);
      const level = capDutyLevel(r >= DUTY_DIRECT ? "DIRECT" : r >= DUTY_PARTLY ? "IMPLICIT" : "MISSING", d, hay, allSkills);
      return { item: d, kind: "responsibility", level, candidate_evidence: level !== "MISSING" ? "Described in the profile" : "" };
    });
    const base = scoreFromItems("responsibilities", dutyItems)!;
    const score = clamp(roleScore !== null ? 0.8 * base + 0.2 * roleScore : base);
    const shown = dutyItems.filter((i) => i.level !== "MISSING").length;
    dims.responsibilities = { ...dimension(rs, score, score >= 50 ? "confirmed" : "mismatch", `${shown} of ${duties.length} of the role's responsibilities are reflected in the profile${roleScore !== null && roleScore >= 70 ? "; the current role is close to this one" : ""}.`, dutyItems.filter((i) => i.level !== "MISSING").slice(0, 3).map((i) => i.item.slice(0, 110))), items: dutyItems };
  }

  // 3. Project relevance: projects and achievements described, and how many of them touch this job's skills.
  const pr = get("projects");
  const jobSkills = [...must, ...nice, ...(get("tools").config.tools ?? [])];
  const lines = text.split(/\n+|(?<=[.!?])\s+/).map((l) => l.trim()).filter((l) => l.length >= 25 && ACTION.test(l));
  if (!hasText || lines.length === 0) dims.projects = dimension(pr, null, "missing", "No projects or achievements are described yet (open the full profile or CV).");
  else {
    const relevant = jobSkills.length ? lines.filter((l) => jobSkills.some((k) => textHasSkill(l, k))).length / lines.length : null;
    const volume = Math.min(1, lines.length / 3);
    const impact = heur.breakdown.impact / 100;
    const score = clamp(100 * (relevant === null ? 0.5 * volume + 0.5 * impact : 0.5 * relevant + 0.25 * volume + 0.25 * impact));
    dims.projects = dimension(pr, score, score >= 50 ? "confirmed" : "mismatch",
      `${lines.length} project / achievement line${lines.length === 1 ? "" : "s"}${relevant !== null ? `, ${Math.round(relevant * 100)}% touch the job's skills` : ""}${impact >= 0.5 ? ", with measurable results" : ""}.`, lines.slice(0, 2).map((l) => l.slice(0, 120)));
  }

  // 4. Education & certifications: the degree the job asks for and the certifications it names. Only what the job asks for is judged.
  const ed = get("education");
  const req = ed.config.required ?? [];
  const certs = ed.config.certifications ?? [];
  if (req.length === 0 && certs.length === 0) dims.education = dimension(ed, null, "skipped", "The job requires no specific education or certification.");
  else {
    const eduOk = req.length === 0 ? null : !facts.education ? undefined : req.some((r) => low(facts.education).includes(low(r).replace(/\./g, "")) || low(facts.education).replace(/\./g, "").includes(low(r).replace(/\./g, "")));
    const certHit = certs.filter((c) => hasWord(hay, c));
    const certScore = certs.length === 0 ? null : hasText ? clamp((100 * certHit.length) / certs.length) : null;
    const eduScore = eduOk === null || eduOk === undefined ? null : eduOk ? 100 : 30;
    const have = [eduScore, certScore].filter((v): v is number => v !== null);
    if (have.length === 0) dims.education = dimension(ed, null, "missing", req.length ? "Education is not shown." : "Certifications are not shown.");
    else {
      const score = clamp(have.reduce((a, b) => a + b, 0) / have.length);
      const bits = [
        eduScore !== null ? (eduOk ? `education matches ${req.join(" / ")}` : `education (${(facts.education ?? "").slice(0, 60)}) does not show ${req.join(" / ")}`) : req.length ? "education not shown" : "",
        certs.length ? (certHit.length ? `certifications: ${certHit.join(", ")}` : `no sign of ${certs.slice(0, 3).join(", ")}`) : "",
      ].filter(Boolean).join("; ");
      dims.education = dimension(ed, score, score >= 60 ? "confirmed" : "mismatch", `${bits.charAt(0).toUpperCase()}${bits.slice(1)}.`, [facts.education?.slice(0, 100) ?? "", ...certHit].filter(Boolean));
    }
  }

  // 5. Tools, technologies & platforms: each tool is graded; a direct equivalent platform is TRANSFERABLE.
  const tl = get("tools");
  const tools = tl.config.tools ?? [];
  if (tools.length === 0) dims.tools = dimension(tl, null, "skipped", "The job lists no extra tools or platforms (not applicable).");
  else if (!hasText) dims.tools = dimension(tl, null, "missing", "The profile shows no tools yet.");
  else {
    const toolItems = tools.map((t) => gradeTerm(hay, t, "tool"));
    const score = scoreFromItems("tools", toolItems)!;
    dims.tools = { ...dimension(tl, score, score >= 50 ? "confirmed" : "mismatch", describeItems(toolItems), toolItems.filter((i) => i.level !== "MISSING").map((i) => i.candidate_evidence).slice(0, 8)), items: toolItems };
  }

  // 7. Communication, leadership & soft skills. A profile can only hint at these, so they are read from what the person DID (led a team,
  // presented to clients, worked across functions); with no such sign the factor is "missing" and is counted as neutral, not as zero (see finish).
  const so = get("softskills");
  const wanted4 = (so.config.softSkills ?? []).filter((x) => SOFT_CUES[x]);
  const asked = wanted4.length > 0 ? wanted4 : Object.keys(SOFT_CUES);
  if (!hasText) dims.softskills = dimension(so, null, "missing", "Soft skills cannot be read from this profile yet.");
  else {
    const shown = asked.filter((k) => SOFT_CUES[k]!.test(hay));
    const allShown = Object.keys(SOFT_CUES).filter((k) => SOFT_CUES[k]!.test(hay));
    if (allShown.length === 0) dims.softskills = dimension(so, null, "missing", "Nothing in the profile shows communication or leadership: count it as neutral and check it in the interview.");
    else {
      // The job asked for some: judge those. The job asked for none: any sign is a good sign, and three signs is full marks.
      // Wording like "collaboration" or "stakeholder management" is cheap to write: one sign is half marks, and full marks need every sign (capped at 90).
      const score = wanted4.length > 0 ? clamp(25 + (65 * shown.length) / wanted4.length) : clamp(Math.min(90, 35 + 15 * allShown.length));
      dims.softskills = dimension(so, score, score >= 50 ? "confirmed" : "mismatch", `Signs of ${(wanted4.length > 0 ? shown : allShown).join(", ") || "none of what the job asks for"}${wanted4.length > 0 && shown.length < wanted4.length ? `; not shown: ${wanted4.filter((k) => !shown.includes(k)).join(", ")}` : ""}.`, []);
    }
  }

  // Optional fit flags (weight 0 unless the recruiter gives them one): compensation, notice period, location.
  const co = get("compensation");
  const max = co.config.maxLpa ?? null;
  if (max === null) dims.compensation = dimension(co, null, "skipped", "No compensation budget is set for this job.");
  else if (facts.expectedCtcLpa === null && facts.currentCtcLpa === null) dims.compensation = dimension(co, null, "missing", "Current and expected CTC are not stated.");
  else if (facts.expectedCtcLpa !== null) {
    const over = facts.expectedCtcLpa / max;
    const score = over <= 1 ? 100 : over <= 1.2 ? 60 : 20;
    dims.compensation = dimension(co, score, score >= 60 ? "confirmed" : "mismatch", `Expects ${facts.expectedCtcLpa} LPA against a ${max} LPA budget.`, [`${facts.expectedCtcLpa} LPA expected`]);
  } else {
    const cur = facts.currentCtcLpa!;
    const score = cur <= max ? 85 : cur <= max * 1.25 ? 60 : 40;
    dims.compensation = dimension(co, score, score >= 55 ? "confirmed" : "mismatch", `Current CTC ${cur} LPA${cur > max ? " is above the budget" : ""} (expected CTC not stated) against a ${max} LPA budget.`, [`${cur} LPA current`]);
  }
  const av = get("availability");
  const maxNotice = av.config.maxNoticeDays ?? null;
  if (maxNotice === null) dims.availability = dimension(av, null, "skipped", "No notice-period limit is set.");
  else if (facts.noticeDays === null) dims.availability = dimension(av, null, "missing", "Notice period is not stated.");
  else {
    const score = facts.noticeDays <= maxNotice ? 100 : facts.noticeDays <= maxNotice + 30 ? 60 : 25;
    dims.availability = dimension(av, score, score >= 60 ? "confirmed" : "mismatch", `${facts.noticeDays === 0 ? "Immediate" : `${facts.noticeDays} days`} notice against a ${maxNotice}-day limit.`, [`${facts.noticeDays} days notice`]);
  }
  const lo = get("location");
  const wanted = lo.config.locations ?? [];
  const where = [facts.location, facts.prefLocations].filter(Boolean).join(", ");
  if (wanted.length === 0) dims.location = dimension(lo, null, "skipped", "The job names no location.");
  else if (!where) dims.location = dimension(lo, null, "missing", "Location is not stated.");
  else if (locationMatches(where, wanted)) dims.location = dimension(lo, 100, "confirmed", `Based in or open to ${wanted.join(" / ")}.`, [where]);
  else if (lo.config.remote) dims.location = dimension(lo, 85, "confirmed", "Elsewhere, but the role allows remote work.", [where]);
  else dims.location = dimension(lo, 25, "mismatch", `Located in ${where}; the job is in ${wanted.join(" / ")}.`, [where]);

  // Custom criteria
  rubric.custom.forEach((c: CustomCriterion, index) => {
    const base: RubricDimension = { key: "skills", label: c.name, weight: c.weight, enabled: true, config: {} };
    if (!hasText) {
      dims[`custom_${index}`] = dimension(base, null, "missing", `No information to check "${c.name}".`);
    } else {
      const hits = c.keywords.filter((k) => low(text).includes(low(k)));
      const score = clamp((100 * hits.length) / c.keywords.length);
      dims[`custom_${index}`] = dimension(base, score, hits.length > 0 ? "confirmed" : "mismatch", hits.length ? `Shows ${hits.join(", ")}.` : `No evidence of ${c.keywords.join(", ")}.`, hits);
    }
  });

  const mustItems = skillItems.filter((i) => i.kind === "skill");
  const info = skillsInfo(skillItems, must.length, hasText);
  void mustItems;
  return finish(dims, rubric, { ...info, mustCount: must.length, pillarGaps: pillarGaps(job.title, skillItems) });
}

const hasWord = (haystack: string, term: string) => new RegExp(`(?<![a-z0-9])${term.trim().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`, "i").test(haystack);

/**
 * Turns per-dimension results into the total, tier and notes. ONE place, used by the rule engine and the AI judge, so a score means the
 * same thing whichever produced it:
 *   total = sum(weight x score) / sum(weight) over every SCORED factor the rubric applies; a factor with no evidence earns 0.
 * (Factors the rubric has nothing to compare, "skipped", are left out of both sides.)
 */
export function finish(
  dims: Record<string, DimensionResult>,
  rubric: RubricData,
  info: { matchedSkills: string[]; missingSkills: string[]; mustHaveCoverage: number; mustCount: number; holistic?: { score: number | null; summary: string }; rubricShare?: number; /** Skills named in the job title with no sign at all in the profile. */ pillarGaps?: string[] },
): EvaluationResult {
  // Not applicable ("skipped") factors and flags (weight 0) are left out of BOTH sides, so the weights of the remaining factors are scaled to fill
  // 100 % (a blank requirement in the job never costs a candidate anything). A factor that applies but that the profile cannot prove earns 0.
  const active = Object.values(dims).filter((d) => d.weight > 0 && d.status !== "skipped");
  const known = active.filter((d) => d.score !== null);
  const knownWeight = known.reduce((s, d) => s + d.weight, 0);
  const totalWeight = active.reduce((s, d) => s + d.weight, 0);
  // Soft skills are the one factor a profile can rarely show. With no sign either way it counts as NEUTRAL (half marks), not as zero, and not as
  // evidence: it adds to the score but not to the evidence coverage, so it can neither sink nor lift a candidate by more than a couple of points.
  const soft = dims.softskills;
  const neutralWeight = soft && soft.score === null && soft.status === "missing" && soft.weight > 0 ? soft.weight : 0;
  const rubricRaw = totalWeight > 0 ? (known.reduce((s, d) => s + d.weight * (d.score ?? 0), 0) + neutralWeight * NEUTRAL_SOFT) / totalWeight : 0;
  const rubricScore = clamp(rubricRaw);

  // Hybrid: the rubric share (default 75 %) + the rest from the AI's top-down "senior hiring manager" score. Without one (rule engine, older records) the rubric score stands alone.
  const holistic = info.holistic?.score ?? null;
  let total = holistic === null ? rubricRaw : (info.rubricShare ?? RUBRIC_SHARE) * rubricRaw + (1 - (info.rubricShare ?? RUBRIC_SHARE)) * holistic;
  // Quality gate: without half of the must-have skills (an equivalent counts) a candidate cannot look strong, whatever the holistic view says.
  if (info.mustCount > 0 && info.mustHaveCoverage < 0.5 && dims.skills?.status !== "missing") total = Math.min(total, info.mustHaveCoverage === 0 ? 45 : 70);
  // Pillar gate: a skill the JOB TITLE names (Snowflake, dbt, Snowflake Cortex ...) is what the role is about. With none of it shown the candidate is a
  // partial match at best, however well the generic factors (years, soft skills, general responsibilities) score. Two missing pillars: a weak match.
  const pillars = info.pillarGaps ?? [];
  if (pillars.length) total = Math.min(total, pillars.length >= 2 ? 48 : 58);
  total = clamp(total);

  for (const d of Object.values(dims)) d.effectiveWeight = d.weight > 0 && d.status !== "skipped" && totalWeight > 0 ? Math.round((d.weight / totalWeight) * 1000) / 10 : null;

  const evidenceCoverage = totalWeight > 0 ? Math.round((knownWeight / totalWeight) * 100) / 100 : 0;
  const band = total >= STRONG_AT ? "strong" : total >= POTENTIAL_AT ? "potential" : "weak";
  const tier: Tier = evidenceCoverage < NEEDS_INFO_BELOW ? "needs_info" : evidenceCoverage < PROVISIONAL_BELOW ? "provisional" : band;

  const entries = Object.entries(dims);
  const label = (key: string) => (key.startsWith("custom_") ? rubric.custom[Number(key.slice(7))]?.name ?? key : DIMENSION_LABEL[key as DimensionKey] ?? key);
  const flag = (d: DimensionResult) => (d.weight === 0 ? " (flag only, not scored)" : "");
  return {
    total,
    rubricScore,
    holisticScore: holistic,
    recruiterSummary: info.holistic?.summary ?? "",
    band,
    tier,
    evidenceCoverage,
    dimensions: dims,
    strengths: entries.filter(([, d]) => d.status === "confirmed" && (d.score ?? 0) >= 75 && d.weight > 0).map(([k, d]) => `${label(k)}: ${d.note}`).slice(0, 5),
    concerns: [...(pillars.length ? [`No sign of ${pillars.slice(0, 4).join(", ")}, named in the job title: capped below Strong Match`] : []), ...entries.filter(([, d]) => d.status === "mismatch").map(([k, d]) => `${label(k)}: ${d.note}${flag(d)}`)].slice(0, 5),
    missingInfo: entries.filter(([k, d]) => d.status === "missing" && d.weight > 0 && k !== "softskills").map(([k]) => label(k)),
    matchedSkills: info.matchedSkills,
    missingSkills: info.missingSkills,
    mustHaveCoverage: info.mustHaveCoverage,
  };
}
