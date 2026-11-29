/**
 * Search-engine capture (content script) for Google, Bing and DuckDuckGo result pages.
 * The recruiter runs an X-ray search (site:linkedin.com/in "skill" Riyadh) in their OWN browser; this reads the LinkedIn profile results that are on
 * the page (name and headline from the result title, location and a text snippet) and hands them to the background as basic candidate cards,
 * exactly like the LinkedIn search-page cards. It never searches, pages or clicks by itself: it answers the side panel's button.
 * Not verified against the live engines (markup changes): the extraction is deliberately generic (links to linkedin.com/in/ + the nearest heading).
 */
export interface SerpCard { linkedinUrl: string; name: string | null; headline: string | null; location: string | null; about: string | null }

const clean = (s: string | null | undefined): string => (s ?? "").replace(/\s+/g, " ").trim();

/** https://sa.linkedin.com/in/omar-khan-123?trk=x  ->  https://www.linkedin.com/in/omar-khan-123 (null when it is not a person's profile). */
export function normaliseProfileUrl(href: string): string | null {
  let raw = href;
  try {
    const u = new URL(href, "https://www.google.com");
    // Results are often wrapped in a redirect: Google /url?q=<target>, DuckDuckGo /l/?uddg=<target>, Bing /ck/a?u=a1<base64 target>.
    const wrapped = u.searchParams.get("uddg") ?? (u.pathname === "/url" ? u.searchParams.get("q") ?? u.searchParams.get("url") : null);
    const bing = /^a1([A-Za-z0-9_-]+)/.exec(u.searchParams.get("u") ?? "")?.[1];
    if (wrapped) raw = wrapped;
    else if (bing && /bing\.com$/.test(u.hostname)) {
      try {
        raw = atob(bing.replace(/-/g, "+").replace(/_/g, "/"));
      } catch {
        raw = u.toString();
      }
    } else raw = u.toString();
  } catch {
    return null;
  }
  const m = /^https?:\/\/(?:[a-z]{2,3}\.|www\.)?linkedin\.com\/in\/([^/?#\s]+)/i.exec(raw);
  if (!m?.[1]) return null;
  let slug = m[1];
  try { slug = decodeURIComponent(slug); } catch { /* keep raw */ }
  return `https://www.linkedin.com/in/${slug.replace(/\/+$/, "")}`;
}

/** "Omar Khan - MDM Lead - Acme | LinkedIn"  ->  { name: "Omar Khan", headline: "MDM Lead - Acme" }. */
export function parseSerpTitle(title: string): { name: string | null; headline: string | null } {
  const t = clean(title).replace(/\s*[|\-–·]\s*LinkedIn\s*$/i, "").replace(/^\s*LinkedIn\s*[:\-–]\s*/i, "");
  const parts = t.split(/\s+[-–—|]\s+/).map(clean).filter(Boolean);
  if (parts.length === 0) return { name: null, headline: null };
  const name = parts[0]!;
  if (name.length > 80 || /linkedin/i.test(name) || /\b(profiles?|jobs?)\b/i.test(name)) return { name: null, headline: null };
  return { name, headline: parts.slice(1).join(" - ") || null };
}

export function locationFromSnippet(snippet: string): string | null {
  const labelled = /\blocation:\s*([^·|•\n]{2,60})/i.exec(snippet);
  if (labelled?.[1]) return clean(labelled[1]);
  const first = clean(snippet.split(/[·•|]/)[0]);
  return first.length >= 3 && first.length <= 60 && /,|saudi|riyadh|jeddah|dammam|dubai|india|uae|qatar|kuwait|bahrain|oman/i.test(first) && !/\b(experience|education|connections?|followers)\b/i.test(first) ? first : null;
}

const CONTAINER = "div.g, li.b_algo, article, [data-hveid], .result, [data-testid='result'], div[data-sokoban-container]";

/** Where each engine keeps its organic results; ads and "people also ask" boxes sit outside. Falls back to the whole page when none matches. */
const RESULT_ROOTS = "div#search, #rso, #b_results, #links, [data-testid='mainline'], #web-results";

export function extractSerpProfiles(doc: Document): SerpCard[] {
  const scoped = readCards(doc.querySelector(RESULT_ROOTS) ?? doc);
  return scoped.length > 0 || doc.querySelector(RESULT_ROOTS) === null ? scoped : readCards(doc);
}

function readCards(scope: ParentNode): SerpCard[] {
  const out = new Map<string, SerpCard>();
  for (const a of Array.from(scope.querySelectorAll<HTMLAnchorElement>('a[href*="linkedin.com/in/"], a[href*="linkedin.com%2Fin%2F"], a[href^="/url?"], a[href*="uddg="], a[href*="bing.com/ck/a"]'))) {
    const url = normaliseProfileUrl(a.getAttribute("href") ?? "");
    if (!url || out.has(url)) continue;
    const box = (a.closest(CONTAINER) ?? a.parentElement?.parentElement?.parentElement ?? a.parentElement) as Element | null;
    const heading = a.querySelector("h3, h2") ?? box?.querySelector("h3, h2") ?? a;
    const { name, headline } = parseSerpTitle(heading.textContent ?? "");
    if (!name) continue;
    const full = clean(box?.textContent ?? "");
    const title = clean(heading.textContent ?? "");
    let snippet = full.includes(title) ? clean(full.slice(full.indexOf(title) + title.length)) : full;
    snippet = snippet.replace(/^(https?:\/\/)?[\w.-]*linkedin\.com(?:\s*[›>/]\s*[^\s›>]+)*\s*/i, "").replace(/^[›>\s]+/, "").slice(0, 600);
    out.set(url, { linkedinUrl: url, name, headline, location: locationFromSnippet(snippet), about: snippet || null });
  }
  return [...out.values()];
}

/** Which engine page is this, if any. */
export const isSerpHost = (host: string, path: string): boolean => (/(^|\.)google\.[a-z.]+$/.test(host) && path === "/search") || (/(^|\.)bing\.com$/.test(host) && path.startsWith("/search")) || (/(^|\.)duckduckgo\.com$/.test(host));

declare global {
  interface Window { __XS_SERP__?: { extractSerpProfiles: typeof extractSerpProfiles; parseSerpTitle: typeof parseSerpTitle; normaliseProfileUrl: typeof normaliseProfileUrl } }
}
window.__XS_SERP__ = { extractSerpProfiles, parseSerpTitle, normaliseProfileUrl };

if (typeof chrome !== "undefined" && chrome.runtime?.onMessage && !(window as unknown as { __XS_SERP_NO_RUN__?: boolean }).__XS_SERP_NO_RUN__) {
  chrome.runtime.onMessage.addListener((msg: { type?: string }, _sender, reply) => {
    if (msg?.type === "XS_SERP_PAGE") {
      reply({ ok: true, people: isSerpHost(location.hostname, location.pathname) ? extractSerpProfiles(document).length : 0 });
      return;
    }
    if (msg?.type === "XS_SERP_SEND") {
      const cards = extractSerpProfiles(document);
      if (cards.length === 0) return void reply({ ok: false, error: "No LinkedIn profiles found on this results page. Check the search is site:linkedin.com/in …, or scroll to load more." });
      chrome.runtime.sendMessage({ type: "LINKEDIN_CAPTURE", kind: "card", profiles: cards }, (r: { ok: boolean; error?: string; data?: { results: Array<{ status: string }> } } | undefined) => {
        if (chrome.runtime.lastError || !r) return reply({ ok: false, error: chrome.runtime.lastError?.message ?? "No answer from the extension" });
        if (!r.ok || !r.data) return reply({ ok: false, error: r.error ?? "Not saved" });
        reply({ ok: true, count: cards.length, saved: r.data.results.filter((x) => x.status === "success").length });
      });
      return true;
    }
    return;
  });
}
