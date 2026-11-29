import { createLogger } from "@/server/logger";
import { parseSerpItems } from "./apifySerp";
import type { DiscoveryJobInput, DiscoveryResult, SearchProvider, SerpCandidate } from "./types";
import { buildMicroQueries, OVERSEAS } from "./xrayQueries";

/**
 * FREE LinkedIn discovery: the same Google-style X-Ray queries as the Apify provider (xrayQueries.ts), run against engines that cost no credits:
 *   - DuckDuckGo's HTML endpoint (ENABLE_DDG_XRAY, on by default)
 *   - an optional SearXNG instance with the JSON format enabled (SEARXNG_BASE_URL)
 * Every result is turned into the exact SerpCandidate shape through the SAME parser the Apify provider uses (`parseSerpItems`), so a person
 * found here and a person found by Apify look identical downstream (saved by upsertSerpCandidates as a `linkedin` candidate, scored the same).
 *
 * Polite by design, because these are free public services: one request at a time, a random pause between requests, rotating User-Agents, and
 * it backs off and then gives up on an engine that rate-limits or shows a bot check. It NEVER throws for that (the run keeps whatever was found
 * and the Apify top-up still runs); it only rethrows what `beforeRun` / `onNewCandidates` throw (the recruiter's Stop button).
 */
const log = createLogger("free-xray");

export const USER_AGENTS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
  "Mozilla/5.0 (X11; Linux x86_64; rv:125.0) Gecko/20100101 Firefox/125.0",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:125.0) Gecko/20100101 Firefox/125.0",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36",
];

const DDG_URL = "https://html.duckduckgo.com/html/";
const DEFAULT_MIN_DELAY_MS = 2500;
const DEFAULT_MAX_DELAY_MS = 6000;
/** After this many blocked answers in a row an engine is dropped for the rest of the run. */
const MAX_CONSECUTIVE_BLOCKS = 2;
const BACKOFF_MS = 20_000;

export interface FreeXrayOptions {
  /** Bing HTML. Default true (it is tried first: DuckDuckGo often refuses cloud servers). */
  bing?: boolean;
  /** DuckDuckGo HTML. Default true. */
  ddg?: boolean;
  /** Base URL of a SearXNG instance (JSON format enabled). Omitted = not used. */
  searxngBaseUrl?: string;
  /** Hard cap on queries per run. Default 100. */
  maxQueries?: number;
  minDelayMs?: number;
  maxDelayMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

interface RawResult {
  title: string;
  url: string;
  description: string;
}

const decodeEntities = (text: string): string =>
  text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCharCode(parseInt(n, 16)));
const stripTags = (html: string): string => decodeEntities(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

/** DuckDuckGo wraps links as //duckduckgo.com/l/?uddg=<encoded target>&rut=...; returns the real https URL (or the href itself). */
export function unwrapDdgUrl(href: string): string {
  const raw = decodeEntities(href.trim());
  const wrapped = /[?&]uddg=([^&]+)/.exec(raw);
  if (wrapped?.[1]) {
    try {
      return decodeURIComponent(wrapped[1]);
    } catch {
      return wrapped[1];
    }
  }
  return raw.startsWith("//") ? `https:${raw}` : raw;
}

/** True when DuckDuckGo answered with its bot check instead of results. */
export function looksBlocked(status: number, html: string): boolean {
  return status === 202 || status === 403 || status === 429 || /anomaly-modal|anomaly\.js|unusual traffic|confirm this search was made by a human|are you a robot/i.test(html);
}

/** Reads the results out of DuckDuckGo's HTML page. Tolerant: anything it cannot read is skipped. */
export function parseDdgHtml(html: string): RawResult[] {
  const out: RawResult[] = [];
  const parts = html.split(/class="[^"]*\bresult__a\b[^"]*"/).slice(1);
  for (const part of parts) {
    const href = /href="([^"]+)"/.exec(part.slice(0, 600))?.[1];
    if (!href) continue;
    const title = stripTags(/>([\s\S]*?)<\/a>/.exec(part)?.[1] ?? "");
    const snippetHtml = /class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|td|div)>/.exec(part)?.[1] ?? "";
    out.push({ title, url: unwrapDdgUrl(href), description: stripTags(snippetHtml) });
  }
  return out;
}

/** Bing wraps result links as https://www.bing.com/ck/a?...&u=a1<base64url of the real URL>&...; returns the real URL (or the href itself). */
export function unwrapBingUrl(href: string): string {
  const raw = decodeEntities(href.trim());
  const wrapped = /[?&]u=a1([A-Za-z0-9_-]+)/.exec(raw);
  if (wrapped?.[1]) {
    try {
      const url = Buffer.from(wrapped[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
      if (/^https?:\/\//i.test(url)) return url;
    } catch {
      /* fall through */
    }
  }
  return raw;
}

/** True when Bing answered with a bot check / error instead of results. */
export function bingLooksBlocked(status: number, html: string): boolean {
  return status === 403 || status === 429 || /captcha|unusual traffic|verify you are a human/i.test(html);
}

/** Reads the results out of Bing's HTML page (<li class="b_algo">). Tolerant: anything it cannot read is skipped. */
export function parseBingHtml(html: string): RawResult[] {
  const out: RawResult[] = [];
  const parts = html.split(/<li[^>]*class="[^"]*\bb_algo\b[^"]*"[^>]*>/).slice(1);
  for (const part of parts) {
    const block = part.split(/<\/li>/)[0] ?? part;
    const link = /<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block);
    if (!link?.[1]) continue;
    const snippetHtml = /<p[^>]*>([\s\S]*?)<\/p>/.exec(block)?.[1] ?? /class="[^"]*\bb_caption\b[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(block)?.[1] ?? "";
    out.push({ title: stripTags(link[2] ?? ""), url: unwrapBingUrl(link[1]), description: stripTags(snippetHtml) });
  }
  return out;
}

/** Reads SearXNG's JSON answer: { results: [{ url, title, content }] }. */
export function parseSearxJson(body: unknown): RawResult[] {
  const rows = typeof body === "object" && body !== null && Array.isArray((body as { results?: unknown }).results) ? (body as { results: unknown[] }).results : [];
  const out: RawResult[] = [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) continue;
    const r = row as Record<string, unknown>;
    const url = typeof r.url === "string" ? r.url : "";
    if (!url) continue;
    out.push({ url, title: typeof r.title === "string" ? r.title : "", description: typeof r.content === "string" ? r.content : "" });
  }
  return out;
}

type EngineName = "bing" | "duckduckgo" | "searxng";
interface Engine {
  name: EngineName;
  blocks: number;
  off: boolean;
  /** Returns the results, or "blocked" when the engine asked us to slow down / is not usable. */
  search(query: string): Promise<RawResult[] | "blocked">;
}

export class FreeXraySearchProvider implements SearchProvider {
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private requests = 0;
  /** DuckDuckGo region: India for Indian jobs (the default market), none ("wt-wt") when the job is abroad. */
  private region = "in-en";
  /** Problems worth showing the recruiter (an engine that was rate limited and dropped). Successes are never listed. */
  readonly notes: string[] = [];

  constructor(private readonly options: FreeXrayOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.random = options.random ?? Math.random;
  }

  private userAgent(): string {
    return USER_AGENTS[this.requests % USER_AGENTS.length]!;
  }

  private async pause(): Promise<void> {
    if (this.requests === 0) return;
    const min = this.options.minDelayMs ?? DEFAULT_MIN_DELAY_MS;
    const max = Math.max(min, this.options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS);
    await this.sleep(Math.round(min + this.random() * (max - min)));
  }

  private engines(): Engine[] {
    const list: Engine[] = [];
    if (this.options.bing !== false) {
      list.push({
        name: "bing",
        blocks: 0,
        off: false,
        search: async (query) => {
          const url = `https://www.bing.com/search?${new URLSearchParams({ q: query, count: "30", setlang: "en", mkt: this.region === "in-en" ? "en-IN" : "en-US" })}`;
          const response = await this.fetchImpl(url, {
            headers: { "User-Agent": this.userAgent(), "Accept-Language": "en-US,en;q=0.9", Accept: "text/html,application/xhtml+xml" },
            signal: AbortSignal.timeout(20_000),
          });
          const html = await response.text().catch(() => "");
          if (bingLooksBlocked(response.status, html) || !response.ok) return "blocked";
          return parseBingHtml(html);
        },
      });
    }
    if (this.options.ddg !== false) {
      list.push({
        name: "duckduckgo",
        blocks: 0,
        off: false,
        search: async (query) => {
          const response = await this.fetchImpl(DDG_URL, {
            method: "POST",
            headers: { "User-Agent": this.userAgent(), "Content-Type": "application/x-www-form-urlencoded", "Accept-Language": "en-IN,en;q=0.9", Accept: "text/html", Referer: "https://html.duckduckgo.com/" },
            body: new URLSearchParams({ q: query, kl: this.region }),
            signal: AbortSignal.timeout(20_000),
          });
          const html = await response.text().catch(() => "");
          if (looksBlocked(response.status, html) || !response.ok) return "blocked";
          return parseDdgHtml(html);
        },
      });
    }
    const base = this.options.searxngBaseUrl?.trim().replace(/\/+$/, "");
    if (base) {
      list.push({
        name: "searxng",
        blocks: 0,
        off: false,
        search: async (query) => {
          const url = `${base}/search?${new URLSearchParams({ q: query, format: "json", language: "en", safesearch: "0" })}`;
          const response = await this.fetchImpl(url, { headers: { "User-Agent": this.userAgent(), Accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
          if (response.status === 403 || response.status === 429 || response.status === 404) return "blocked"; // JSON disabled, or limited
          if (!response.ok) return "blocked";
          return parseSearxJson(await response.json().catch(() => null));
        },
      });
    }
    return list;
  }

  async discover(
    job: DiscoveryJobInput,
    maxCandidates: number,
    onNewCandidates?: (candidates: SerpCandidate[]) => Promise<void>,
    beforeRun?: () => Promise<void>,
  ): Promise<DiscoveryResult> {
    const queries = buildMicroQueries(job, { maxQueries: this.options.maxQueries ?? 100 });
    const abroad = job.locations.some((l) => OVERSEAS.some((c) => [...c.names, ...c.aliases.map((a) => a.toLowerCase())].includes(l.split(/[,/]/)[0]!.trim().toLowerCase())));
    this.region = abroad ? "wt-wt" : "in-en";
    const engines = this.engines();
    const found = new Map<string, SerpCandidate>(); // insertion order = rank order
    const queriesTried: string[] = [];
    const resultsPerQuery: number[] = [];
    if (engines.length === 0) return { candidates: [], queriesTried, resultsPerQuery };

    for (const query of queries) {
      if (found.size >= maxCandidates) break;
      const live = engines.filter((e) => !e.off);
      if (live.length === 0) break; // every free engine is rate limited: keep what we have, Apify tops up
      if (beforeRun) await beforeRun(); // Pause waits here; Stop throws here (deliberately not caught)

      queriesTried.push(query);
      const fresh: SerpCandidate[] = [];
      let added = 0;
      for (const engine of live) {
        await this.pause();
        this.requests += 1;
        let results: RawResult[] | "blocked";
        try {
          results = await engine.search(query);
        } catch (error) {
          log.warn({ engine: engine.name, err: error instanceof Error ? error.message : String(error) }, "free x-ray request failed");
          results = "blocked";
        }
        if (results === "blocked") {
          engine.blocks += 1;
          if (engine.blocks >= MAX_CONSECUTIVE_BLOCKS) {
            engine.off = true;
            this.notes.push(`${engine.name === "duckduckgo" ? "DuckDuckGo" : engine.name === "bing" ? "Bing" : "SearXNG"} limited the free search, so it was stopped for this run.`);
            log.warn({ engine: engine.name }, "free x-ray engine switched off for this run");
          } else {
            await this.sleep(BACKOFF_MS); // one grace retry of the NEXT query after a cool-down
          }
          continue;
        }
        engine.blocks = 0;
        // Same parser as the Apify provider: only real /in/ profiles survive, name / headline / location come from the title and snippet.
        const parsed = parseSerpItems([{ searchQuery: { term: query }, organicResults: results.map((r) => ({ title: r.title, url: r.url, description: r.description })) }]);
        for (const candidate of parsed) {
          const known = found.get(candidate.linkedinId);
          if (known) {
            if (candidate.snippet && !known.snippet.includes(candidate.snippet)) {
              known.snippet = `${known.snippet} ${candidate.snippet}`.trim().slice(0, 3000);
              if (!fresh.includes(known)) fresh.push(known);
            }
            continue;
          }
          if (found.size >= maxCandidates) break;
          found.set(candidate.linkedinId, candidate);
          fresh.push(candidate);
          added += 1;
        }
      }
      resultsPerQuery.push(added);
      // Outside any try block on purpose: a failure here is the recruiter pressing Stop, or a real saving error.
      if (fresh.length > 0 && onNewCandidates) await onNewCandidates(fresh);
    }
    if (found.size === 0 && queriesTried.length > 0 && this.notes.length === 0) this.notes.push(`The free search tried ${queriesTried.length} queries and got no LinkedIn profiles back (the search engines may be returning nothing to this server).`);
    log.info({ found: found.size, queries: queriesTried.length, notes: this.notes }, "free x-ray discovery done");
    return { candidates: [...found.values()], queriesTried, resultsPerQuery };
  }
}
