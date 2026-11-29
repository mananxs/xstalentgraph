import { createLogger } from "@/server/logger";
import { parseSerpItems } from "./apifySerp";
import type { DiscoveryJobInput, DiscoveryResult, SearchProvider, SerpCandidate } from "./types";
import { primaryLocation } from "@/shared/locations";
import { buildMicroQueries } from "./xrayQueries";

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

export interface FreeXrayOptions {
  /** Fast JSON search APIs (free tiers). Each one is used only when its key is given. They are the Vercel-safe route. */
  exaApiKey?: string;
  tavilyApiKey?: string;
  firecrawlApiKey?: string;
  braveApiKey?: string;
  /** Requests in flight at once for the JSON APIs. Default 4. */
  concurrency?: number;
  /** Timeout of one API request. Default 8000 ms. */
  requestTimeoutMs?: number;
  /** Total time the free search may take, scrapers included, so the Apify top-up and scoring keep their share of the function's time. Default 25000 ms. */
  budgetMs?: number;
  /** Most queries sent to the JSON APIs per run (free tiers are small). Default 30. */
  apiMaxQueries?: number;
  now?: () => number;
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

  /** The free JSON search APIs whose keys are set. */
  private apiEngines(): ApiEngine[] {
    const o = this.options;
    const timeout = (left: number) => AbortSignal.timeout(Math.max(500, Math.min(o.requestTimeoutMs ?? 8000, left)));
    const json = async (res: Response): Promise<unknown> => {
      if (!res.ok) throw new ApiFail(res.status, (await res.text().catch(() => "")).slice(0, 120));
      return res.json().catch(() => null);
    };
    const rows = (list: unknown, map: (r: Record<string, unknown>) => RawResult): RawResult[] =>
      Array.isArray(list) ? list.filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null).map(map).filter((r) => r.url) : [];
    const str = (v: unknown): string => (typeof v === "string" ? v : "");
    const out: ApiEngine[] = [];
    const add = (name: string, label: string, search: ApiEngine["search"], minGapMs = 0): void => {
      out.push({ name, label, search, minGapMs, nextSlot: 0, queries: 0, profiles: 0, errors: 0, strikes: 0, off: false, lastError: "" });
    };
    if (o.exaApiKey) {
      add("exa", "Exa", async (query, left) => {
        const res = await this.fetchImpl("https://api.exa.ai/search", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-api-key": o.exaApiKey!, Authorization: `Bearer ${o.exaApiKey}` },
          body: JSON.stringify({ query: plainQuery(query), numResults: 10, includeDomains: ["linkedin.com"], type: "auto" }),
          signal: timeout(left),
        });
        const body = (await json(res)) as { results?: unknown } | null;
        return rows(body?.results, (r) => ({ title: str(r.title), url: str(r.url), description: str(r.text) || str(r.summary) || (Array.isArray(r.highlights) ? r.highlights.join(" ") : "") }));
      });
    }
    if (o.tavilyApiKey) {
      add("tavily", "Tavily", async (query, left) => {
        const res = await this.fetchImpl("https://api.tavily.com/search", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${o.tavilyApiKey}` },
          body: JSON.stringify({ api_key: o.tavilyApiKey, query: plainQuery(query), max_results: 10, include_domains: ["linkedin.com"] }),
          signal: timeout(left),
        });
        const body = (await json(res)) as { results?: unknown } | null;
        return rows(body?.results, (r) => ({ title: str(r.title), url: str(r.url), description: str(r.content) }));
      });
    }
    if (o.firecrawlApiKey) {
      add("firecrawl", "Firecrawl", async (query, left) => {
        const res = await this.fetchImpl("https://api.firecrawl.dev/v1/search", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${o.firecrawlApiKey}` },
          body: JSON.stringify({ query, limit: 10 }),
          signal: timeout(left),
        });
        const body = (await json(res)) as { data?: unknown } | null;
        return rows(body?.data, (r) => ({ title: str(r.title), url: str(r.url), description: str(r.description) || str(r.snippet) }));
      });
    }
    if (o.braveApiKey) {
      // Brave's free plan allows about one request a second, so its requests are spaced 1.1 s apart (the other engines are not delayed).
      add("brave", "Brave", async (query, left) => {
        const res = await this.fetchImpl(`https://api.search.brave.com/res/v1/web/search?${new URLSearchParams({ q: query, count: "10" })}`, {
          headers: { Accept: "application/json", "X-Subscription-Token": o.braveApiKey! },
          signal: timeout(left),
        });
        const body = (await json(res)) as { web?: { results?: unknown } } | null;
        return rows(body?.web?.results, (r) => ({ title: str(r.title), url: str(r.url), description: str(r.description) }));
      }, 1100);
    }
    return out;
  }

  /** Adds parsed results to `found`; returns the candidates that are new or got more text. */
  private merge(results: RawResult[], query: string, found: Map<string, SerpCandidate>, maxCandidates: number, fresh: SerpCandidate[]): number {
    let added = 0;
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
    return added;
  }

  async discover(
    job: DiscoveryJobInput,
    maxCandidates: number,
    onNewCandidates?: (candidates: SerpCandidate[]) => Promise<void>,
    beforeRun?: () => Promise<void>,
  ): Promise<DiscoveryResult> {
    const now = this.options.now ?? Date.now;
    const deadline = now() + (this.options.budgetMs ?? 25_000);
    const queries = buildMicroQueries(job, { maxQueries: this.options.maxQueries ?? 100 });
    const where = primaryLocation(job.locations);
    const abroad = where.known && where.countryCode !== null && where.countryCode !== "IN";
    this.region = abroad ? "wt-wt" : "in-en";
    const found = new Map<string, SerpCandidate>(); // insertion order = rank order
    const queriesTried: string[] = [];
    const resultsPerQuery: number[] = [];
    const flush = async (fresh: SerpCandidate[]): Promise<void> => {
      // Outside any try block on purpose: a failure here is the recruiter pressing Stop, or a real saving error.
      if (fresh.length > 0 && onNewCandidates) await onNewCandidates(fresh);
    };

    // ── 1. JSON APIs: concurrent, short timeouts, no sleeps (the route that works from Vercel).
    const apis = this.apiEngines();
    if (apis.length > 0) {
      const apiQueries = queries.slice(0, Math.max(1, this.options.apiMaxQueries ?? 30));
      const width = Math.max(1, this.options.concurrency ?? 4);
      let cursor = 0;
      while (cursor < apiQueries.length && found.size < maxCandidates && now() < deadline && apis.some((a) => !a.off)) {
        if (beforeRun) await beforeRun(); // Pause waits here; Stop throws here
        const wave = apiQueries.slice(cursor, cursor + width);
        const base = cursor;
        cursor += wave.length;
        const answers = await Promise.all(wave.map((query, i) => this.askApis(apis, base + i, query, deadline, now)));
        const fresh: SerpCandidate[] = [];
        wave.forEach((query, i) => {
          const results = answers[i];
          if (!results) return;
          queriesTried.push(query);
          resultsPerQuery.push(this.merge(results, query, found, maxCandidates, fresh));
        });
        await flush(fresh);
      }
      this.notes.push(
        `Free search APIs: ${apis.map((a) => `${a.label} ${a.queries} queries, ${a.profiles} profiles${a.errors ? `, ${a.errors} failed${a.lastError ? ` (${a.lastError})` : ""}` : ""}${a.off ? ", stopped" : ""}`).join("; ")}. ${found.size} unique profiles.`,
      );
    }

    // ── 2. Scraping engines (Bing / DuckDuckGo / SearXNG): opt-in, sequential and polite, and only with the time that is left.
    const engines = found.size < maxCandidates ? this.engines() : [];
    for (const query of queries) {
      if (engines.length === 0 || found.size >= maxCandidates || now() >= deadline) break;
      const live = engines.filter((e) => !e.off);
      if (live.length === 0) break; // every free engine is rate limited: keep what we have, Apify tops up
      if (beforeRun) await beforeRun();
      if (queriesTried.includes(query)) continue;

      queriesTried.push(query);
      const fresh: SerpCandidate[] = [];
      let added = 0;
      for (const engine of live) {
        if (now() >= deadline) break;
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
          }
          continue;
        }
        engine.blocks = 0;
        added += this.merge(results, query, found, maxCandidates, fresh);
      }
      resultsPerQuery.push(added);
      await flush(fresh);
    }
    if (found.size === 0 && queriesTried.length > 0 && this.notes.length === 0) {
      this.notes.push(`The free search tried ${queriesTried.length} queries and got no LinkedIn profiles back.`);
    }
    if (apis.length === 0 && engines.length === 0) {
      this.notes.push("No free search is configured: set EXA_API_KEY, TAVILY_API_KEY, FIRECRAWL_API_KEY or BRAVE_SEARCH_API_KEY (free tiers) in the environment.");
    }
    log.info({ found: found.size, queries: queriesTried.length, notes: this.notes }, "free x-ray discovery done");
    return { candidates: [...found.values()], queriesTried, resultsPerQuery };
  }

  /**
   * One query to the JSON APIs: the engine whose turn it is (round robin, so free quotas are shared), then the others if it fails.
   * Returns null when nobody could answer. Never throws.
   */
  private async askApis(apis: ApiEngine[], index: number, query: string, deadline: number, now: () => number): Promise<RawResult[] | null> {
    const live = apis.filter((a) => !a.off);
    if (live.length === 0) return null;
    for (let k = 0; k < live.length; k++) {
      const engine = live[(index + k) % live.length]!;
      if (engine.off) continue;
      const left = deadline - now();
      if (left < 500) return null;
      try {
        if (engine.minGapMs > 0) {
          // Reserve the next free slot synchronously, then wait for it.
          const slot = Math.max(now(), engine.nextSlot);
          engine.nextSlot = slot + engine.minGapMs;
          const wait = slot - now();
          if (wait > 0) {
            if (wait > left - 500) continue; // not enough time left for this engine
            await this.sleep(wait);
          }
        }
        engine.queries += 1;
        const results = await engine.search(query, deadline - now());
        engine.strikes = 0;
        engine.profiles += results.filter((r) => /linkedin\.com\/in\//i.test(r.url)).length;
        return results;
      } catch (error) {
        engine.errors += 1;
        const status = error instanceof ApiFail ? error.status : 0;
        engine.lastError = status ? `HTTP ${status}` : error instanceof Error && error.name === "TimeoutError" ? "timeout" : "network error";
        engine.strikes += 1;
        // A wrong key or a used-up free quota will not fix itself during the run: stop asking this engine at once.
        if ([401, 402, 403, 429].includes(status) || engine.strikes >= 3) engine.off = true;
        log.warn({ engine: engine.name, err: engine.lastError }, "free search API failed");
      }
    }
    return null;
  }
}

class ApiFail extends Error {
  constructor(readonly status: number, detail: string) {
    super(`HTTP ${status} ${detail}`);
  }
}

interface ApiEngine {
  name: string;
  label: string;
  search: (query: string, msLeft: number) => Promise<RawResult[]>;
  /** Minimum gap between this engine's requests (Brave's free plan: 1 per second). */
  minGapMs: number;
  nextSlot: number;
  queries: number;
  profiles: number;
  errors: number;
  strikes: number;
  off: boolean;
  lastError: string;
}

/** The X-ray query as plain words, for engines that do not understand operators: no site:, no -intitle:, no OR groups. */
export function plainQuery(query: string): string {
  const words = query
    .replace(/\bsite:\S+/gi, " ")
    .replace(/-\w+:"[^"]*"/g, " ")
    .replace(/-\w+:\S+/g, " ")
    .replace(/\bOR\b/g, " ")
    .replace(/[()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return `LinkedIn profile ${words}`.slice(0, 380);
}

/** True when at least one free search route is configured (used to decide whether a LinkedIn run can start without Apify). */
export function freeSearchConfigured(env: { ENABLE_DDG_XRAY?: boolean; ENABLE_BING_XRAY?: boolean; SEARXNG_BASE_URL?: string; EXA_API_KEY?: string; TAVILY_API_KEY?: string; FIRECRAWL_API_KEY?: string; BRAVE_SEARCH_API_KEY?: string }): boolean {
  return Boolean(env.EXA_API_KEY || env.TAVILY_API_KEY || env.FIRECRAWL_API_KEY || env.BRAVE_SEARCH_API_KEY || env.SEARXNG_BASE_URL || env.ENABLE_DDG_XRAY || env.ENABLE_BING_XRAY);
}
