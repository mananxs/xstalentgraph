import type { JobDetails } from "@/server/repositories/jobRepository";

/**
 * THE standard rubric of XS-Hunt: seven SCORED factors with FIXED weights that add up to 100, then three "fit flags" (compensation, notice
 * period, location) that are shown on every candidate but never score. Nobody can change the weights, switch a factor off or add a criterion:
 * the weights are applied again from this file whenever a rubric is saved or loaded, so every candidate of every job is judged the same way.
 * What IS flexible is the TARGET of each factor, which is read from the job description (the skills, years, responsibilities, tools,
 * certifications ... this job asks for), so the same standard fits an MDM consultant, an accountant or a React developer.
 *
 *   Technical skills / core competencies         30
 *   Relevant experience & domain expertise       20
 *   Role & responsibility alignment              15
 *   Project experience & practical exposure      15
 *   Education & certifications                    5
 *   Tools, technologies & platforms              10
 *   Communication, leadership & soft skills       5
 */
export const SCORED_KEYS = ["skills", "experience", "responsibilities", "projects", "education", "tools", "softskills"] as const;
export const FLAG_KEYS = ["compensation", "availability", "location"] as const;
export const DIMENSION_KEYS = [...SCORED_KEYS, ...FLAG_KEYS] as const;
export type DimensionKey = (typeof DIMENSION_KEYS)[number];

export const DIMENSION_LABEL: Record<DimensionKey, string> = {
  skills: "Technical skills / core competencies",
  experience: "Relevant experience & domain expertise",
  responsibilities: "Role & responsibility alignment",
  projects: "Project experience & practical exposure",
  education: "Education & certifications",
  tools: "Tools, technologies & platforms",
  softskills: "Communication, leadership & soft skills",
  compensation: "Compensation fit",
  availability: "Availability (notice period)",
  location: "Location fit",
};

/** The fixed weights. They add up to 100. The flags weigh 0. */
export const STANDARD_WEIGHTS: Readonly<Record<DimensionKey, number>> = Object.freeze({
  skills: 30, experience: 20, responsibilities: 15, projects: 15, education: 5, tools: 10, softskills: 5, compensation: 0, availability: 0, location: 0,
});
/** Same thing under its old name. */
export const DEFAULT_WEIGHTS = STANDARD_WEIGHTS;
/** Dimensions that count towards the score. The others are shown as flags only. */
export const SCORED_BY_DEFAULT: ReadonlySet<DimensionKey> = new Set(SCORED_KEYS);
export const TOTAL_WEIGHT = SCORED_KEYS.reduce((sum, key) => sum + STANDARD_WEIGHTS[key], 0);

/** Keys of earlier rubric formats. A rubric that still has one of them is upgraded to the standard one. */
export const LEGACY_KEYS = ["career", "keywords", "domain"] as const;

export interface RubricDimension {
  key: DimensionKey;
  label: string;
  /** Always the standard weight (see STANDARD_WEIGHTS). Kept in the stored data so older readers keep working; it cannot be changed. */
  weight: number;
  /** Always true for the seven scored factors, false for the flags. */
  enabled: boolean;
  config: {
    mustHave?: string[];
    nice?: string[];
    minYears?: number | null;
    maxYears?: number | null;
    minLpa?: number | null;
    maxLpa?: number | null;
    maxNoticeDays?: number | null;
    locations?: string[];
    remote?: boolean;
    /** Degrees the job asks for (education). */
    required?: string[];
    /** Certifications the job asks for (education). */
    certifications?: string[];
    targetTitles?: string[];
    /** Industries / domains the job is in (experience). Empty = the job's own industry is used. */
    industries?: string[];
    /** Tools, technologies and platforms the job asks for (beyond the must-have skills). */
    tools?: string[];
    /** What the role is responsible for, one short line each, read from the JD (role & responsibility alignment). */
    responsibilities?: string[];
    /** Soft skills the JD names: any of "leadership", "communication", "stakeholder management", "collaboration" (soft skills). */
    softSkills?: string[];
    /** Legacy, ignored. */
    keywords?: string[];
  };
}

/** Kept only so stored rubrics of older versions still load. Custom criteria are no longer used or accepted. */
export interface CustomCriterion {
  name: string;
  weight: number;
  description?: string;
  keywords: string[];
}

export interface RubricData {
  dimensions: RubricDimension[];
  custom: CustomCriterion[];
}

const EDUCATION_WORDS: Array<[RegExp, string]> = [
  [/\bb\.?\s?tech\b|bachelor of technology/i, "B.Tech"],
  [/\bb\.?\s?e\b|bachelor of engineering/i, "B.E"],
  [/\bm\.?\s?tech\b|master of technology/i, "M.Tech"],
  [/\bmca\b/i, "MCA"],
  [/\bmba\b/i, "MBA"],
  [/\bb\.?\s?sc\b/i, "B.Sc"],
  [/\bbca\b/i, "BCA"],
];

const NUM = "(\\d{1,3}(?:\\.\\d+)?)";
const UNIT = "(?:lpa|lacs?|lakhs?|lakh\\s*p\\.?a\\.?|l\\.?p\\.?a\\.?)\\b";
const SEP = "\\s*(?:-|\u2013|\u2014|to|upto|up to)\\s*";
/** "12-15 LPA", "12 – 15 lakhs", "12 to 15 Lacs", "₹12L - ₹15L" (a range with a salary unit is unambiguous: "5-8 years" has none). */
const RANGE = new RegExp(`(?:₹|rs\\.?|inr)?\\s*${NUM}\\s*(?:l\\b|${UNIT})?${SEP}(?:₹|rs\\.?|inr)?\\s*${NUM}\\s*(?:l\\b|${UNIT})`, "i");
const CAP = new RegExp(`(?:up to|upto|budget|ctc|max(?:imum)?|salary|compensation|package|offer)[^\\d\\n]{0,25}(?:₹|rs\\.?|inr)?\\s*${NUM}\\s*(?:l\\b|${UNIT})`, "i");

/** The salary budget the JD states, in LPA: a bracket (min and max) or a single cap. null when it states none. Never invents one. */
export function readBudget(text: string): { minLpa: number | null; maxLpa: number | null } {
  const r = RANGE.exec(text);
  if (r) {
    const lo = Number(r[1]);
    const hi = Number(r[2]);
    if (hi >= lo && hi > 0 && hi < 500) return { minLpa: lo, maxLpa: hi };
  }
  const c = CAP.exec(text);
  const v = c ? Number(c[1]) : NaN;
  return Number.isFinite(v) && v > 0 && v < 500 ? { minLpa: null, maxLpa: v } : { minLpa: null, maxLpa: null };
}

/** Reads budget / notice / education requirements out of the JD text when it states them. Never invents any. */
export function readJdConstraints(text: string): { minLpa: number | null; maxLpa: number | null; maxNoticeDays: number | null; education: string[] } {
  const budget = readBudget(text);
  const notice = /notice(?: period)?[^\d]{0,20}(\d{1,3})\s*days?/i.exec(text) ?? /(immediate)\s*joiner/i.exec(text);
  return {
    minLpa: budget.minLpa,
    maxLpa: budget.maxLpa,
    maxNoticeDays: notice ? (notice[1] === "immediate" || /immediate/i.test(notice[1] ?? "") ? 15 : Number(notice[1])) : null,
    education: EDUCATION_WORDS.filter(([re]) => re.test(text)).map(([, name]) => name),
  };
}

const CERT_PATTERNS: RegExp[] = [
  /\b(PMP|PRINCE2|CISSP|CISA|CISM|CEH|CPA|CFA|FRM|ACCA|CMA|ITIL(?:\s*v?\d)?|CSM|CSPO|SAFe(?:\s*Agilist)?|Six Sigma(?:\s+(?:Green|Black) Belt)?|CKA|CKAD|CKS|TOGAF|CCNA|CCNP|OCP|SHRM-?\w*|PHR|SPHR)\b/g,
  /\b((?:AWS|Azure|Google Cloud|GCP|Salesforce|SAP|Oracle|Informatica|Snowflake|Databricks|Microsoft)\s+(?:Certified\s+)?[A-Z][\w -]{2,40}?)\s+(?:certif\w+)/g,
  /\bcertified\s+([A-Z][\w +/-]{2,40})/g,
];

/** Certifications the JD names (a short, conservative list: only well-known credentials or an explicit "<name> certified"). */
export function readCertifications(text: string): string[] {
  const found: string[] = [];
  for (const re of CERT_PATTERNS) for (const m of text.matchAll(re)) found.push((m[1] ?? m[0]).replace(/\s+/g, " ").trim());
  return [...new Set(found.filter((c) => c.length >= 3 && c.length <= 50))].slice(0, 10);
}

const ACTION_START = /^(?:to\s+)?(?:lead|manage|own|drive|design|develop|build|implement|deliver|define|create|maintain|support|coordinate|collaborate|work|partner|ensure|analy[sz]e|review|monitor|prepare|plan|execute|govern|migrate|integrate|configure|administer|optimi[sz]e|mentor|train|report|resolve|document|identify|establish|evaluate|oversee|handle|perform|conduct|provide|guide|engage|communicate|present|negotiate|source|screen|recruit|close|sell|prospect|audit|reconcile|forecast|test|deploy|automate|troubleshoot|translate|facilitate)\b/i;
const RESP_HEADING = /^(?:key\s+|main\s+|core\s+)?(?:responsibilit(?:y|ies)|duties|what you(?:'|’)?ll do|what you will do|role (?:and|&) responsibilit(?:y|ies)|the role|day[- ]to[- ]day|your role|job duties|accountabilit(?:y|ies))\s*:?\s*$/i;
const END_HEADING = /^(?:requirements?|qualifications?|required skills?|key skills?|skills|preferred|nice to have|good to have|benefits|about (?:us|the company)|who you are|what we offer|education|eligibility|perks|experience)\s*:?\s*$/i;

/** What the role is responsible for: the lines under a "Responsibilities" style heading, else the sentences that start with a duty verb. */
export function readResponsibilities(text: string): string[] {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/^[\s*\u2022\u00b7\-\u2013\u2014>\d.)]+/, "").trim());
  const out: string[] = [];
  let inside = false;
  for (const line of lines) {
    if (!line) continue;
    if (RESP_HEADING.test(line)) { inside = true; continue; }
    if (inside && END_HEADING.test(line)) { inside = false; continue; }
    if (inside && line.length >= 12 && line.length <= 220 && !/:$/.test(line)) out.push(line);
  }
  if (out.length === 0) {
    for (const sentence of text.split(/\n+|(?<=[.!?])\s+/).map((l) => l.replace(/^[\s*\u2022\-\u2013]+/, "").trim())) {
      if (sentence.length >= 20 && sentence.length <= 220 && ACTION_START.test(sentence)) out.push(sentence);
    }
  }
  return [...new Set(out.map((l) => l.replace(/\.$/, "")))].slice(0, 10);
}

const SOFT_JD: Array<[string, RegExp]> = [
  ["leadership", /\b(lead(?:ership|ing)?|mentor\w*|manage[sd]?\s+(?:a\s+)?team|team lead|people management|coach\w*|supervis\w+|ownership)\b/i],
  ["communication", /\b(communicat\w+|presentation\w*|present(?:ing)?\s+to|written and verbal|verbal|articulate|storytelling|documentation|training)\b/i],
  ["stakeholder management", /\b(stakeholders?|client[- ]facing|customer[- ]facing|business partners?|executive|senior management|account management)\b/i],
  ["collaboration", /\b(collaborat\w+|cross[- ]functional|team player|work(?:ing)? closely|partner(?:ing)? with)\b/i],
];

/** Soft skills the JD itself asks for. Empty when it names none (then all four are looked for, with a lower bar). */
export function readSoftSkills(text: string): string[] {
  return SOFT_JD.filter(([, re]) => re.test(text)).map(([name]) => name);
}

/** Industry words a JD states outright ("in the retail industry", "banking domain"). Conservative: empty when unsure. */
export function readIndustries(text: string): string[] {
  const found: string[] = [];
  for (const m of text.matchAll(/\b(?:in|within|across)\s+(?:the\s+)?([a-z][a-z &/-]{3,30}?)\s+(?:industry|sector|domain|vertical)\b/gi)) found.push(m[1]!.trim());
  for (const m of text.matchAll(/\b(banking|fintech|insurance|healthcare|pharma(?:ceutical)?s?|retail|e-?commerce|telecom|manufacturing|logistics|automotive|energy|oil (?:and|&) gas|real estate|edtech|media|aviation|fmcg|consumer goods)\b/gi)) found.push(m[1]!.trim());
  return [...new Set(found.map((f) => f.toLowerCase()).filter((f) => !/^(the|a|an|our|this|that)$/.test(f)))].slice(0, 6);
}

/** The first rubric of a job: the standard factors, each with its target filled from what the JD says. */
export function defaultRubric(job: JobDetails & { rawText?: string | null }): RubricData {
  const text = `${job.title}\n${job.description}\n${job.rawText ?? ""}`;
  const c = readJdConstraints(text);
  const years = job.experienceYears && job.experienceYears > 0 ? job.experienceYears : null;
  const must = [...new Set([...job.requiredSkills, ...job.languages])];
  const lower = new Set(must.map((m) => m.toLowerCase()));
  const tools = [...new Set([...job.technologies, ...job.handsOn, ...job.preferredSkills].map((t) => t.trim()).filter((t) => t && !lower.has(t.toLowerCase())))].slice(0, 20);
  const config: Record<DimensionKey, RubricDimension["config"]> = {
    skills: { mustHave: must, nice: job.preferredSkills },
    experience: { minYears: years, maxYears: years ? years + 5 : null, targetTitles: [job.title], industries: readIndustries(text) },
    responsibilities: { responsibilities: readResponsibilities(`${job.description}\n${job.rawText ?? ""}`) },
    projects: {},
    education: { required: c.education, certifications: readCertifications(text) },
    tools: { tools },
    softskills: { softSkills: readSoftSkills(text) },
    compensation: { minLpa: job.budgetMinLpa ?? c.minLpa, maxLpa: job.budgetMaxLpa ?? c.maxLpa },
    availability: { maxNoticeDays: c.maxNoticeDays ?? 60 },
    location: { locations: job.locations, remote: job.remoteAllowed },
  };
  return {
    dimensions: DIMENSION_KEYS.map((key) => ({ key, label: DIMENSION_LABEL[key], weight: STANDARD_WEIGHTS[key], enabled: SCORED_BY_DEFAULT.has(key), config: config[key] })),
    custom: [],
  };
}

/**
 * True when a stored rubric is not the current standard: an older format (has "career", "keywords" or "domain", or lacks "responsibilities"
 * / "softskills"), OR any weight, switch or custom criterion differs from the fixed standard. Such a rubric is replaced on load.
 */
export const isLegacyRubric = (data: RubricData): boolean => {
  if (!Array.isArray(data.dimensions)) return true;
  if (data.dimensions.some((d) => (LEGACY_KEYS as readonly string[]).includes(d.key))) return true;
  if (DIMENSION_KEYS.some((key) => !data.dimensions.some((d) => d.key === key))) return true;
  if (Array.isArray(data.custom) && data.custom.length > 0) return true;
  return data.dimensions.some((d) => d.weight !== STANDARD_WEIGHTS[d.key] || d.enabled !== SCORED_BY_DEFAULT.has(d.key));
};

/**
 * Upgrades a stored rubric to the standard one: the fixed weights are applied, and everything the recruiter had set as a TARGET (must-have
 * skills, years, titles, location, budget, notice, education, tools, industries) is carried over. Custom criteria and edited weights are dropped.
 */
export function upgradeRubric(old: RubricData, job: JobDetails & { rawText?: string | null }): RubricData {
  const fresh = defaultRubric(job);
  const was = new Map((Array.isArray(old.dimensions) ? old.dimensions : []).map((d) => [d.key as string, d]));
  const career = was.get("career");
  const dimensions = fresh.dimensions.map((d) => {
    const prev = was.get(d.key);
    const config = { ...d.config };
    if (prev?.config) {
      const { keywords: _legacy, ...kept } = prev.config;
      void _legacy;
      for (const [k, v] of Object.entries(kept)) if (v !== undefined && !(Array.isArray(v) && v.length === 0)) (config as Record<string, unknown>)[k] = v;
    }
    if (d.key === "experience") {
      const industries = was.get("domain")?.config.industries ?? career?.config.industries;
      if (industries?.length) config.industries = industries;
      if (career?.config.targetTitles?.length) config.targetTitles = career.config.targetTitles;
    }
    return { ...d, config };
  });
  return { dimensions, custom: [] };
}

/**
 * Validates and cleans a rubric coming from the browser. The TARGETS (skills, years, titles, locations, budget ...) are accepted and cleaned;
 * the weights, the on/off switches and custom criteria are NOT: the fixed standard is always applied, whatever was sent.
 */
export function sanitizeRubric(input: unknown, fallback: RubricData): RubricData {
  const raw = (input ?? {}) as Partial<RubricData>;
  const byKey = new Map((Array.isArray(raw.dimensions) ? raw.dimensions : []).map((d) => [d?.key, d]));
  const list = (value: unknown, fb: string[] = [], len = 200) => (Array.isArray(value) ? value.map(String).map((s) => s.trim().slice(0, len)).filter(Boolean).slice(0, 40) : fb);
  const optNum = (value: unknown, fb: number | null | undefined) => (value === null ? null : typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : (fb ?? null));
  const dimensions = DIMENSION_KEYS.map((key) => {
    const base = fallback.dimensions.find((d) => d.key === key) ?? { key, label: DIMENSION_LABEL[key], weight: STANDARD_WEIGHTS[key], enabled: SCORED_BY_DEFAULT.has(key), config: {} };
    const d = byKey.get(key);
    const c = (d?.config ?? {}) as RubricDimension["config"];
    const config: RubricDimension["config"] = { ...base.config };
    delete config.keywords;
    if ("mustHave" in c) config.mustHave = list(c.mustHave, base.config.mustHave);
    if ("nice" in c) config.nice = list(c.nice, base.config.nice);
    if ("minYears" in c) config.minYears = optNum(c.minYears, base.config.minYears);
    if ("maxYears" in c) config.maxYears = optNum(c.maxYears, base.config.maxYears);
    if ("minLpa" in c) config.minLpa = optNum(c.minLpa, base.config.minLpa);
    if ("maxLpa" in c) config.maxLpa = optNum(c.maxLpa, base.config.maxLpa);
    if ("maxNoticeDays" in c) config.maxNoticeDays = optNum(c.maxNoticeDays, base.config.maxNoticeDays);
    if ("locations" in c) config.locations = list(c.locations, base.config.locations);
    if ("remote" in c) config.remote = Boolean(c.remote);
    if ("required" in c) config.required = list(c.required, base.config.required);
    if ("certifications" in c) config.certifications = list(c.certifications, base.config.certifications);
    if ("targetTitles" in c) config.targetTitles = list(c.targetTitles, base.config.targetTitles);
    if ("industries" in c) config.industries = list(c.industries, base.config.industries);
    if ("tools" in c) config.tools = list(c.tools, base.config.tools);
    if ("responsibilities" in c) config.responsibilities = list(c.responsibilities, base.config.responsibilities, 220);
    if ("softSkills" in c) config.softSkills = list(c.softSkills, base.config.softSkills, 40);
    return { key, label: DIMENSION_LABEL[key], weight: STANDARD_WEIGHTS[key], enabled: SCORED_BY_DEFAULT.has(key), config };
  });
  return { dimensions, custom: [] };
}
