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
