/**
 * Turns the TEXT of a LinkedIn profile into the structured profile the analyzer reads. Two shapes are understood:
 *   1. the page itself: open the profile, Ctrl+A, Ctrl+C, paste (company lines read "Acme · Full-time", dates "Jan 2021 - Present · 5 yrs 11 mos")
 *   2. LinkedIn's own "Save to PDF" export, as text (company first, then the title, dates in brackets)
 * It reads sections by their heading and roles by their date line, so it does not depend on LinkedIn's markup. Anything it cannot place is left
 * out rather than guessed. Pure: no I/O. The caller supplies the profile URL (the text of a page does not contain it).
 */

export interface ParsedExperience { title: string | null; company: string | null; fromDate: string | null; toDate: string | null; duration: string | null; location: string | null; description: string | null }
export interface ParsedProfile {
  linkedinUrl: string;
  name: string | null;
  headline: string | null;
  location: string | null;
  about: string | null;
  experiences: ParsedExperience[];
  educations: Array<{ school: string | null; degree: string | null; fromDate: string | null; toDate: string | null; description: string | null }>;
  skills: string[];
  certifications: Array<{ name: string; issuer: string | null; issuedDate: string | null }>;
}

const SECTION = new Map<string, string>([
  ["about", "about"], ["summary", "about"],
  ["experience", "experience"], ["work experience", "experience"],
  ["education", "education"],
  ["skills", "skills"], ["top skills", "skills"],
  ["licenses & certifications", "certs"], ["licenses and certifications", "certs"], ["certifications", "certs"], ["licenses", "certs"],
  ["languages", "other"], ["projects", "other"], ["volunteer experience", "other"], ["honors & awards", "other"], ["honors and awards", "other"],
  ["publications", "other"], ["recommendations", "other"], ["courses", "other"], ["interests", "other"], ["activity", "other"], ["contact", "other"],
  ["organizations", "other"], ["patents", "other"], ["test scores", "other"], ["featured", "other"], ["analytics", "other"], ["people also viewed", "other"],
  ["people you may know", "other"], ["more profiles for you", "other"], ["causes", "other"],
]);

const NOISE = /^(show all.*|show more|show less|see more|see less|…\s*see more|\.\.\.\s*see more|follow|following|connect|message|more|pending|contact info|save in sales navigator|send profile in a message|open to|open to work|\d[\d,]*\+?\s+(connections?|followers?)|·\s*(1st|2nd|3rd|3rd\+)|(1st|2nd|3rd)(\s+degree connection)?|he\/him|she\/her|they\/them|page \d+ of \d+|verified|premium|\d+ mutual connections?|.*mutual connections?.*|visible to.*|endorse|endorsed.*|\d+ endorsements?|show credential|show project|activate to view larger image|logo|.*profile photo.*)$/i;

const MON = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?";
const DATE_PART = `(?:${MON}\\s+)?(?:19|20)\\d{2}`;
const DATE_LINE = new RegExp(`(${DATE_PART})\\s*(?:-|–|—|to)\\s*(present|current|${DATE_PART})(?:\\s*[·(•]\\s*([^)]*?)\\)?)?\\s*$`, "i");
const DURATION_ONLY = /^\s*\d+\s*(?:yrs?|years?|mos?|months?)(?:\s+\d+\s*(?:mos?|months?))?\s*$/i;
const EMPLOYMENT = /\b(full[- ]time|part[- ]time|contract|internship|self[- ]employed|freelance|apprenticeship|seasonal|permanent|trainee|temporary)\b/i;
const PLACE = /,|\b(india|remote|hybrid|on[- ]?site|area|united states|united kingdom|singapore|dubai|uae)\b/i;

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

function lineList(text: string): string[] {
  const raw = text.replace(/\r/g, "").split("\n").map(clean).filter(Boolean);
  const out: string[] = [];
  for (const l of raw) {
    if (NOISE.test(l)) continue;
    // LinkedIn repeats every visible line in a screen-reader twin: "Senior EngineerSenior Engineer", or the same line twice in a row
    const half = l.length % 2 === 0 ? l.slice(0, l.length / 2) : "";
    const line = half && half === l.slice(l.length / 2) && half.length > 2 ? half : l;
    if (out[out.length - 1] === line) continue;
    out.push(line);
  }
  return out;
}

const sectionOf = (line: string): string | null => SECTION.get(line.toLowerCase().replace(/[:：]\s*$/, "")) ?? null;

export function parseLinkedInText(text: string, linkedinUrl: string): ParsedProfile {
  const lines = lineList(text.slice(0, 120_000));
  // Which section each line belongs to.
  const sec: Array<string | null> = [];
  let cur: string | null = null;
  const heading: boolean[] = [];
  for (const l of lines) {
    const s = sectionOf(l);
    if (s !== null && l.length <= 40) { cur = s; heading.push(true); } else heading.push(false);
    sec.push(cur);
  }
  const inSection = (name: string): number[] => lines.map((_, i) => i).filter((i) => sec[i] === name && !heading[i]);

  /* header: name, headline, location come before the first real section (PDF exports put Contact / Top Skills first, so skip those blocks) */
  const firstReal = lines.findIndex((_, i) => heading[i] && ["about", "experience", "education"].includes(sec[i]!));
  const headEnd = firstReal < 0 ? Math.min(lines.length, 12) : firstReal;
  const head = lines.slice(0, headEnd).filter((_, i) => !heading[i]);
  const looksName = (l: string) => /^[A-Za-zÀ-ÿ.'’-]+(?: [A-Za-zÀ-ÿ.'’-]+){1,3}$/.test(l) && !/\d/.test(l) && !/\b(engineer|developer|manager|analyst|consultant|specialist|lead|director|intern|certification|certified|at|of|and|for)\b/i.test(l);
  // Name, headline and location are three lines in a row (PDF exports put a left column of contact / skills / certifications before them):
  // the name is the line whose location comes two lines later (headline between), else one line later.
  let nameAt = head.findIndex((l, k) => looksName(l) && !!head[k + 2] && PLACE.test(head[k + 2]!) && !PLACE.test(head[k + 1] ?? ""));
  if (nameAt < 0) nameAt = head.findIndex((l, k) => looksName(l) && !!head[k + 1] && PLACE.test(head[k + 1]!));
  if (nameAt < 0) nameAt = head.findIndex(looksName);
  const name = nameAt >= 0 ? head[nameAt]! : null;
  const after = nameAt >= 0 ? head.slice(nameAt + 1) : head;
  const location = after.find((l) => PLACE.test(l) && l.length < 90 && !/\bat\b/i.test(l.split(",")[0]!))?.replace(/\s*·\s*contact info\s*$/i, "") ?? null;
  const headline = after.find((l) => l.length > 3 && l !== location && !l.startsWith(location ?? "\u0000")) ?? null;

  /* about */
  const about = clean(inSection("about").map((i) => lines[i]!).join(" ")).slice(0, 4000) || null;

  /* experience */
  const expIdx = inSection("experience");
  const dateAt = expIdx.filter((i) => DATE_LINE.test(lines[i]!) && lines[i]!.length < 120);
  const experiences: ParsedExperience[] = [];
  dateAt.forEach((d, n) => {
    const m = DATE_LINE.exec(lines[d]!)!;
    // header lines just before the date line: web = Title / "Company · Full-time"; PDF = Company / Title; grouped roles have a duration line between
    let l1 = lines[d - 1] ?? "";
    let l2 = lines[d - 2] ?? "";
    let headerStart = d - 2;
    let company: string | null = null;
    let title: string | null = null;
    if (!expIdx.includes(d - 1)) { l1 = ""; headerStart = d; }
    if (l2 && DURATION_ONLY.test(l2)) {
      // grouped roles: "Company / 5 yrs 3 mos / Title / dates": the company is the line above the duration
      title = l1;
      company = lines[d - 3] && expIdx.includes(d - 3) ? lines[d - 3]!.split(" · ")[0]! : null;
      headerStart = d - 3;
    } else if (l1.includes(" · ") && EMPLOYMENT.test(l1)) {
      company = l1.split(" · ")[0]!;
      title = l2;
    } else if (l2.includes(" · ") && EMPLOYMENT.test(l2)) {
      company = l2.split(" · ")[0]!;
      title = l1;
    } else {
      company = l2 || null;
      title = l1 || null;
      if (!expIdx.includes(d - 2)) { company = null; headerStart = d - 1; }
    }
    // location (+ work mode) is the line after the dates when it looks like a place
    let next = d + 1;
    const locLine = lines[next];
    let location: string | null = null;
    if (locLine && expIdx.includes(next) && locLine.length < 100 && PLACE.test(locLine) && !DATE_LINE.test(locLine)) { location = locLine; next += 1; }
    // description: up to the header of the next role
    const stop = n + 1 < dateAt.length ? Math.max(next, headerStartOf(dateAt[n + 1]!)) : (expIdx[expIdx.length - 1] ?? d) + 1;
    const desc = clean(lines.slice(next, stop).filter((l) => !/^skills\s*:/i.test(l) && !/^(full[- ]time|part[- ]time|contract|internship)$/i.test(l)).join(" ")).slice(0, 3000);
    experiences.push({
      title: title || null,
      company: company || null,
      fromDate: m[1]!,
      toDate: /present|current/i.test(m[2]!) ? "Present" : m[2]!,
      duration: m[3] ? clean(m[3]) : null,
      location,
      description: desc || null,
    });
    void headerStart;
  });
  function headerStartOf(d: number): number {
    const l1 = lines[d - 1] ?? "";
    const l2 = lines[d - 2] ?? "";
    if (l2 && DURATION_ONLY.test(l2)) return d - 3;
    return expIdx.includes(d - 2) && (l1 || l2) ? d - 2 : d - 1;
  }

  /* education: a year range line, with the school above (web: school / degree / years; PDF: school / "degree · (years)") */
  const educations: ParsedProfile["educations"] = [];
  const eduIdx = inSection("education");
  const yearRange = new RegExp(`(${DATE_PART})\\s*(?:-|–|—|to)\\s*(${DATE_PART})`);
  for (const i of eduIdx) {
    const l = lines[i]!;
    const y = yearRange.exec(l);
    if (!y) continue;
    const inline = l.replace(yearRange, "").replace(/[·()]/g, " ").replace(/\s+/g, " ").trim();
    const prev1 = eduIdx.includes(i - 1) ? lines[i - 1]! : "";
    const prev2 = eduIdx.includes(i - 2) ? lines[i - 2]! : "";
    if (inline.length > 3) educations.push({ school: prev1 || null, degree: inline, fromDate: y[1]!, toDate: y[2]!, description: null });
    else educations.push({ school: prev2 || prev1 || null, degree: prev2 ? prev1 : null, fromDate: y[1]!, toDate: y[2]!, description: null });
  }
  if (!educations.length) {
    // no dates: a school line (first) and a degree line after it
    const pairs = eduIdx.map((i) => lines[i]!).filter((l) => l.length > 3).slice(0, 4);
    for (let i = 0; i < pairs.length; i += 2) educations.push({ school: pairs[i] ?? null, degree: pairs[i + 1] ?? null, fromDate: null, toDate: null, description: null });
  }

  /* skills: the Skills / Top Skills sections, plus "Skills: A · B" lines inside roles */
  const skills: string[] = [];
  for (const i of inSection("skills")) {
    const l = lines[i]!;
    if (l.length > 60 || /^(industry knowledge|tools & technologies|interpersonal skills|other skills|languages)$/i.test(l) || /\d+\s+(?:endorsements?|experiences?)/i.test(l)) continue;
    if (/^(?:\d+\s+)?(?:colleagues?|experiences?)/i.test(l)) continue;
    skills.push(l);
  }
  for (const l of lines) {
    const m = /^skills\s*:\s*(.+)$/i.exec(l);
    if (m) skills.push(...m[1]!.split(/\s*[·,|]\s*/).map(clean).filter(Boolean));
  }

  /* certifications */
  const certifications: ParsedProfile["certifications"] = [];
  const certLines = inSection("certs").map((i) => lines[i]!).filter((l) => !/^(issued|credential|expires|show)/i.test(l));
  for (let i = 0; i < certLines.length; i += 2) {
    const nameLine = certLines[i]!;
    if (nameLine.length > 120) continue;
    const issuer = certLines[i + 1] && certLines[i + 1]!.length < 80 ? certLines[i + 1]! : null;
    certifications.push({ name: nameLine, issuer, issuedDate: null });
  }

  return {
    linkedinUrl,
    name,
    headline,
    location,
    about,
    experiences,
    educations,
    skills: [...new Set(skills.map(clean).filter((s) => s.length > 1))].slice(0, 60),
    certifications: certifications.slice(0, 15),
  };
}
