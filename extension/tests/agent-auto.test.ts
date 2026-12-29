// The extension agent's automatic-sourcing and profile-recovery commands, and the Naukri resume inbox, with a fake `chrome`, a fake platform and a
// scripted Resdex tab. They prove the logic and the safety rules; they do NOT touch Naukri or a real XS-Hunt server.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createAgent } from "../src/background/agent";
import { createResumeInbox } from "../src/background/resumes";
import { parseNaukriResumeName } from "../src/shared/resumeName";

type J = Record<string, any>;

function fakeChrome(tabReply: (msg: J) => J, opts: { tabs?: any[]; url?: string } = {}) {
  const store: J = { config: { baseUrl: "http://platform.test", apiKey: "k" }, activeJob: { id: "11111111-1111-4111-8111-111111111111", title: "Java Developer", coreKeywords: [], mustHaveSkills: [] } };
  const sent: J[] = [];
  let windows = 0;
  const updates: J[] = [];
  const tab = { id: 7, url: opts.url ?? "https://resdex.naukri.com/", status: "complete", active: true };
  const tabs = opts.tabs ?? [tab];
  const chromeFake: any = {
    storage: { local: { get: async (k: string | string[]) => (Array.isArray(k) ? Object.fromEntries(k.map((x) => [x, store[x]])) : { [k]: store[k] }), set: async (o: J) => void Object.assign(store, o), remove: async (k: string) => void delete store[k] } },
    tabs: { query: async (q?: J) => tabs.filter((t) => !q?.url || String(t.url).startsWith(String(q.url).replace("*", ""))), get: async () => tab, create: async () => tab, update: async (_i: number, u: J) => { updates.push(u); return tab; }, sendMessage: async (_i: number, msg: J) => { sent.push(msg); return tabReply(msg); } },
    windows: { create: async () => { windows += 1; tabs.push(tab); return { tabs: [tab] }; } },
    scripting: { executeScript: async () => [] },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
  };
  return { chromeFake, store, sent, updates, windowsCreated: () => windows };
}
const agentOf = (c: any) => createAgent({ chrome: c, fetch: (async () => Response.json({})) as unknown as typeof fetch, now: () => Date.now(), sleep: async () => {} });
const cmd = (type: string, payload: J) => ({ id: "c1", taskId: "t1", messageId: "m1", type, payload, status: "pending" });
const fields = { boolean: { status: "applied" } };
const filters = { booleanQuery: '("Java" AND "Spring")', minExp: 3, maxExp: 8, locations: ["Pune"] };

describe("automatic sourcing: apply_filters with submit", () => {
  const base = (session: string, over: Partial<Record<string, (m: J) => J>> = {}) => (m: J): J => {
    if (over[m.type]) return over[m.type]!(m);
    switch (m.type) {
      case "AGENT_SESSION": return { ok: true, session };
      case "FILL_RESDEX_SEARCH": return { ok: true, fields: [{ key: "boolean", status: "filled" }] };
      case "AGENT_VERIFY_FILTERS": return { ok: true, fields };
      case "AGENT_SUBMIT_SEARCH": return { ok: true };
      case "AGENT_READ_CARDS": return { ok: true, cards: [{ rawText: "Asha Rao", profileUrl: null }, { rawText: "Bala Iyer", profileUrl: null }] };
      default: return { ok: true };
    }
  };
  it("fills, reads back, presses Search once and reports the cards that appeared", async () => {
    const f = fakeChrome(base("signed_in"));
    const r = await agentOf(f.chromeFake).execute(cmd("apply_filters", { filters, submit: true, job: { id: "j" } }) as never);
    assert.deepEqual([r.status, r.submitted, r.cards], ["done", true, 2]);
    assert.deepEqual(f.sent.map((m) => m.type).filter((t) => ["FILL_RESDEX_SEARCH", "AGENT_VERIFY_FILTERS", "AGENT_SUBMIT_SEARCH"].includes(t)), ["FILL_RESDEX_SEARCH", "AGENT_VERIFY_FILTERS", "AGENT_SUBMIT_SEARCH"], "verified BEFORE it submits");
    assert.equal(f.sent.filter((m) => m.type === "AGENT_SUBMIT_SEARCH").length, 1);
  });
  it("never submits into a login page or a security check", async () => {
    for (const session of ["captcha", "signed_out", "expired"]) {
      const f = fakeChrome(base(session));
      const r = await agentOf(f.chromeFake).execute(cmd("apply_filters", { filters, submit: true }) as never);
      assert.equal(r.status, "failed", session);
      assert.match(String(r.error), /not ready/);
      assert.equal(f.sent.filter((m) => m.type === "AGENT_SUBMIT_SEARCH").length, 0, `${session}: nothing pressed`);
    }
  });
  it("a security check that appears AFTER pressing Search stops with a clear message", async () => {
    let calls = 0;
    const f = fakeChrome(base("signed_in", { AGENT_SESSION: () => ({ ok: true, session: ++calls <= 1 ? "signed_in" : "captcha" }), AGENT_READ_CARDS: () => ({ ok: true, cards: [{ rawText: "x", profileUrl: null }] }) }));
    const r = await agentOf(f.chromeFake).execute(cmd("apply_filters", { filters, submit: true }) as never);
    assert.equal(r.status, "failed");
    assert.match(String(r.error), /security|captcha/i);
  });
  it("reports submitted:false when the Search button cannot be found (the platform then waits for the recruiter)", async () => {
    const f = fakeChrome(base("signed_in", { AGENT_SUBMIT_SEARCH: () => ({ ok: false, error: "no button" }) }));
    const r = await agentOf(f.chromeFake).execute(cmd("apply_filters", { filters, submit: true }) as never);
    assert.deepEqual([r.status, r.submitted], ["done", false]);
  });
  it("without submit it only fills (the manual flow is unchanged)", async () => {
    const f = fakeChrome(base("signed_in"));
    const r = await agentOf(f.chromeFake).execute(cmd("apply_filters", { filters }) as never);
    assert.equal(r.status, "done");
    assert.equal(r.submitted, undefined);
    assert.equal(f.sent.filter((m) => m.type === "AGENT_SUBMIT_SEARCH").length, 0);
  });
  it("goes to a fresh search form by itself and waits for it: the recruiter never has to open or switch to Resdex", async () => {
    let n = 0;
    const f = fakeChrome(base("signed_in", { AGENT_SESSION: () => ({ ok: true, session: ++n < 3 ? "unknown" : "signed_in" }) }));
    const r = await agentOf(f.chromeFake).execute(cmd("apply_filters", { filters, submit: true }) as never);
    assert.deepEqual([r.status, r.submitted], ["done", true]);
    assert.ok(f.updates.some((u) => /activeTab=advSrch/.test(String(u.url))), "taken to the search form");
  });
  it("reads the criteria Naukri says it ran: a missing salary limit or place stops the run with the line Naukri printed", async () => {
    const withLimit = { ...filters, maxSalary: 15, locations: ["Noida"] };
    const bad = fakeChrome(base("signed_in", { AGENT_READ_CRITERIA: () => ({ ok: true, text: 'Java AND Spring, Anywhere in India, <=24 Lacs, 3-8 yrs' }) }));
    const r = await agentOf(bad.chromeFake).execute(cmd("apply_filters", { filters: withLimit, submit: true }) as never);
    assert.equal(r.status, "failed");
    assert.match(String(r.error), /salary limit is 24 Lacs, not 15/);
    assert.match(String(r.error), /Nothing was sourced/);
    const none = fakeChrome(base("signed_in", { AGENT_READ_CRITERIA: () => ({ ok: true, text: "Java AND Spring, <=15 Lacs, 3-8 yrs" }) }));
    const r2 = await agentOf(none.chromeFake).execute(cmd("apply_filters", { filters: withLimit, submit: true }) as never);
    assert.match(String(r2.error), /no location was applied/);
    const good = fakeChrome(base("signed_in", { AGENT_READ_CRITERIA: () => ({ ok: true, text: "Java AND Spring, Noida, <=15 Lacs, 3-8 yrs" }) }));
    const r3 = await agentOf(good.chromeFake).execute(cmd("apply_filters", { filters: withLimit, submit: true }) as never);
    assert.deepEqual([r3.status, r3.submitted], ["done", true]);
  });
  it("opens Resdex in a window of its own when no Resdex tab exists", async () => {
    const f = fakeChrome(base("signed_in"), { tabs: [] });
    await agentOf(f.chromeFake).execute(cmd("check_session", {}) as never).catch(() => null);
    await agentOf(f.chromeFake).execute(cmd("apply_filters", { filters }) as never);
    assert.equal(f.windowsCreated(), 1);
  });
});

describe("Shine Recruiter: the same agent protocol on another site", () => {
  const shineTab = { url: "https://recruiter.shine.com/recruiter/search/advanced/?suid=abc" };
  const shine = (session: string, over: Partial<Record<string, (m: J) => J>> = {}) => (m: J): J => {
    if (over[m.type]) return over[m.type]!(m);
    switch (m.type) {
      case "AGENT_SESSION": return { ok: true, session };
      case "FILL_RESDEX_SEARCH": return { ok: true, fields: [{ key: "anyKeywords", status: "filled" }] };
      case "AGENT_VERIFY_FILTERS": return { ok: true, fields: { anyKeywords: { status: "applied" } } };
      case "AGENT_SUBMIT_SEARCH": return { ok: true };
      case "AGENT_READ_CARDS": return { ok: true, cards: [{ rawText: "Asha Verma", profileUrl: null }] };
      default: return { ok: true };
    }
  };
  it("takes the Shine tab to Shine's own fresh search form, fills, verifies and presses Search Candidates once", async () => {
    const f = fakeChrome(shine("signed_in"), { url: shineTab.url });
    const r = await agentOf(f.chromeFake).execute(cmd("apply_filters", { source: "shine", filters, submit: true }) as never);
    assert.deepEqual([r.status, r.submitted, r.cards], ["done", true, 1]);
    assert.ok(f.updates.some((u) => u.url === "https://recruiter.shine.com/advancedsearch/"), "taken to Shine's form, never Resdex's");
    assert.equal(f.sent.filter((m) => m.type === "AGENT_SUBMIT_SEARCH").length, 1);
  });
  it("opens Shine (not Resdex) in a window of its own when no Shine tab exists", async () => {
    const f = fakeChrome(shine("signed_in"), { tabs: [], url: "https://recruiter.shine.com/" });
    await agentOf(f.chromeFake).execute(cmd("apply_filters", { source: "shine", filters }) as never);
    assert.equal(f.windowsCreated(), 1);
  });
  it("never submits into a Shine login page", async () => {
    const f = fakeChrome(shine("signed_out"), { url: shineTab.url });
    const r = await agentOf(f.chromeFake).execute(cmd("apply_filters", { source: "shine", filters, submit: true }) as never);
    assert.equal(r.status, "failed");
    assert.match(String(r.error), /Shine is not ready/);
    assert.equal(f.sent.filter((m) => m.type === "AGENT_SUBMIT_SEARCH").length, 0);
  });
  it("a Resdex command never touches the Shine tab, and the heartbeat reports both sites", async () => {
    const f = fakeChrome(shine("signed_in"), { url: shineTab.url });
    const a = agentOf(f.chromeFake);
    const r = await a.execute(cmd("check_session", {}) as never); // naukri (default): no Resdex tab exists
    assert.equal(r.session, "no_tab");
    const s = await a.execute(cmd("check_session", { source: "shine" }) as never);
    assert.equal(s.session, "signed_in");
  });
});

describe("recovering an expired profile link", () => {
  const who = { name: "Asha Rao", headline: "Senior SRE at Acme Corp", expYears: 7, refs: { resId: "R1" } };
  const cards = (list: Array<{ rawText: string; profileUrl: string | null }>) => (m: J): J => {
    if (m.type === "AGENT_SESSION") return { ok: true, session: "signed_in" };
    if (m.type === "FILL_RESDEX_SEARCH") return { ok: true, fields: [] };
    if (m.type === "AGENT_SUBMIT_SEARCH") return { ok: true };
    if (m.type === "AGENT_READ_CARDS") return { ok: true, cards: list };
    return { ok: true };
  };
  const card = (name: string, company: string, years: string, url: string) => ({ rawText: `${name}\n${years}\nCurrent SRE at ${company}`, profileUrl: url });
  it("returns the fresh link of the ONE verified card", async () => {
    const f = fakeChrome(cards([card("Asha Rao", "Acme Corp", "7y 2m", "https://resdex.naukri.com/p?resId=R1&sid=99"), card("Asha Rao", "Other Ltd", "3y 0m", "https://resdex.naukri.com/p?resId=R2&sid=99")]));
    const r = await agentOf(f.chromeFake).execute(cmd("resolve_profile", who) as never);
    assert.deepEqual([r.status, r.found, r.url], ["done", true, "https://resdex.naukri.com/p?resId=R1&sid=99"]);
    assert.equal(f.sent.find((m) => m.type === "FILL_RESDEX_SEARCH")!.fields.booleanQuery, '"Asha Rao"');
  });
  it("never picks a different person: other company, other experience or a different Naukri id are all refused", async () => {
    for (const c of [card("Asha Rao", "Other Ltd", "7y 0m", "https://resdex.naukri.com/p?resId=R1"), card("Asha Rao", "Acme Corp", "2y 0m", "https://resdex.naukri.com/p?resId=R1"), card("Asha Rao", "Acme Corp", "7y 0m", "https://resdex.naukri.com/p?resId=R9")]) {
      const r = await agentOf(fakeChrome(cards([c])).chromeFake).execute(cmd("resolve_profile", who) as never);
      assert.equal(r.found, false, c.rawText);
    }
  });
  it("two equally good cards: none is chosen", async () => {
    const f = fakeChrome(cards([card("Asha Rao", "Acme Corp", "7y 0m", "https://resdex.naukri.com/p?a=1"), card("Asha Rao", "Acme Corp", "7y 1m", "https://resdex.naukri.com/p?a=2")]));
    const r = await agentOf(f.chromeFake).execute(cmd("resolve_profile", { ...who, refs: {} }) as never);
    assert.equal(r.found, false);
  });
  it("does nothing when Naukri is not signed in", async () => {
    const f = fakeChrome((m) => (m.type === "AGENT_SESSION" ? { ok: true, session: "captcha" } : { ok: true }));
    const r = await agentOf(f.chromeFake).execute(cmd("resolve_profile", who) as never);
    assert.equal(r.status, "failed");
    assert.equal(f.sent.filter((m) => m.type === "AGENT_SUBMIT_SEARCH").length, 0);
  });
});

describe("Naukri resume downloads", () => {
  function inbox(match: (body: J) => J, opts: { fileAccess?: boolean } = {}) {
    const store: J = { config: { baseUrl: "http://platform.test", apiKey: "k" }, activeJob: { id: "11111111-1111-4111-8111-111111111111", title: "J" } };
    const calls: Array<{ path: string; body: any }> = [];
    const chromeFake: any = { storage: { local: { get: async (k: string) => ({ [k]: store[k] }), set: async (o: J) => void Object.assign(store, o) } }, action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} }, extension: { isAllowedFileSchemeAccess: async () => opts.fileAccess === true } };
    const read: string[] = [];
    const fetchFake = (async (url: string, init?: RequestInit) => {
      if (String(url).startsWith("file://")) { read.push(String(url)); return new Response(new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52, 32, 120])); }
      const path = new URL(url).pathname.replace("/api/extension", "");
      if (init?.body instanceof FormData) { calls.push({ path, body: { file: (init.body.get("file") as File).name, jobId: init.body.get("jobId") } }); return Response.json({ resumeScore: 74 }); }
      const body = JSON.parse(String(init?.body));
      calls.push({ path, body });
      return Response.json(path === "/resume-match" ? match(body) : {});
    }) as unknown as typeof fetch;
    return { box: createResumeInbox({ chrome: chromeFake, fetch: fetchFake }), store, calls, read };
  }
  const cand = (over: J = {}) => ({ candidateId: "cand-1", matchId: "m1", jobId: "22222222-2222-4222-8222-222222222222", jobTitle: "Java Developer", name: "Deepak Chaturvedi", headline: "Dev at X", expYears: 3.4, hasResume: false, resumeScore: null, confidence: "high", reasons: ["same name"], ...over });

  it("recognises the Naukri file name", () => {
    assert.deepEqual(parseNaukriResumeName("C:\\Users\\hr\\Downloads\\Naukri_DeepakChaturvedi[3y_5m].pdf"), { name: "Deepak Chaturvedi", years: 3, months: 5, expText: "3y 5m" });
    assert.equal(parseNaukriResumeName("invoice.pdf"), null);
  });
  it("ignores every download that is not a Naukri resume (no platform call at all)", async () => {
    const t = inbox(() => ({ candidates: [] }));
    assert.equal(await t.box.onDownloaded({ id: 1, filename: "/home/x/report.pdf" }), null);
    assert.equal(t.calls.length, 0);
  });
  it("identifies the candidate (active job first), and attaches ONLY after confirmation, uploading with the job id", async () => {
    const t = inbox((b) => ({ isNaukriResume: true, candidates: b.jobId ? [cand()] : [] }));
    const item = (await t.box.onDownloaded({ id: 5, filename: "/d/Naukri_DeepakChaturvedi[3y_5m].pdf", url: "https://resdex.naukri.com/dl/1", mime: "application/pdf" }))!;
    assert.equal(item.status, "ready");
    assert.equal(item.candidates[0]!.confidence, "high");
    assert.equal(t.calls.filter((c) => c.path.includes("/candidates/")).length, 0, "nothing is attached before the recruiter confirms");
    const done = (await t.box.attach(item.id, { candidateId: "cand-1", jobId: "22222222-2222-4222-8222-222222222222", fileBase64: btoa("%PDF-1.4 x") }))!;
    assert.equal(done.status, "attached");
    assert.equal(done.attached?.resumeScore, 74);
    assert.deepEqual(t.calls.at(-1), { path: "/candidates/cand-1/resume", body: { file: "Naukri_DeepakChaturvedi[3y_5m].pdf", jobId: "22222222-2222-4222-8222-222222222222" } });
  });
  it("reads the downloaded file FROM DISK and attaches a single confident match by itself, when file access is allowed", async () => {
    const t = inbox((b) => ({ isNaukriResume: true, candidates: b.jobId ? [cand()] : [] }), { fileAccess: true });
    const item = (await t.box.onDownloaded({ id: 20, filename: "C:\\Users\\hr\\Downloads\\Naukri_DeepakChaturvedi[3y_5m].pdf", mime: "application/pdf" }))!;
    assert.equal(item.status, "attached");
    assert.equal(item.attached?.resumeScore, 74);
    assert.deepEqual(t.read, ["file:///C:/Users/hr/Downloads/Naukri_DeepakChaturvedi%5B3y_5m%5D.pdf"], "the saved file was read from disk");
    assert.equal(t.calls.at(-1)!.path, "/candidates/cand-1/resume");
  });
  it("without file access nothing is read from disk and nothing is attached without the recruiter", async () => {
    const t = inbox((b) => ({ isNaukriResume: true, candidates: b.jobId ? [cand()] : [] }), { fileAccess: false });
    const item = (await t.box.onDownloaded({ id: 21, filename: "/d/Naukri_DeepakChaturvedi[3y_5m].pdf" }))!;
    assert.equal(item.status, "ready");
    assert.equal(t.read.length, 0);
    assert.equal(t.calls.filter((c) => c.path.includes("/candidates/")).length, 0);
  });
  it("with file access but several possible candidates, it still asks which one", async () => {
    const t = inbox((b) => ({ isNaukriResume: true, candidates: b.jobId ? [cand(), cand({ candidateId: "cand-2", name: "Deepak C" })] : [] }), { fileAccess: true });
    const item = (await t.box.onDownloaded({ id: 22, filename: "/d/Naukri_DeepakChaturvedi[3y_5m].pdf" }))!;
    assert.equal(item.status, "ready");
    assert.equal(t.read.length, 0);
  });
  it("falls back to all jobs when the active job has no such candidate, and says so when there is none", async () => {
    const t = inbox((b) => ({ isNaukriResume: true, candidates: b.jobId ? [] : [cand({ confidence: "possible" })] }));
    const a = (await t.box.onDownloaded({ id: 6, filename: "/d/Naukri_AshaRao[7y_0m].pdf" }))!;
    assert.deepEqual([a.status, t.calls.filter((c) => c.path === "/resume-match").length], ["ready", 2]);
    const none = inbox(() => ({ isNaukriResume: true, candidates: [] }));
    assert.equal((await none.box.onDownloaded({ id: 7, filename: "/d/Naukri_NobodyHere[1y_0m].pdf" }))!.status, "nomatch");
  });
  it("one event per download, and without the file nothing is uploaded", async () => {
    const t = inbox(() => ({ isNaukriResume: true, candidates: [cand()] }));
    await t.box.onDownloaded({ id: 8, filename: "/d/Naukri_DeepakChaturvedi[3y_5m].pdf" });
    assert.equal(await t.box.onDownloaded({ id: 8, filename: "/d/Naukri_DeepakChaturvedi[3y_5m].pdf" }), null);
    await assert.rejects(t.box.attach("dl-8", { candidateId: "cand-1", jobId: "j" }), /Choose the downloaded file/);
  });
});

describe("a search that returns nobody is retried with simpler versions (and only then)", () => {
  const ladder = [
    { level: 1, label: "dropped generic words", dropped: ["communication"], filters: { booleanQuery: "(java OR spring)", locations: ["Pune"], minExp: 3, maxExp: 8 } },
    { level: 2, label: "kept only the strongest keywords (1 required, 3 alternatives)", dropped: ["spring"], filters: { booleanQuery: "java", locations: ["Pune"], minExp: 3, maxExp: 8 } },
  ];
  const fast = () => { let t = 0; return { now: () => (t += 700), sleep: async () => {} }; };
  const agentFast = (c: any) => createAgent({ chrome: c, fetch: (async () => Response.json({})) as unknown as typeof fetch, ...fast() });
  const world = (cardsFor: (query: string) => boolean) => {
    let query = "";
    return (m: J): J => {
      switch (m.type) {
        case "AGENT_SESSION": return { ok: true, session: "signed_in" };
        case "FILL_RESDEX_SEARCH": query = String(m.fields.booleanQuery); return { ok: true, fields: [{ key: "boolean", status: "filled" }] };
        case "AGENT_VERIFY_FILTERS": return { ok: true, fields };
        case "AGENT_SUBMIT_SEARCH": return { ok: true };
        case "AGENT_READ_CARDS": return cardsFor(query) ? { ok: true, cards: [{ rawText: "Asha Rao", profileUrl: null }] } : { ok: true, cards: [], empty: true };
        default: return { ok: true };
      }
    };
  };
  const payload = (over: J = {}) => ({ filters: { booleanQuery: "communication AND java AND (spring OR kafka)", locations: ["Pune"], minExp: 3, maxExp: 8 }, relax: ladder, submit: true, job: { id: "j" }, ...over });

  it("retries step by step on a FRESH form until candidates appear, and reports which step worked", async () => {
    const f = fakeChrome(world((q) => q === "java"));
    const r = await agentFast(f.chromeFake).execute(cmd("apply_filters", payload()) as never);
    assert.deepEqual([r.status, r.cards, (r.relaxed as J).level], ["done", 1, 2]);
    assert.deepEqual(f.sent.filter((m) => m.type === "FILL_RESDEX_SEARCH").map((m) => m.fields.booleanQuery), ["communication AND java AND (spring OR kafka)", "(java OR spring)", "java"]);
    assert.equal(f.sent.filter((m) => m.type === "AGENT_SUBMIT_SEARCH").length, 3);
    assert.ok(f.updates.filter((u) => typeof u.url === "string").length >= 2, "each retry starts from a fresh search form");
    for (const m of f.sent.filter((x) => x.type === "FILL_RESDEX_SEARCH")) assert.deepEqual([m.fields.locations, m.fields.minExp, m.fields.maxExp].map((x) => JSON.stringify(x)), ['["Pune"]', "3", "8"], "location and experience are never relaxed");
  });
  it("a search that already returns people is never touched", async () => {
    const f = fakeChrome(world(() => true));
    const r = await agentFast(f.chromeFake).execute(cmd("apply_filters", payload()) as never);
    assert.deepEqual([r.status, r.relaxed], ["done", undefined]);
    assert.equal(f.sent.filter((m) => m.type === "FILL_RESDEX_SEARCH").length, 1);
  });
  it("when every simpler version is empty too it stops with a clear message", async () => {
    const f = fakeChrome(world(() => false));
    const r = await agentFast(f.chromeFake).execute(cmd("apply_filters", payload()) as never);
    assert.equal(r.status, "failed");
    assert.match(String(r.error), /no candidate cards appeared, even after 2 simpler versions/);
    assert.equal(f.sent.filter((m) => m.type === "FILL_RESDEX_SEARCH").length, 3);
  });
  it("without automatic submit nothing is retried", async () => {
    const f = fakeChrome(world(() => false));
    const r = await agentFast(f.chromeFake).execute(cmd("apply_filters", payload({ submit: false })) as never);
    assert.equal(r.status, "done");
    assert.equal(f.sent.filter((m) => m.type === "FILL_RESDEX_SEARCH").length, 1);
  });
});

describe("the controlled tab is brought to the front before the form is filled", () => {
  it("makes the tab active so the page opens its suggestion lists, and does not touch the keyboard focus of other windows", async () => {
    const f = fakeChrome((m: J): J => {
      switch (m.type) {
        case "AGENT_SESSION": return { ok: true, session: "signed_in" };
        case "FILL_RESDEX_SEARCH": return { ok: true, fields: [{ key: "location", status: "manual", detail: 'typed "Pune" (rows seen: li[role=option] "Pune, Maharashtra")' }] };
        case "AGENT_VERIFY_FILTERS": return { ok: true, fields };
        default: return { ok: true };
      }
    });
    await agentOf(f.chromeFake).execute(cmd("apply_filters", { filters, job: { id: "j" } }) as never);
    assert.ok(f.updates.some((u) => u.active === true), "tab made active");
    assert.ok(f.updates.every((u) => u.focused === undefined));
  });
});

describe("a NEW run starts from zero, a resume keeps going", () => {
  const stateWith = (run: J) => {
    const f = fakeChrome((m: J): J => (m.type === "AGENT_SESSION" ? { ok: true, session: "signed_in" } : { ok: true }));
    f.store["agent.run"] = run;
    return f;
  };
  const OLD = { taskId: "t1", state: "stopped", site: "naukri", limits: { maxPages: 500, maxCandidates: 5000, delaySeconds: 0 }, page: 9, pagesDone: 9, captured: 327, lastSig: "old-page-9", nextUrl: "https://x/p10", retries: 1, cooldownMs: 4000 };
  const payload = { job: { id: "j" }, limits: { maxPages: 500, maxCandidates: 5000, delaySeconds: 0 } };
  it("start_sourcing clears the pages, candidates and last-page marker of the earlier run", async () => {
    const f = stateWith(OLD);
    await agentOf(f.chromeFake).execute(cmd("start_sourcing", payload) as never);
    const run = f.store["agent.run"] as J;
    assert.deepEqual([run.state, run.pagesDone, run.captured, run.page, run.lastSig, run.nextUrl, run.retries, run.cooldownMs], ["running", 0, 0, 1, undefined, undefined, 0, 0]);
  });
  it("resume_sourcing keeps what the run had read", async () => {
    const f = stateWith({ ...OLD, state: "paused" });
    await agentOf(f.chromeFake).execute(cmd("resume_sourcing", payload) as never);
    const run = f.store["agent.run"] as J;
    assert.deepEqual([run.state, run.pagesDone, run.captured, run.page, run.lastSig], ["running", 9, 327, 9, "old-page-9"]);
  });
  it("Shine: after signing in again, resume goes back to the page that was about to be read", async () => {
    const f = fakeChrome((m: J): J => (m.type === "AGENT_SESSION" ? { ok: true, session: "signed_in" } : { ok: true }), { url: "https://recruiter.shine.com/recruiter/dashboard/" });
    f.store["agent.run"] = { ...OLD, site: "shine", state: "paused", nextUrl: "https://recruiter.shine.com/recruiter/search/advanced/?suid=abc&page=10" };
    await agentOf(f.chromeFake).execute(cmd("resume_sourcing", { ...payload, source: "shine" }) as never);
    assert.ok(f.updates.some((u) => u.url === "https://recruiter.shine.com/recruiter/search/advanced/?suid=abc&page=10"), JSON.stringify(f.updates));
  });
});
