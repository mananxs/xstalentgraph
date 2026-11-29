/**
 * LinkedIn capture (content script). It reads the LinkedIn page the recruiter has OPEN in their own browser and hands it to the extension's
 * background, which sends it to XS-Hunt. It never logs in, never navigates, never clicks "show all" and never opens a page by itself.
 *
 *   /in/<slug>                  -> one full profile: name, headline, location, about, experiences, educations, skills, certifications
 *   /search/results/people/...  -> the visible result cards (name, headline, location, current-role snippet), sent only when you press the button
 *
 * LinkedIn's class names are obfuscated and change often, so nothing here depends on them: sections are found by their stable anchor ids
 * (#experience, #education, #skills, #licenses_and_certifications) or by their heading text, and every item is read as plain text lines.
 * Not verified against live LinkedIn (no access to it from where this was built): see extension/CHANGES.md.
 */

/* ───────────── types ───────────── */
export interface LiExperience { title: string | null; company: string | null; fromDate: string | null; toDate: string | null; duration: string | null; location: string | null; description: string | null }
export interface LiEducation { school: string | null; degree: string | null; fromDate: string | null; toDate: string | null }
export interface LiCertification { name: string; issuer: string | null; issuedDate: string | null }
export interface LiProfile {
  linkedinUrl: string;
  name: string | null;
  headline: string | null;
  location: string | null;
  about: string | null;
  experiences: LiExperience[];
  educations: LiEducation[];
  skills: string[];
  certifications: LiCertification[];
}
export interface LiCard { linkedinUrl: string; name: string | null; headline: string | null; location: string | null; about: string | null }

/* ───────────── text helpers ───────────── */
const clean = (s: string | null | undefined): string => (s ?? "").replace(/\s+/g, " ").trim();
const BLOCK = new Set(["DIV", "P", "LI", "UL", "OL", "H1", "H2", "H3", "H4", "H5", "H6", "SECTION", "ARTICLE", "HEADER", "FOOTER", "BR", "TR", "TABLE", "MAIN", "NAV"]);
const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "SVG", "BUTTON", "NOSCRIPT", "TEMPLATE", "IMG", "INPUT", "SELECT", "TEXTAREA"]);
/** LinkedIn repeats every visible string in a screen-reader-only twin. */
const HIDDEN_TWIN = /visually-hidden|sr-only|a11y-text|screen-reader/i;
const NOISE = /^(show (all|more|less|\d+)|see (more|less)|…\s*(see )?more|\.\.\.\s*see more|connect|follow|following|message|more|pending|contact info|save in sales navigator|send profile in a message|open to work|providing services|endorse|·|•|-)$/i;

/** Half-doubled text ("Senior SRESenior SRE" -> "Senior SRE"): the visible + screen-reader copies glued together. */
function undouble(line: string): string {
  const n = line.length;
  if (n >= 4 && n % 2 === 0 && line.slice(0, n / 2) === line.slice(n / 2)) return line.slice(0, n / 2);
  return line;
}

/** The visible text of an element as clean lines: one per block, screen-reader twins and buttons dropped, repeats collapsed. */
export function linesOf(root: Element | null): string[] {
  if (!root) return [];
  const out: string[] = [];
  let cur = "";
  const flush = () => {
    const t = undouble(clean(cur));
    if (t && !NOISE.test(t)) out.push(t);
    cur = "";
  };
  const view = root.ownerDocument.defaultView;
  const walk = (node: Node): void => {
    if (node.nodeType === 3) {
      cur += node.nodeValue ?? "";
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    if (SKIP_TAGS.has(el.tagName) || HIDDEN_TWIN.test(el.getAttribute("class") ?? "") || el.hasAttribute("hidden")) return;
    if (view) {
      try {
        if (view.getComputedStyle(el).display === "none") return;
      } catch {
        /* detached node: keep it */
      }
    }
    const block = BLOCK.has(el.tagName);
    if (block) flush();
    for (const child of Array.from(el.childNodes)) walk(child);
    if (block) flush();
  };
  walk(root);
  flush();
  return out.filter((l, i) => i === 0 || l !== out[i - 1]);
}

/* ───────────── URLs ───────────── */
export function slugFromPath(pathname: string): string | null {
  const m = /^\/in\/([^/?#]+)\/?$/.exec(pathname);
  if (!m?.[1]) return null;
  try {
    return decodeURIComponent(m[1]).toLowerCase();
  } catch {
    return m[1].toLowerCase();
  }
}
export const profileUrl = (slug: string): string => `https://www.linkedin.com/in/${encodeURIComponent(slug)}`;
export function slugFromHref(href: string): string | null {
  const m = /linkedin\.com\/in\/([^/?#\s]+)/i.exec(href) ?? /^\/in\/([^/?#\s]+)/i.exec(href);
  if (!m?.[1]) return null;
  try {
    return decodeURIComponent(m[1]).toLowerCase();
  } catch {
    return m[1].toLowerCase();
  }
}

export type Route = { kind: "profile"; slug: string } | { kind: "search" } | null;
export function classify(pathname: string): Route {
  const slug = slugFromPath(pathname);
  if (slug) return { kind: "profile", slug };
  if (/^\/search\/results\/people\/?/.test(pathname)) return { kind: "search" };
  return null;
}

/* ───────────── dates ───────────── */
const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";
const DATE_PART = `(?:${MONTH}\\s+)?(?:19|20)\\d{2}|present|current`;
const RANGE_RE = new RegExp(`^(${DATE_PART})\\s*(?:-|–|—|to)\\s*(${DATE_PART})(?:\\s*[·•]\\s*(.+))?$`, "i");
const SINGLE_YEAR_RE = /^((?:19|20)\d{2})(?:\s*[·•]\s*(.+))?$/;

/** "Jan 2020 - Present · 5 yrs 11 mos" -> { from: "Jan 2020", to: "Present", duration: "5 yrs 11 mos" } */
export function parseRange(line: string): { from: string; to: string; duration: string | null } | null {
  const m = RANGE_RE.exec(clean(line));
  if (m) return { from: clean(m[1]), to: clean(m[2]), duration: m[3] ? clean(m[3]) : null };
  return null;
}

/* ───────────── sections ───────────── */
const SECTIONS: Record<string, { ids: string[]; heading: RegExp }> = {
  about: { ids: ["about"], heading: /^about$/i },
  experience: { ids: ["experience"], heading: /^experience$/i },
  education: { ids: ["education"], heading: /^education$/i },
  skills: { ids: ["skills"], heading: /^skills$/i },
  certifications: { ids: ["licenses_and_certifications", "certifications"], heading: /^(licenses\s*(&|and)\s*certifications|certifications)$/i },
};

/** A profile section by its stable anchor id, else by its heading text. Never by class name. */
export function findSection(doc: Document, key: keyof typeof SECTIONS): Element | null {
  const { ids, heading } = SECTIONS[key]!;
  for (const id of ids) {
    const anchor = doc.getElementById(id);
    if (!anchor) continue;
    const inside = anchor.closest("section");
    if (inside) return inside;
    const next = anchor.nextElementSibling;
    if (next) return next.tagName === "SECTION" ? next : (next.querySelector("section") ?? next);
    if (anchor.parentElement) return anchor.parentElement;
  }
  for (const section of Array.from(doc.querySelectorAll("main section, section"))) {
    const first = linesOf(section.querySelector("h2, h3") ?? section)[0];
    if (first && heading.test(first)) return section;
  }
  return null;
}

/** Top-level list items of a section (not the nested ones of a grouped company). */
function itemsOf(section: Element | null): Element[] {
  if (!section) return [];
  return Array.from(section.querySelectorAll("li")).filter((li) => !li.parentElement?.closest("li") || li.parentElement.closest("li") === null);
}

/* ───────────── profile parts ───────────── */
const PRONOUNS = /\((?:he|she|they|him|her|them)[^)]*\)/gi;
const DEGREE_MARK = /^[·•]?\s*(?:1st|2nd|3rd\+?)\b/i;
const PLACE_HINT = /\b(india|area|region|metropolitan|united (?:states|kingdom|arab)|singapore|germany|canada|australia|bengaluru|bangalore|pune|mumbai|delhi|gurugram|gurgaon|noida|hyderabad|chennai|kolkata|ahmedabad|jaipur|kochi)\b|,/i;

/** "(3) Jane Doe - Senior Engineer - Acme | LinkedIn" -> { name, headline }: the last-resort source when the page's own heading cannot be found. */
export function readTitleFallback(doc: Document): { name: string | null; headline: string | null } {
  const raw = clean(doc.querySelector('meta[property="og:title"]')?.getAttribute("content") ?? doc.title ?? "")
    .replace(/^\(\d+\+?\)\s*/, "")
    .replace(/\s*[|\-–·]\s*LinkedIn\s*$/i, "");
  const parts = raw.split(/\s+[-–—|]\s+/).map(clean).filter(Boolean);
  const name = parts[0]?.replace(PRONOUNS, "").trim() ?? "";
  if (!name || name.length > 80 || /^linkedin$/i.test(name) || /sign (in|up)|log ?in|join linkedin/i.test(name)) return { name: null, headline: null };
  return { name, headline: parts.slice(1).join(" - ") || null };
}

/** The first element of the list that exists: LinkedIn renames classes often, so every key element has several ways to be found. */
const firstOf = (root: ParentNode, selectors: string[]): Element | null => {
  for (const sel of selectors) {
    const el = root.querySelector(sel);
    if (el) return el;
  }
  return null;
};

export function readTopCard(doc: Document): { name: string | null; headline: string | null; location: string | null } {
  const main = doc.querySelector("main") ?? doc.body;
  const h1 = firstOf(main, ["h1", "[data-view-name='profile-top-card'] h1", "section h1", "[role='heading'][aria-level='1']"]) ?? firstOf(doc, ["h1.text-heading-xlarge", "h1"]);
  const fallback = readTitleFallback(doc);
  const name = (h1 ? clean((linesOf(h1)[0] ?? h1.textContent ?? "").replace(PRONOUNS, "")) || null : null) ?? fallback.name;
  const card = (h1?.closest("section") ?? h1?.parentElement?.parentElement?.parentElement ?? firstOf(doc, ["[data-view-name='profile-top-card']", "section.pv-top-card", "main section"])) as Element | null;
  // "Pune, India · Contact info" share one line (the link is inline): drop the link text, then the empty bits.
  const lines = linesOf(card).map((l) => clean(l.replace(/\s*[·•]\s*contact info\s*$/i, ""))).filter((l) => l && l !== name && !DEGREE_MARK.test(l) && !/^[·•]/.test(l) && !/^contact info$/i.test(l));
  const cut = lines.findIndex((l) => /\bfollowers\b|\bconnections?\b/i.test(l));
  const head = cut >= 0 ? lines.slice(0, cut) : lines.slice(0, 8);
  const headline = head.find((l) => l.length > 2 && l.length < 260 && !PRONOUNS.test(l) && !/^(he|she|they)\//i.test(l)) ?? fallback.headline ?? null;
  const locEl = card ? firstOf(card, ["span.text-body-small.inline", "[data-view-name='profile-top-card-location']", "span[class*='location']"]) : null;
  const locText = locEl ? clean((linesOf(locEl)[0] ?? "").replace(/\s*[·•]\s*contact info\s*$/i, "")) : "";
  const location = head.find((l) => l !== headline && l.length < 90 && PLACE_HINT.test(l) && !/\bat\b.+\|/.test(l)) ?? (locText && locText.length < 90 && PLACE_HINT.test(locText) ? locText : null);
  return { name, headline, location };
}

export function readAbout(doc: Document): string | null {
  const section = findSection(doc, "about");
  if (!section) return null;
  const lines = linesOf(section).filter((l, i) => !(i === 0 && SECTIONS.about!.heading.test(l)) && !/^top skills/i.test(l));
  const text = clean(lines.join(" "));
  return text ? text.slice(0, 4000) : null;
}

function parseOne(lines: string[], companyHint: string | null): LiExperience {
  const title = lines[0] ?? null;
  let company = companyHint;
  let i = 1;
  if (!company && lines[1] && !parseRange(lines[1])) {
    company = clean(lines[1].split(/[·•]/)[0]) || null;
    i = 2;
  }
  let range: ReturnType<typeof parseRange> = null;
  let rest: string[] = lines.slice(i);
  const at = rest.findIndex((l) => parseRange(l) !== null);
  if (at >= 0) {
    range = parseRange(rest[at]!);
    rest = rest.slice(at + 1);
  } else {
    const y = rest.map((l) => SINGLE_YEAR_RE.exec(l)).find(Boolean);
    if (y) range = { from: y[1]!, to: y[1]!, duration: y[2] ?? null };
  }
  const place = rest[0] && rest[0].length < 80 && (PLACE_HINT.test(rest[0]) || /\b(remote|on-?site|hybrid)\b/i.test(rest[0])) ? rest[0] : null;
  const description = clean(rest.slice(place ? 1 : 0).join(" ")).slice(0, 800) || null;
  return { title, company, fromDate: range?.from ?? null, toDate: range?.to ?? null, duration: range?.duration ?? null, location: place, description };
}

export function readExperiences(doc: Document): LiExperience[] {
  const out: LiExperience[] = [];
  for (const li of itemsOf(findSection(doc, "experience"))) {
    const nested = Array.from(li.querySelectorAll("li"));
    if (nested.length > 0) {
      // Several roles at one company: the first line is the company, each nested item is a role.
      const company = linesOf(li).find((l) => !parseRange(l)) ?? null;
      const company0 = company ? clean(company.split(/[·•]/)[0]) : null;
      for (const role of nested) {
        const lines = linesOf(role);
        if (lines.length) out.push(parseOne(lines, company0));
      }
    } else {
      const lines = linesOf(li);
      if (lines.length) out.push(parseOne(lines, null));
    }
  }
  return out.filter((e) => e.title || e.company).slice(0, 25);
}

export function readEducations(doc: Document): LiEducation[] {
  const out: LiEducation[] = [];
  for (const li of itemsOf(findSection(doc, "education"))) {
    const lines = linesOf(li);
    if (!lines.length) continue;
    const dates = lines.map((l) => parseRange(l) ?? (SINGLE_YEAR_RE.test(l) ? { from: l, to: l, duration: null } : null)).find(Boolean) ?? null;
    out.push({ school: lines[0] ?? null, degree: lines[1] && !parseRange(lines[1]) ? lines[1] : null, fromDate: dates?.from ?? null, toDate: dates?.to ?? null });
  }
  return out.slice(0, 10);
}

export function readSkills(doc: Document): string[] {
  const out: string[] = [];
  for (const li of itemsOf(findSection(doc, "skills"))) {
    const first = linesOf(li)[0];
    if (!first || first.length > 60 || /endorse|mutual|experience at|and \d+ more/i.test(first) || out.some((s) => s.toLowerCase() === first.toLowerCase())) continue;
    out.push(first);
  }
  return out.slice(0, 50);
}

export function readCertifications(doc: Document): LiCertification[] {
  const out: LiCertification[] = [];
  for (const li of itemsOf(findSection(doc, "certifications"))) {
    const lines = linesOf(li);
    if (!lines[0]) continue;
    const issued = lines.find((l) => /^issued\b/i.test(l));
    out.push({ name: lines[0], issuer: lines[1] && !/^issued\b|^credential\b/i.test(lines[1]) ? lines[1] : null, issuedDate: issued ? clean(issued.replace(/^issued\s*/i, "").split(/[·•]/)[0]) || null : null });
  }
  return out.slice(0, 20);
}

/** Everything on a full profile page. Returns null when this does not look like a profile (no name). */
export function extractProfile(doc: Document, slug: string): LiProfile | null {
  const top = readTopCard(doc);
  if (!top.name) return null;
  return {
    linkedinUrl: profileUrl(slug),
    name: top.name,
    headline: top.headline,
    location: top.location,
    about: readAbout(doc),
    experiences: readExperiences(doc),
    educations: readEducations(doc),
    skills: readSkills(doc),
    certifications: readCertifications(doc),
  };
}

/** The headings LinkedIn gives the side lists of other people. */
const RELATED_HEADING = /^(people also viewed|more profiles for you|people you may know|explore premium profiles|similar profiles|more people)\b/i;

/**
 * "People also viewed" / "More profiles for you": other people linked on the profile page you have open. Read only, never clicked or opened;
 * they are sent as basic (provisional) cards, like search results. The page's own subject is left out.
 */
export function extractRelatedProfiles(doc: Document, selfSlug: string): LiCard[] {
  const seen = new Set<string>([selfSlug.toLowerCase()]);
  const out: LiCard[] = [];
  const boxes: Element[] = [];
  for (const el of Array.from(doc.querySelectorAll("aside, section, div[class*='browsemap'], div[data-view-name*='browsemap'], div[data-view-name*='people-also-viewed']"))) {
    const heading = linesOf(el.querySelector("h2, h3, [role='heading']") ?? el)[0];
    if (heading && RELATED_HEADING.test(heading)) boxes.push(el);
  }
  for (const box of boxes) {
    for (const a of Array.from(box.querySelectorAll('a[href*="/in/"]'))) {
      const slug = slugFromHref(a.getAttribute("href") ?? "");
      if (!slug || seen.has(slug)) continue;
      const item = a.closest("li") ?? a.parentElement;
      const lines = linesOf(item ?? a).filter((l) => !DEGREE_MARK.test(l) && !/^(connect|follow|message|view profile)$/i.test(l) && !/^(\d+ )?(mutual connections?|followers?)\b/i.test(l));
      const name = lines[0] ? clean(lines[0].replace(PRONOUNS, "").replace(/\s*[·•]\s*(?:1st|2nd|3rd\+?).*$/i, "")) : null;
      if (!name || /^linkedin member$/i.test(name) || name.length > 80) continue;
      seen.add(slug);
      out.push({ linkedinUrl: profileUrl(slug), name, headline: lines[1] && lines[1].length < 260 ? lines[1] : null, location: null, about: null });
      if (out.length >= 15) return out;
    }
  }
  return out;
}

/** The visible people-search result cards. Cards without a profile link ("LinkedIn Member") are skipped. */
export function extractSearchCards(doc: Document): LiCard[] {
  const main = doc.querySelector("main") ?? doc.body;
  const seen = new Set<string>();
  const out: LiCard[] = [];
  for (const a of Array.from(main.querySelectorAll('a[href*="/in/"]'))) {
    const slug = slugFromHref(a.getAttribute("href") ?? "");
    if (!slug || seen.has(slug)) continue;
    const card = a.closest("li") ?? a.closest("div[data-view-name], div[role='listitem']") ?? a.parentElement;
    if (!card) continue;
    const lines = linesOf(card).filter((l) => !DEGREE_MARK.test(l) && !/^view .*profile$/i.test(l) && !/^(\d+ )?(mutual connections?|followers?)\b/i.test(l));
    const name = lines[0] ? clean(lines[0].replace(PRONOUNS, "").replace(/\s*[·•]\s*(?:1st|2nd|3rd\+?).*$/i, "")) : null;
    if (!name || /^linkedin member$/i.test(name)) continue;
    seen.add(slug);
    const body = lines.slice(1);
    const snippetAt = body.findIndex((l) => /^(current|past|summary|skills)\s*:/i.test(l));
    const headline = body[0] && snippetAt !== 0 ? body[0] : null;
    const location = body.slice(1, snippetAt >= 0 ? snippetAt : 4).find((l) => l.length < 90 && PLACE_HINT.test(l)) ?? null;
    out.push({ linkedinUrl: profileUrl(slug), name, headline, location, about: snippetAt >= 0 ? clean(body.slice(snippetAt).join(" ")).slice(0, 600) : null });
    if (out.length >= 25) break;
  }
  return out;
}

/* ───────────── runtime: watcher + small overlay ───────────── */
interface Status {
  ok: boolean;
  error?: string;
  data?: { job: { id: string; title: string } | null; inQueue: boolean; capturedToday: number; cap: number; auto: boolean; alreadyCaptured: boolean };
}
interface CaptureReply {
  ok: boolean;
  error?: string;
  data?: { results: Array<{ status: string; error?: string; scores?: Array<{ score: number; tier: string }> }>; capturedToday: number; cap: number };
}

function send<T>(msg: Record<string, unknown>): Promise<T> {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (r) => resolve((chrome.runtime.lastError || !r ? { ok: false, error: chrome.runtime.lastError?.message ?? "No response" } : r) as T));
    } catch {
      resolve({ ok: false, error: "Extension context invalidated: reload the page." } as T);
    }
  });
}

const HOST_ID = "xs-hunt-li-overlay";
function overlay(): { set: (html: string, actions?: Array<{ label: string; run: () => void }>) => void; hide: () => void } {
  let host = document.getElementById(HOST_ID);
  if (!host) {
    host = document.createElement("div");
    host.id = HOST_ID;
    host.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647;";
    host.attachShadow({ mode: "open" });
    document.documentElement.appendChild(host);
  }
  const root = host.shadowRoot!;
  return {
    set(html, actions = []) {
      root.innerHTML = `<style>
        .c{font:13px/1.4 system-ui,sans-serif;background:#fff;color:#18181b;border:1px solid #e4e4e7;border-radius:12px;padding:10px 12px;box-shadow:0 8px 24px rgba(0,0,0,.18);max-width:300px}
        .t{font-weight:700;font-size:12px;color:#4f46e5;margin-bottom:2px}.m{color:#3f3f46}.b{margin-top:8px;display:flex;gap:6px;flex-wrap:wrap}
        button{font:600 12px system-ui;border:0;border-radius:8px;padding:6px 10px;cursor:pointer;background:#4f46e5;color:#fff}button.s{background:#f4f4f5;color:#18181b}</style>
        <div class="c"><div class="t">XS-Hunt</div><div class="m">${html}</div><div class="b"></div></div>`;
      const bar = root.querySelector(".b")!;
      actions.forEach((a, i) => {
        const b = document.createElement("button");
        b.textContent = a.label;
        if (i > 0) b.className = "s";
        b.addEventListener("click", a.run);
        bar.appendChild(b);
      });
    },
    hide() {
      host?.remove();
    },
  };
}
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

let lastPath = "";
let busy = false;
let doneFor = "";
let seenAt = 0;

async function tick(): Promise<void> {
  const route = classify(location.pathname);
  if (location.pathname !== lastPath) {
    lastPath = location.pathname;
    seenAt = Date.now();
    doneFor = "";
    if (!route) document.getElementById(HOST_ID)?.remove();
  }
  if (!route || busy || doneFor === location.pathname) return;
  busy = true;
  try {
    const ui = overlay();
    if (route.kind === "search") {
      const cards = extractSearchCards(document);
      if (cards.length === 0) return ui.set("No people results on this page yet.");
      ui.set(`${cards.length} people visible. Send them to your active job as basic cards? (Full detail is captured only from the profiles you open.)`, [
        { label: `Send ${cards.length} results`, run: () => void sendCards(cards) },
      ]);
      return;
    }
    // Profile page: wait until it has rendered (name + at least one section) and the visitor has stayed a few seconds.
    const ready = Boolean(document.querySelector("main h1")) && (Boolean(findSection(document, "experience")) || Date.now() - seenAt > 9000);
    if (!ready || Date.now() - seenAt < 3500) return ui.set("Reading this profile…");
    const status = await send<Status>({ type: "LINKEDIN_STATUS", slug: route.slug });
    if (!status.ok || !status.data) return ui.set(esc(status.error ?? "Not connected. Open the XS-Hunt side panel and connect."));
    const s = status.data;
    if (!s.job) return ui.set("No active job. Open the XS-Hunt side panel and pick a job, then reload this page.");
    const capture = () => void sendProfile(route.slug, s.job!.title);
    if (s.alreadyCaptured) {
      doneFor = location.pathname;
      return ui.set(`Already captured for <b>${esc(s.job.title)}</b>.`, [{ label: "Capture again", run: capture }]);
    }
    if (s.capturedToday >= s.cap) return ui.set(`Daily safety limit reached (${s.cap} profiles). Capturing resumes tomorrow.`);
    if (s.inQueue && s.auto) {
      doneFor = location.pathname;
      ui.set(`Top profile for <b>${esc(s.job.title)}</b>. Capturing…`);
      capture();
      return;
    }
    ui.set(s.inQueue ? `Top profile for <b>${esc(s.job.title)}</b>.` : `Not in your top list for <b>${esc(s.job.title)}</b>. Capture anyway?`, [{ label: "Capture this profile", run: capture }]);
  } finally {
    busy = false;
  }
}

async function sendProfile(slug: string, jobTitle: string): Promise<void> {
  const ui = overlay();
  const profile = extractProfile(document, slug);
  if (!profile) return ui.set("Could not read this profile (is it fully loaded?). Reload the page and try again.");
  ui.set("Saving to XS-Hunt…");
  const r = await send<CaptureReply>({ type: "LINKEDIN_CAPTURE", kind: "profile", profiles: [profile] });
  const item = r.data?.results?.[0];
  if (!r.ok || !item || item.status !== "success") return ui.set(`Not saved: ${esc(r.error ?? item?.error ?? "unknown error")}`);
  const sc = item.scores?.[0];
  doneFor = location.pathname;
  const related = extractRelatedProfiles(document, slug);
  let relatedNote = "";
  if (related.length > 0) {
    // Basic cards only (name + headline); the extension never opens or clicks them.
    const rr = await send<CaptureReply>({ type: "LINKEDIN_CAPTURE", kind: "card", profiles: related });
    const saved = rr.ok && rr.data ? rr.data.results.filter((x) => x.status === "success").length : 0;
    if (saved > 0) relatedNote = ` ${saved} related people ("People also viewed") added as basic cards.`;
  }
  ui.set(`Captured for <b>${esc(jobTitle)}</b>${sc ? `. New score <b>${sc.score}</b> (${esc(sc.tier)})` : ""}. ${profile.experiences.length} roles, ${profile.skills.length} skills read. Today: ${r.data!.capturedToday}/${r.data!.cap}.${relatedNote}`);
}

async function sendCards(cards: LiCard[]): Promise<void> {
  const ui = overlay();
  ui.set("Sending…");
  const r = await send<CaptureReply>({ type: "LINKEDIN_CAPTURE", kind: "card", profiles: cards });
  if (!r.ok || !r.data) return ui.set(`Not saved: ${esc(r.error ?? "unknown error")}`);
  const okCount = r.data.results.filter((x) => x.status === "success").length;
  ui.set(`${okCount} of ${cards.length} people added to your active job as basic cards.`);
}

declare global {
  interface Window {
    __XS_LINKEDIN__?: { extractProfile: typeof extractProfile; extractRelatedProfiles: typeof extractRelatedProfiles; extractSearchCards: typeof extractSearchCards; classify: typeof classify; linesOf: typeof linesOf };
  }
}

// Test hook (pure functions only) + start the watcher. LinkedIn is a single-page app, so the URL is polled instead of relying on page loads.
window.__XS_LINKEDIN__ = { extractProfile, extractRelatedProfiles, extractSearchCards, classify, linesOf };
if (!(window as unknown as { __XS_LI_NO_RUN__?: boolean }).__XS_LI_NO_RUN__) {
  setInterval(() => void tick(), 1500);
  void tick();
  // Buttons in the side panel ("Send visible results" / "Capture this profile") do the same as the small on-page overlay.
  try {
    chrome.runtime.onMessage.addListener((msg: { type?: string }, _sender, reply) => {
      if (msg?.type === "XS_LI_PAGE") {
        const route = classify(location.pathname);
        reply({ ok: true, kind: route?.kind ?? null, people: route?.kind === "search" ? extractSearchCards(document).length : 0 });
        return;
      }
      if (msg?.type === "XS_LI_SEND_CARDS") {
        const cards = extractSearchCards(document);
        if (cards.length === 0) return void reply({ ok: false, error: "No people results are visible on this page yet. Scroll a little and try again." });
        void sendCards(cards).then(() => reply({ ok: true, count: cards.length }));
        return true;
      }
      if (msg?.type === "XS_LI_CAPTURE_PROFILE") {
        const route = classify(location.pathname);
        if (!route || route.kind !== "profile") return void reply({ ok: false, error: "Open a LinkedIn profile (linkedin.com/in/...) first." });
        void sendProfile(route.slug, "your active job").then(() => reply({ ok: true }));
        return true;
      }
      return;
    });
  } catch {
    /* extension context gone: the page must be reloaded */
  }
}
