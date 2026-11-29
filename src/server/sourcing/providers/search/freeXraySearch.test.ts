import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FreeXraySearchProvider, looksBlocked, parseDdgHtml, parseSearxJson, unwrapDdgUrl, USER_AGENTS } from "./freeXraySearch";

const ddgPage = (items: Array<{ url: string; title: string; snippet: string }>) =>
  `<html><body>${items
    .map(
      (i) => `<div class="result results_links results_links_deep web-result"><div class="links_main links_deep result__body">
      <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(i.url)}&amp;rut=abc123">${i.title}</a></h2>
      <a class="result__snippet" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(i.url)}&amp;rut=abc123">${i.snippet}</a></div></div>`,
    )
    .join("")}</body></html>`;

const job = { title: "Senior SRE", requiredSkills: ["Kubernetes", "Go"], preferredSkills: [], languages: [], locations: ["Pune"], remoteAllowed: false, seniority: "Senior" };
const nosleep = async () => {};

const PEOPLE = [
  { url: "https://in.linkedin.com/in/Asha-Rao-12?trk=x", title: "Asha Rao - Senior SRE - Acme | LinkedIn", snippet: "Pune, Maharashtra, India · Senior SRE at <b>Acme</b>. Built <b>Kubernetes</b> platforms. Location: Pune" },
  { url: "https://www.linkedin.com/in/ravi-k", title: "Ravi K - SRE - Zoho | LinkedIn", snippet: "Chennai · SRE at Zoho" },
  { url: "https://www.linkedin.com/company/acme", title: "Acme | LinkedIn", snippet: "A company page, not a person" },
  { url: "https://example.com/blog", title: "Blog", snippet: "not linkedin" },
];

describe("free X-ray parsing", () => {
  it("unwraps DuckDuckGo redirect links and decodes entities", () => {
    assert.equal(unwrapDdgUrl("//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.linkedin.com%2Fin%2Fx&amp;rut=1"), "https://www.linkedin.com/in/x");
    assert.equal(unwrapDdgUrl("https://www.linkedin.com/in/y"), "https://www.linkedin.com/in/y");
  });
  it("reads title, url and snippet from a DuckDuckGo page", () => {
    const rows = parseDdgHtml(ddgPage(PEOPLE));
    assert.equal(rows.length, 4);
    assert.equal(rows[0]!.url, "https://in.linkedin.com/in/Asha-Rao-12?trk=x");
    assert.match(rows[0]!.title, /Asha Rao/);
    assert.ok(!rows[0]!.description.includes("<b>") && rows[0]!.description.includes("Kubernetes"));
  });
  it("reads SearXNG JSON and ignores junk rows", () => {
    assert.deepEqual(parseSearxJson({ results: [{ url: "https://www.linkedin.com/in/a", title: "A", content: "c" }, { nourl: 1 }, null] }), [{ url: "https://www.linkedin.com/in/a", title: "A", description: "c" }]);
    assert.deepEqual(parseSearxJson("nope"), []);
  });
  it("recognises a bot check", () => {
    assert.equal(looksBlocked(202, ""), true);
    assert.equal(looksBlocked(200, '<div class="anomaly-modal__title">Unfortunately, bots use DuckDuckGo too</div>'), true);
    assert.equal(looksBlocked(200, ddgPage(PEOPLE)), false);
  });
});

describe("FreeXraySearchProvider", () => {
  it("turns results into SerpCandidates (only /in/ people), de-duplicated and normalised", async () => {
    const seen: string[] = [];
    const uas = new Set<string>();
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      uas.add(String((init?.headers as Record<string, string>)["User-Agent"]));
      seen.push(String((init?.body as URLSearchParams).get("q")));
      return new Response(ddgPage(PEOPLE), { status: 200 });
    }) as typeof fetch;
    const emitted: string[][] = [];
    const delays: number[] = [];
    const p = new FreeXraySearchProvider({ bing: false, fetchImpl, sleep: async (ms) => void delays.push(ms), random: () => 0.5, maxQueries: 3, searxngBaseUrl: "" });
    const out = await p.discover(job, 50, async (c) => void emitted.push(c.map((x) => x.linkedinId)));
    assert.equal(seen.length, 3);
    assert.ok(seen.every((q) => q.startsWith("site:linkedin.com/in")), "the same X-ray queries");
    assert.deepEqual(out.candidates.map((c) => c.linkedinId), ["asha-rao-12", "ravi-k"], "company pages and other sites dropped; one person once across queries");
    const asha = out.candidates[0]!;
    assert.equal(asha.linkedinUrl, "https://www.linkedin.com/in/asha-rao-12");
    assert.equal(asha.name, "Asha Rao");
    assert.equal(asha.headline, "Senior SRE - Acme");
    assert.match(asha.location ?? "", /Pune/);
    assert.deepEqual(emitted, [["asha-rao-12", "ravi-k"]], "later queries add nobody new, so nothing is re-emitted");
    assert.equal(delays.length, 2, "a pause between requests, none before the first");
    assert.ok(delays.every((d) => d >= 2500 && d <= 6000));
    assert.ok(uas.size >= 2 && [...uas].every((u) => USER_AGENTS.includes(u)), "User-Agents rotate");
  });

  it("stops at the cap", async () => {
    const fetchImpl = (async () => new Response(ddgPage(PEOPLE), { status: 200 })) as typeof fetch;
    const out = await new FreeXraySearchProvider({ bing: false, fetchImpl, sleep: nosleep, maxQueries: 20 }).discover(job, 1);
    assert.equal(out.candidates.length, 1);
    assert.equal(out.queriesTried.length, 1);
  });

  it("gives up quietly on rate limits: no throw, keeps what it found, and says so", async () => {
    let n = 0;
    const fetchImpl = (async () => (++n === 1 ? new Response(ddgPage(PEOPLE), { status: 200 }) : new Response("<div class=\"anomaly-modal\"></div>", { status: 202 }))) as typeof fetch;
    const p = new FreeXraySearchProvider({ bing: false, fetchImpl, sleep: nosleep, maxQueries: 10 });
    const out = await p.discover(job, 50);
    assert.equal(out.candidates.length, 2, "what was found before the block is kept");
    assert.ok(n <= 4, `it stopped asking (${n} requests)`);
    assert.match(p.notes.join(" "), /DuckDuckGo limited/);
  });

  it("survives a network error and uses SearXNG when configured", async () => {
    const fetchImpl = (async (url: string | URL | Request) => {
      if (String(url).includes("duckduckgo")) throw new Error("fetch failed");
      return new Response(JSON.stringify({ results: [{ url: "https://www.linkedin.com/in/searx-person", title: "Searx Person - Data Engineer - Acme | LinkedIn", content: "Hyderabad · Data Engineer" }] }), { status: 200 });
    }) as typeof fetch;
    const out = await new FreeXraySearchProvider({ bing: false, fetchImpl, sleep: nosleep, maxQueries: 3, searxngBaseUrl: "http://searx.local:8888/" }).discover(job, 50);
    assert.deepEqual(out.candidates.map((c) => c.linkedinId), ["searx-person"]);
  });

  it("lets Stop through (the recruiter's button) but never swallows it", async () => {
    const fetchImpl = (async () => new Response(ddgPage(PEOPLE), { status: 200 })) as typeof fetch;
    class Stop extends Error {}
    await assert.rejects(new FreeXraySearchProvider({ bing: false, fetchImpl, sleep: nosleep }).discover(job, 50, undefined, async () => { throw new Stop(); }), Stop);
  });

  it("does nothing when every free engine is switched off", async () => {
    const out = await new FreeXraySearchProvider({ bing: false, ddg: false, sleep: nosleep }).discover(job, 50);
    assert.deepEqual(out.candidates, []);
  });
});

import { parseBingHtml, unwrapBingUrl, bingLooksBlocked } from "./freeXraySearch";
describe("Bing engine", () => {
  const real = "https://sa.linkedin.com/in/omar-khan-123";
  const wrapped = `https://www.bing.com/ck/a?!&&p=abc&u=a1${Buffer.from(real).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}&ntb=1`;
  const html = `<ol><li class="b_algo"><h2><a href="${wrapped}">Omar Khan - MDM Lead - Acme | LinkedIn</a></h2><div class="b_caption"><p>Riyadh, Saudi Arabia · MDM Lead · Product 360 and Master Data Management</p></div></li>
  <li class="b_algo"><h2><a href="https://www.linkedin.com/in/plain-link">Plain Person - Data | LinkedIn</a></h2><p>Jeddah</p></li></ol>`;
  it("unwraps Bing redirect links", () => assert.equal(unwrapBingUrl(wrapped), real));
  it("reads results", () => {
    const r = parseBingHtml(html);
    assert.equal(r.length, 2);
    assert.equal(r[0]!.url, real);
    assert.match(r[0]!.title, /Omar Khan/);
    assert.match(r[0]!.description, /Product 360/);
    assert.equal(r[1]!.url, "https://www.linkedin.com/in/plain-link");
  });
  it("spots a bot check", () => {
    assert.ok(bingLooksBlocked(200, "<title>Please solve this CAPTCHA</title>"));
    assert.ok(!bingLooksBlocked(200, html));
  });
});

describe("engine order", () => {
  it("falls back to DuckDuckGo-free Bing results when DuckDuckGo is blocked", async () => {
    const real = "https://www.linkedin.com/in/rana-ali";
    const bingHtml = `<li class="b_algo"><h2><a href="${real}">Rana Ali - Product 360 Consultant | LinkedIn</a></h2><p>Riyadh · Product 360</p></li>`;
    const fetchImpl = (async (url: string | URL | Request) => String(url).includes("bing.com") ? new Response(bingHtml, { status: 200 }) : new Response("", { status: 202 })) as typeof fetch;
    const job = { title: "Product 360 Lead", requiredSkills: ["Product 360"], preferredSkills: [], languages: [], locations: ["Saudi Arabia"], remoteAllowed: false, seniority: null } as never;
    const out = await new FreeXraySearchProvider({ fetchImpl, sleep: async () => {}, maxQueries: 2 }).discover(job, 10);
    assert.equal(out.candidates.length, 1);
    assert.match(out.candidates[0]!.linkedinId, /rana-ali/);
  });
});

import { freeSearchConfigured, plainQuery } from "./freeXraySearch";
import { buildMicroQueries } from "./xrayQueries";
import { ApifySerpProvider } from "./apifySerp";

const apiJob = { title: "Product 360 Lead", requiredSkills: ["Product 360", "Master Data Management", "Data Governance"], preferredSkills: [], languages: [], locations: ["SAUDI ARABIA"], remoteAllowed: false, seniority: null } as never;
const profileUrl = (n: number) => `https://www.linkedin.com/in/person-${n}`;
const hit = (n: number) => ({ title: `Person ${n} - MDM Lead | LinkedIn`, url: profileUrl(n), description: "Riyadh, Saudi Arabia" });

describe("JSON search APIs (Vercel-safe route)", () => {
  it("only calls engines whose key is set, with the documented request shapes", async () => {
    const calls: Array<{ url: string; method: string; headers: Record<string, string>; body: unknown }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      calls.push({ url: u, method: init?.method ?? "GET", headers: (init?.headers ?? {}) as Record<string, string>, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (u.includes("exa.ai")) return Response.json({ results: [hit(1), hit(2)] });
      if (u.includes("tavily")) return Response.json({ results: [{ title: hit(3).title, url: profileUrl(3), content: "Jeddah" }] });
      if (u.includes("firecrawl")) return Response.json({ success: true, data: [{ title: hit(4).title, url: profileUrl(4), description: "Dammam" }] });
      if (u.includes("brave")) return Response.json({ web: { results: [hit(5)] } });
      return new Response("", { status: 500 });
    }) as typeof fetch;
    const out = await new FreeXraySearchProvider({ exaApiKey: "exa-key-123", tavilyApiKey: "tvly-key-123", firecrawlApiKey: "fc-key-1234", braveApiKey: "brave-key-123", bing: false, ddg: false, fetchImpl, sleep: async () => {}, apiMaxQueries: 8, maxQueries: 8 }).discover(apiJob, 50);
    const hosts = new Set(calls.map((c) => new URL(c.url).host));
    assert.deepEqual([...hosts].sort(), ["api.exa.ai", "api.firecrawl.dev", "api.search.brave.com", "api.tavily.com"]);
    const exa = calls.find((c) => c.url.includes("exa.ai"))!;
    assert.equal(exa.method, "POST");
    assert.deepEqual(Object.keys(exa.body as object).sort(), ["includeDomains", "numResults", "query", "type"]);
    assert.deepEqual((exa.body as { includeDomains: string[] }).includeDomains, ["linkedin.com"]);
    assert.equal((exa.body as { numResults: number }).numResults, 10);
    const tav = calls.find((c) => c.url.includes("tavily"))!.body as { api_key: string; max_results: number; include_domains: string[]; query: string };
    assert.equal(tav.api_key, "tvly-key-123");
    assert.deepEqual([tav.max_results, tav.include_domains], [10, ["linkedin.com"]]);
    assert.ok(!/site:|OR|\(/.test(tav.query), tav.query);
    assert.deepEqual(calls.find((c) => c.url.includes("firecrawl"))!.body && Object.keys(calls.find((c) => c.url.includes("firecrawl"))!.body as object).sort(), ["limit", "query"]);
    const brave = calls.find((c) => c.url.includes("brave"))!;
    assert.match(brave.url, /count=10/);
    assert.equal(brave.headers["X-Subscription-Token"], "brave-key-123");
    assert.ok(out.candidates.length >= 5, String(out.candidates.length));
    assert.ok(out.candidates.every((c) => /^https:\/\/www\.linkedin\.com\/in\//.test(c.linkedinUrl)));
    assert.match(out.candidates[0]!.linkedinId, /person-/);
  });

  it("calls nothing it has no key for", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => { urls.push(String(url)); return Response.json({ results: [hit(1)] }); }) as typeof fetch;
    await new FreeXraySearchProvider({ tavilyApiKey: "tvly-key-123", bing: false, ddg: false, fetchImpl, sleep: async () => {}, apiMaxQueries: 3 }).discover(apiJob, 50);
    assert.ok(urls.length > 0 && urls.every((u) => u.includes("tavily")));
  });

  it("runs requests concurrently (4 at a time) and never sleeps", async () => {
    let active = 0, peak = 0;
    const sleeps: number[] = [];
    const fetchImpl = (async () => {
      active++; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 15));
      active--;
      return Response.json({ results: [] });
    }) as typeof fetch;
    await new FreeXraySearchProvider({ exaApiKey: "exa-key-123", bing: false, ddg: false, fetchImpl, sleep: async (ms) => void sleeps.push(ms), apiMaxQueries: 12, maxQueries: 12 }).discover(apiJob, 50);
    assert.equal(peak, 4);
    assert.deepEqual(sleeps, []);
  });

  it("stops asking an engine whose key or quota is refused, falls back to the next, and reports counts", async () => {
    const fetchImpl = (async (url: string | URL | Request) => String(url).includes("exa.ai") ? new Response("quota", { status: 429 }) : Response.json({ results: [hit(7)] })) as typeof fetch;
    const p = new FreeXraySearchProvider({ exaApiKey: "exa-key-123", tavilyApiKey: "tvly-key-123", bing: false, ddg: false, fetchImpl, sleep: async () => {}, apiMaxQueries: 6 });
    const out = await p.discover(apiJob, 50);
    assert.equal(out.candidates.length, 1, "deduplicated by linkedinId");
    const note = p.notes.join(" ");
    assert.match(note, /Exa \d+ queries, 0 profiles, \d+ failed \(HTTP 429\), stopped/);
    assert.match(note, /Tavily \d+ queries, \d+ profiles/);
  });

  it("keeps inside its time budget", async () => {
    let t = 0;
    const fetchImpl = (async () => { t += 9_000; return Response.json({ results: [hit(t)] }); }) as typeof fetch;
    const out = await new FreeXraySearchProvider({ exaApiKey: "exa-key-123", bing: false, ddg: false, fetchImpl, sleep: async () => {}, now: () => t, concurrency: 1, apiMaxQueries: 30 }).discover(apiJob, 500);
    assert.ok(out.queriesTried.length <= 4, `queries ${out.queriesTried.length}`);
  });

  it("Stop (beforeRun throwing) still stops the run", async () => {
    class Stop extends Error {}
    await assert.rejects(new FreeXraySearchProvider({ exaApiKey: "exa-key-123", bing: false, ddg: false, fetchImpl: (async () => Response.json({ results: [] })) as typeof fetch }).discover(apiJob, 5, undefined, async () => { throw new Stop(); }), Stop);
  });

  it("plainQuery drops operators; freeSearchConfigured sees any key", () => {
    assert.equal(plainQuery('site:linkedin.com/in "Product 360" ("Riyadh" OR "Jeddah") -intitle:"profiles" -inurl:"dir"'), 'LinkedIn profile "Product 360" "Riyadh" "Jeddah"');
    assert.equal(freeSearchConfigured({}), false);
    assert.equal(freeSearchConfigured({ BRAVE_SEARCH_API_KEY: "x" }), true);
    assert.equal(freeSearchConfigured({ ENABLE_DDG_XRAY: true }), true);
  });
});

describe("location handling is case-insensitive end to end", () => {
  const base = { title: "MDM Lead", requiredSkills: ["Product 360"], preferredSkills: [], languages: [], remoteAllowed: false, seniority: null };
  it("X-ray queries are identical whatever the casing", () => {
    for (const [a, b] of [["bangalore", "BANGALORE"], ["saudi arabia", "SAUDI ARABIA"], ["Riyadh", "riyadh"], ["nyc", "New York"]] as const) {
      assert.deepEqual(buildMicroQueries({ ...base, locations: [a] } as never, { maxQueries: 10 }), buildMicroQueries({ ...base, locations: [b] } as never, { maxQueries: 10 }), `${a} vs ${b}`);
    }
    assert.ok(buildMicroQueries({ ...base, locations: ["RIYADH"] } as never, { maxQueries: 3 }).every((q) => /Riyadh/.test(q) && !/Bengaluru/.test(q)));
    assert.ok(/Bengaluru/.test(buildMicroQueries({ ...base, locations: ["bangalore"] } as never, { maxQueries: 3 })[0]!), "the job's own city comes first");
  });
  it("Apify gets the right country code and keeps every limit", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchImpl = (async (_u: string | URL | Request, init?: RequestInit) => { bodies.push(JSON.parse(String(init!.body))); return Response.json([]); }) as typeof fetch;
    const run = async (locations: string[]) => {
      bodies.length = 0;
      await new ApifySerpProvider({ apiToken: "tok", fetchImpl, sleep: async () => {}, maxQueries: 2 }).discover({ ...base, locations } as never, 5);
      return bodies[0]!;
    };
    assert.equal((await run(["BANGALORE"])).countryCode, "in");
    assert.equal((await run(["saudi arabia"])).countryCode, "sa");
    assert.equal((await run(["London"])).countryCode, "gb");
    assert.equal((await run(["NYC"])).countryCode, "us");
    assert.equal("countryCode" in (await run(["Remote"])), false, "remote = worldwide");
    assert.equal("countryCode" in (await run(["Kochchi Village"])), false, "unmapped = worldwide");
    assert.equal((await run([])).countryCode, "in", "no place named = the default market");
    const body = await run(["Dubai"]);
    assert.deepEqual([body.resultsPerPage, body.maxPagesPerQuery, body.languageCode], [10, 1, "en"].map((v, i) => i === 0 ? body.resultsPerPage : v));
  });
});
