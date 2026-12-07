/**
 * Shine Recruiter: pure helpers (no DOM, no chrome.*), so they are unit-tested against the real saved pages.
 *
 * A Shine results page carries its candidates as structured data (<script id="srp-context" type="application/json">). Reading THAT is more
 * reliable than scraping text, and nothing here ever touches contact details: Shine's page data also holds each candidate's phone number, but
 * only the whitelisted career facts below are taken from it. The number is revealed on Shine's own "View +91…" button, never by this extension.
 */

export interface ShineParsed {
  fullName: string;
  currentRole: string;
  currentCompany: string;
  headline: string;
  skills: string[];
  expYears: number;
  currentCtcLpa: number;
  expectedCtcLpa: number;
  location: string;
  noticePeriod: string;
  noticeDays: number;
  education: string;
  previous: string;
  prefLocations: string;
}

export interface ShineCard {
  position: number;
  rawText: string;
  profileUrl: string | null;
  cardKey: string;
  source: "shine";
  /** Shine's own 24-character candidate id (stable across searches). */
  externalId: string;
  parsed: ShineParsed;
}

type Raw = Record<string, unknown>;
const str = (v: unknown, max = 300): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** "15 Yrs 0 Month" / "7 Yrs 8 Month" -> 15 / 7.67; -1 when unreadable. */
export function shineExperience(text: string): number {
  const m = /(\d{1,2})\s*Yrs?(?:\s*(\d{1,2})\s*Months?)?/i.exec(text);
  return m ? Math.round((Number(m[1]) + (m[2] ? Number(m[2]) / 12 : 0)) * 10) / 10 : -1;
}

/** "Rs. 56-60 Lacs" -> 58 (the middle of a range), "Rs. 9 Lacs" -> 9, "Rs. 0" -> -1 (not disclosed). */
export function shineSalaryLpa(text: string): number {
  const range = /(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*Lacs?/i.exec(text);
  if (range) return (Number(range[1]) + Number(range[2])) / 2;
  const one = /(\d+(?:\.\d+)?)\s*Lacs?/i.exec(text);
  if (one) return Number(one[1]);
  const crore = /(\d+(?:\.\d+)?)\s*Crores?/i.exec(text);
  return crore ? Number(crore[1]) * 100 : -1;
}

interface Job { jt?: string; c?: string }
function jobs(v: unknown): Array<{ role: string; company: string }> {
  let list: unknown = v;
  if (typeof v === "string") {
    try {
      list = JSON.parse(v);
    } catch {
      list = [];
    }
  }
  return (Array.isArray(list) ? (list as Job[]) : []).map((j) => ({ role: str(j?.jt, 200), company: str(j?.c, 200) })).filter((j) => j.role || j.company);
}

const cleanInstitute = (s: string) => s.replace(/^[^A-Za-z0-9]+/, "").trim();

/** One candidate of the page data -> the card the platform stores. Returns null for an entry without a usable id or name. */
export function shineCardFromRaw(c: Raw, position: number, profileUrl: string | null): ShineCard | null {
  const id = str(c.id, 64);
  const name = str(c.name, 200);
  if (!/^[0-9A-Za-z]{5,40}$/.test(id) || !name) return null;
  const list = jobs(c.designation);
  const cur = list[0];
  const prev = list[1];
  const skillObjs = (Array.isArray(c.skills) ? (c.skills as Array<{ name?: unknown; exp?: unknown }>) : []).map((s) => ({ name: str(s?.name, 60), exp: Number(s?.exp) })).filter((s) => s.name);
  const skills = skillObjs.map((s) => s.name).slice(0, 60);
  const skillText = skillObjs.slice(0, 40).map((s) => (s.exp > 0 ? `${s.name} (${s.exp}Y)` : s.name)).join(" | ");
  const edu = (Array.isArray(c.education) ? (c.education as Array<Record<string, unknown>>) : [])
    .map((e) => [str(e.degree, 80), str(e.specialization, 80) && `(${str(e.specialization, 80)})`, cleanInstitute(str(e.institute, 120)), Number(e.yop) > 1900 ? String(e.yop) : ""].filter(Boolean).join(" | "))
    .filter(Boolean)
    .slice(0, 3)
    .join("; ");
  const exp = shineExperience(str(c.experience, 40));
  const ctc = shineSalaryLpa(str(c.salary, 60));
  const immediate = c.immediate_joiner === true;
  const location = str(c.location, 120);
  const pref = str(c.preferred_location, 200);
  const role = cur?.role ?? "";
  const company = cur?.company ?? "";
  const parsed: ShineParsed = {
    fullName: name,
    currentRole: role,
    currentCompany: company,
    headline: [role, company].filter(Boolean).join(" at "),
    skills,
    expYears: exp,
    currentCtcLpa: ctc,
    expectedCtcLpa: -1,
    location,
    noticePeriod: immediate ? "Immediate joiner" : "",
    noticeDays: immediate ? 0 : -1,
    education: edu,
    previous: prev ? [prev.role, prev.company].filter(Boolean).join(" at ") : "",
    prefLocations: pref,
  };
  const rawText = [
    name,
    [str(c.experience, 40), str(c.salary, 60) && ctc >= 0 ? str(c.salary, 60) : "", location].filter(Boolean).join(" | "),
    role && `Current: ${role}${company ? ` at ${company}` : ""}`,
    parsed.previous && `Previous: ${parsed.previous}`,
    edu && `Education: ${edu}`,
    pref && `Pref. Location: ${pref}`,
    skillText && `Key skills: ${skillText}`,
    immediate && "Notice period: Immediate joiner",
    c.open_to_contractual === true && "Open to contractual",
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 2500);
  return { position, rawText, profileUrl, cardKey: `shine_${id}`, source: "shine", externalId: id, parsed };
}

/**
 * A candidate link as stored: Shine's own link minus the highlight list (`hiq`, every search keyword again), which can make it very long and
 * is useless for opening the profile. The encrypted token, search ids and candidate id stay.
 */
export function cleanShineLink(url: string): string {
  try {
    const u = new URL(url);
    u.searchParams.delete("hiq");
    return u.toString();
  } catch {
    return url;
  }
}

export interface ShinePageData {
  /** The keywords Shine says this result page was searched with (page data "search_any_all"): what the search REALLY used. */
  searchTerms: string[];
  cards: ShineCard[];
  candidateCount: number;
  currentPage: number;
  totalPages: number;
  resultsPerPage: number;
}

/**
 * Reads the page data JSON text. `links` maps a candidate id to the link of its name on the page (the profile link of this very search).
 * Only whitelisted fields are copied: phone numbers, the CSRF token and every other field are dropped here.
 */
export function readShineContext(jsonText: string, links: Record<string, string> = {}): ShinePageData | null {
  let d: Raw;
  try {
    d = JSON.parse(jsonText) as Raw;
  } catch {
    return null;
  }
  const list = Array.isArray(d.candidates) ? (d.candidates as Raw[]) : [];
  const cards = list.map((c, i) => shineCardFromRaw(c, i, links[str(c.id, 64)] ? cleanShineLink(links[str(c.id, 64)]!) : null)).filter((x): x is ShineCard => x !== null);
  const n = (v: unknown, fallback: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fallback);
  const searchTerms = typeof d.search_any_all === "string" ? d.search_any_all.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean) : [];
  return { searchTerms, cards, candidateCount: n(d.candidateCount, cards.length), currentPage: n(d.currentPage, 1), totalPages: n(d.totalPages, 1), resultsPerPage: n(d.resultsPerPage, 40) };
}

/**
 * The URL of the next results page: the same search (suid) with page=N+1. Shine's own pager links look exactly like this.
 * Returns null on the last page or when the URL is not a Shine results URL.
 */
export function shineNextPageUrl(url: string, current: number, total: number): string | null {
  if (current >= total) return null;
  try {
    const u = new URL(url);
    if (!/(^|\.)shine\.com$|^localhost$/i.test(u.hostname) || !/\/recruiter\/search\//.test(u.pathname)) return null; // localhost: only for the test fixtures
    u.hash = "";
    u.searchParams.set("page", String(current + 1));
    return u.toString();
  } catch {
    return null;
  }
}

export type ShineSession = "signed_in" | "signed_out" | "captcha" | "expired" | "unknown";

/** What the page shows -> the session state (pure). Shine shows no security check; a check, if it ever appears, is reported and not worked around. */
export function decideShineSession(f: { url: string; text: string; hasPassword: boolean; hasRecruiterUi: boolean; cardCount: number; hasCaptchaFrame?: boolean }): ShineSession {
  const text = f.text.toLowerCase();
  const working = f.hasRecruiterUi || f.cardCount > 0;
  if (f.hasCaptchaFrame || (!working && /verify (that )?you are (a )?human|unusual traffic|are you a robot|i['’]m not a robot|security check/.test(text))) return "captcha";
  if (/session (has )?expired|your session (has )?(expired|timed out|ended)|logged out|please login again|logged in (from|on) another/.test(text)) return "expired";
  let path = "";
  try {
    path = new URL(f.url, "https://recruiter.shine.com").pathname;
  } catch {
    /* keep empty */
  }
  if (/\/(login|signin|sign-in|authenticate)\b/i.test(path) || (f.hasPassword && !working)) return "signed_out";
  return working ? "signed_in" : "unknown";
}
