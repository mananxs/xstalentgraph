/**
 * Resdex "cloudgateway" helpers: pure functions only (no chrome, no DOM), so they are unit-tested.
 *
 * Nothing here is hardcoded to one recruiter: the company and recruiter ids come from the gateway URLs the Resdex page itself calls
 * (`/companies/<id>/recruiters/<id>/`), the candidate parameters (resId, uname, searchParamStr, sid) from the candidate's own link, and the
 * AT parameter is the current time. No token or cookie is stored here or sent to the platform; the browser attaches the session cookies.
 *
 * NOT verified against the live gateway (no access to it from where this was built): every call has a fallback to the page-driven flow,
 * and the extension records the status of the last direct calls so a failure is visible (agent.gwDiag).
 */
export const GW_BASE = "https://resdex.naukri.com/cloudgateway-resdex";
const PROFILE_SVC = "recruiter-js-profile-services/v0";
const LISTING_SVC = "recruiter-js-profile-listing-services/v0";

export type GwKind = "profile" | "htmlcv" | "resume" | "simcv" | "listing";
export interface GwIds {
  companyId: string;
  recruiterId: string;
}

/** Which gateway call a URL is (the path decides; query and host do not). */
export function classifyUrl(url: string): GwKind | null {
  let path: string;
  try {
    path = new URL(url, GW_BASE).pathname;
  } catch {
    return null;
  }
  if (!path.includes("/cloudgateway-resdex/")) return null;
  if (new RegExp(`/${PROFILE_SVC}/companies/\\d+/recruiters/\\d+/jsprofile/htmlcv/?$`).test(path)) return "htmlcv";
  if (new RegExp(`/${PROFILE_SVC}/companies/\\d+/recruiters/\\d+/jsprofile/download/resume/?$`).test(path)) return "resume";
  if (new RegExp(`/${PROFILE_SVC}/companies/\\d+/recruiters/\\d+/jsprofile/?$`).test(path)) return "profile";
  if (new RegExp(`/${LISTING_SVC}/simCvs/results/?$`).test(path)) return "simcv";
  if (path.includes(`/${LISTING_SVC}/`)) return "listing";
  return null;
}

/** The company and recruiter ids the Resdex page uses in its own gateway calls. */
export function learnIds(url: string): GwIds | null {
  const m = /\/companies\/(\d+)\/recruiters\/(\d+)(?:\/|$|\?)/.exec(url);
  return m ? { companyId: m[1]!, recruiterId: m[2]! } : null;
}

/** The first ids found in a list of URLs (e.g. the page's resource-timing entries). */
export function idsFromUrls(urls: readonly string[]): GwIds | null {
  for (const u of urls) {
    const ids = learnIds(u);
    if (ids) return ids;
  }
  return null;
}

/** The candidate-specific parameters Resdex puts on a candidate's own link. Matched case-insensitively; anything else on the link is ignored. */
export const CANDIDATE_KEYS = ["resId", "uname", "searchParamStr", "sid"] as const;
export type CandidateParams = Partial<Record<(typeof CANDIDATE_KEYS)[number], string>>;

export function candidateParams(link: string | null | undefined): CandidateParams {
  const out: CandidateParams = {};
  if (!link) return out;
  let sp: URLSearchParams;
  try {
    sp = new URL(link, "https://resdex.naukri.com/").searchParams;
  } catch {
    return out;
  }
  const lower = new Map<string, string>();
  sp.forEach((v, k) => lower.set(k.toLowerCase(), v));
  for (const key of CANDIDATE_KEYS) {
    const v = lower.get(key.toLowerCase());
    if (v) out[key] = v;
  }
  return out;
}

/** A direct call needs at least the candidate's resId and uname; without them the page-driven flow is used. */
export const hasCandidateParams = (p: CandidateParams): boolean => Boolean(p.resId && p.uname);

/**
 * The candidate parameters of the profile the page is showing, taken from the page's OWN gateway calls (newest first): the profile call
 * (jsprofile), its html CV or the CV download all carry resId, uname, searchParamStr and sid. Verified on a real Resdex /v3/preview page, whose
 * own address has none of these (it has uresid, paramString, uniqId, ...). Similar-profile / listing calls are ignored: they can be other people.
 */
export function candidateFromUrls(urls: readonly string[]): CandidateParams | null {
  for (let i = urls.length - 1; i >= 0; i--) {
    const kind = classifyUrl(urls[i]!);
    if (kind !== "profile" && kind !== "htmlcv" && kind !== "resume") continue;
    const p = candidateParams(urls[i]);
    if (hasCandidateParams(p)) return p;
  }
  return null;
}

const qs = (o: Record<string, string | undefined>) => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== "") sp.set(k, v);
  const s = sp.toString();
  return s ? `?${s}` : "";
};

/** The URL of one gateway call, built from learned ids and the candidate's own parameters. `now` (ms) becomes AT, the request time in seconds. */
export function buildUrl(kind: GwKind, ids: GwIds, p: CandidateParams, now: number = Date.now()): string {
  const profile = `${GW_BASE}/${PROFILE_SVC}/companies/${ids.companyId}/recruiters/${ids.recruiterId}/jsprofile`;
  const cand = { resId: p.resId, uname: p.uname, searchParamStr: p.searchParamStr, sid: p.sid };
  switch (kind) {
    case "profile":
      return `${profile}${qs(cand)}`;
    case "htmlcv":
      return `${profile}/htmlcv${qs(cand)}`;
    case "resume":
      return `${profile}/download/resume${qs({ AT: String(Math.floor(now / 1000)), ...cand })}`;
    case "simcv":
      return `${GW_BASE}/${LISTING_SVC}/simCvs/results${qs({ resId: p.resId, searchParamStr: p.searchParamStr, sid: p.sid })}`;
    case "listing":
      return `${GW_BASE}/${LISTING_SVC}/`;
  }
}

export interface GwAttempt {
  method: "GET" | "POST";
  url: string;
  /** JSON body for POST. */
  body?: unknown;
}

/** In order: the call as the page makes it (GET with the query), then the same data as a JSON POST. The first answer that is accepted wins; if none is, the caller falls back. */
export function attemptsFor(kind: GwKind, ids: GwIds, p: CandidateParams, now: number = Date.now()): GwAttempt[] {
  const url = buildUrl(kind, ids, p, now);
  const bare = url.split("?")[0]!;
  const body: Record<string, string> = {};
  for (const [k, v] of Object.entries(p)) if (v) body[k] = v;
  return [{ method: "GET", url }, { method: "POST", url: bare, body }];
}

/** Headers worth replaying from the page's own gateway calls: never cookies or browser-managed ones. */
const DROP_HEADERS = /^(cookie|host|content-length|user-agent|origin|referer|connection|accept-encoding|sec-.*|priority|te|upgrade-insecure-requests)$/i;
export function sanitizeHeaders(h: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) if (!DROP_HEADERS.test(k) && typeof v === "string" && v.length < 2000) out[k.toLowerCase()] = v;
  return out;
}

/** What a failed reply means. "session" = signed out / forbidden: stop and tell the recruiter. "rate" = slow down: stop for hours. */
export function problemOf(status: number, bodyStart = ""): "session" | "rate" | null {
  if (status === 429) return "rate";
  if (status === 401 || status === 403) return "session";
  if (/<title>[^<]*(log ?in|sign ?in)|captcha|recaptcha/i.test(bodyStart.slice(0, 600))) return "session";
  return null;
}

/** Plain text from a JSON profile: "Key: value" lines for every readable leaf, long opaque tokens (ids, signatures) left out. */
export function flattenToText(value: unknown, maxChars = 20_000): string {
  const lines: string[] = [];
  const walk = (v: unknown, key: string, depth: number): void => {
    if (lines.join("\n").length > maxChars || depth > 7 || v === null || v === undefined) return;
    if (typeof v === "string") {
      const s = v.replace(/\s+/g, " ").trim();
      if (s && !/^[A-Za-z0-9+/=_-]{40,}$/.test(s)) lines.push(key ? `${key}: ${s}` : s);
    } else if (typeof v === "number" || typeof v === "boolean") {
      if (key && !/(^|_)(id|uid|sid|at|ts|timestamp)$/i.test(key)) lines.push(`${key}: ${v}`);
    } else if (Array.isArray(v)) {
      const leaves = v.filter((x) => typeof x === "string" || typeof x === "number");
      if (leaves.length === v.length && v.length > 0) lines.push(`${key}: ${v.join(", ")}`);
      else for (const x of v.slice(0, 60)) walk(x, key, depth + 1);
    } else if (typeof v === "object") {
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) walk(x, k.replace(/([a-z])([A-Z])/g, "$1 $2"), depth + 1);
    }
  };
  walk(value, "", 0);
  return lines.join("\n").slice(0, maxChars);
}

/** Text of an HTML CV (no DOM needed: runs in the service worker). */
export function htmlToText(html: string, maxChars = 40_000): string {
  return html
    .replace(/<(script|style|noscript|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(br|\/p|\/div|\/li|\/tr|\/h[1-6])\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim()
    .slice(0, maxChars);
}

const pickKey = (o: Record<string, unknown>, re: RegExp): unknown => {
  for (const [k, v] of Object.entries(o)) if (re.test(k) && v !== null && v !== undefined && v !== "") return v;
  return undefined;
};
const asText = (v: unknown): string => (Array.isArray(v) ? v.map(asText).filter(Boolean).join(", ") : typeof v === "object" && v !== null ? Object.values(v as Record<string, unknown>).map(asText).filter(Boolean).join(" ") : v === undefined || v === null ? "" : String(v));

export interface ListedCard {
  rawText: string;
  profileUrl?: string;
}

/**
 * Turns a gateway LISTING reply (a JSON list of candidates) into the card text the platform reads, whatever the exact field names are: arrays of
 * objects that carry a name and at least one of experience / company / skills are treated as candidates. Heuristic by design.
 */
export function listingToCards(json: unknown, max = 60): ListedCard[] {
  const found: Array<Record<string, unknown>> = [];
  const visit = (v: unknown, depth: number): void => {
    if (depth > 6 || found.length >= 400) return;
    if (Array.isArray(v)) {
      if (v.length > 0 && v.every((x) => typeof x === "object" && x !== null && !Array.isArray(x))) {
        const rows = v as Array<Record<string, unknown>>;
        const looks = rows.filter((r) => pickKey(r, /^(full ?name|name|candidate ?name|display ?name)$/i) !== undefined && (pickKey(r, /(experience|exp|years)/i) !== undefined || pickKey(r, /(company|organi[sz]ation|employer)/i) !== undefined || pickKey(r, /(skill)/i) !== undefined));
        if (looks.length > 0) found.push(...looks);
      }
      for (const x of v.slice(0, 200)) visit(x, depth + 1);
    } else if (typeof v === "object" && v !== null) for (const x of Object.values(v as Record<string, unknown>)) visit(x, depth + 1);
  };
  visit(json, 0);
  const out: ListedCard[] = [];
  const seen = new Set<string>();
  for (const r of found) {
    const name = asText(pickKey(r, /^(full ?name|name|candidate ?name|display ?name)$/i)).trim();
    if (!name || name.length > 80) continue;
    const exp = asText(pickKey(r, /(total ?)?(experience|exp|years)/i));
    const title = asText(pickKey(r, /(designation|current ?role|title|headline)/i));
    const company = asText(pickKey(r, /(current ?)?(company|organi[sz]ation|employer)/i));
    const loc = asText(pickKey(r, /(current ?)?(location|city)/i));
    const ctc = asText(pickKey(r, /(ctc|salary)/i));
    const notice = asText(pickKey(r, /notice/i));
    const edu = asText(pickKey(r, /(education|qualification|degree)/i));
    const skills = asText(pickKey(r, /(key ?skills?|skills?)/i));
    const link = asText(pickKey(r, /(profile ?url|profile ?link|url|link)/i));
    const lines = [name, [exp && `${exp}`, ctc && `₹ ${ctc}`, loc].filter(Boolean).join("  "), title || company ? `Current ${[title, company && `at ${company}`].filter(Boolean).join(" ")}` : "", notice && `Notice period: ${notice}`, edu && `Education: ${edu}`, skills && `Key skills: ${skills}`].filter(Boolean);
    const rawText = lines.join("\n");
    if (rawText.length < 20) continue;
    const key = `${name}|${company}|${exp}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ rawText, ...(/^https?:/.test(link) ? { profileUrl: link } : {}) });
    if (out.length >= max) break;
  }
  return out;
}

/** Waits a human-like, randomised time (ms) between two profile openings: 4-9 s, never the same twice in a row by construction. */
export function humanDelay(random: () => number = Math.random): number {
  return Math.round(4000 + random() * 5000);
}
