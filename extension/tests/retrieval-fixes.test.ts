// Regression tests for the Naukri profile / CV retrieval reports: expired links, stale Resdex tabs, and honest outcomes.
// Same harness style as unlock-worker.test.ts (fake chrome, fake platform, scripted Resdex tabs). No Naukri, no real server.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createAgent } from "../src/background/agent";

type J = Record<string, any>;
const JOB = "11111111-1111-4111-8111-111111111111";
const PDF = btoa("%PDF-1.4 fake");
const LINK = "https://resdex.naukri.com/profile?resId=R1&uname=U1&searchParamStr=S1&sid=9";
const ERR = "https://resdex.naukri.com/v3/error?errcode=linkUnavailable";

interface Opts {
  tabs?: Array<{ id: number; url: string; active?: boolean; session: string }>;
  page?: (msg: J, tab: J) => J | undefined;
  gw?: (msg: J) => J;
  platform?: (path: string, body: J | null) => Response | undefined;
  onNavigate?: (url: string, tab: J) => void;
}
function setup(o: Opts = {}) {
  const store: J = { config: { baseUrl: "http://platform.test", apiKey: "k" }, activeJob: { id: JOB, title: "J", coreKeywords: [], mustHaveSkills: [] }, settings: { autoOpen: true }, "gw.learn": { ids: { companyId: "1", recruiterId: "2" } } };
  const tabs = (o.tabs ?? [{ id: 7, url: "https://resdex.naukri.com/v3/search", active: true, session: "signed_in" }]).map((t) => ({ status: "complete", ...t }));
  const calls: Array<{ path: string; body: any }> = [];
  const uploads: Array<{ path: string; jobId: string | null }> = [];
  const chromeFake: any = {
    storage: { local: { get: async (k: string) => ({ [k]: store[k] }), set: async (x: J) => void Object.assign(store, x), remove: async (k: string) => void delete store[k] } },
    tabs: {
      query: async () => tabs,
      get: async (id: number) => tabs.find((t) => t.id === id),
      create: async () => tabs[0],
      update: async (id: number, p: J) => { const t = tabs.find((x) => x.id === id)!; if (p.url) { t.url = p.url; o.onNavigate?.(p.url, t); } return t; },
      sendMessage: async (id: number, msg: J) => {
        const t = tabs.find((x) => x.id === id)!;
        if (msg.type === "AGENT_SESSION") return { ok: true, session: t.session };
        if (msg.type === "GW_IDS") return { ok: true, ids: { companyId: "1", recruiterId: "2" } };
        if (msg.type === "GW_FETCH") return o.gw ? o.gw(msg) : { ok: false, status: 404, contentType: "" };
        return o.page?.(msg, t) ?? { ok: false };
      },
    },
    scripting: { executeScript: async () => [] },
  };
  const fetchFake = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname.replace("/api/extension", "");
    if (init?.body instanceof FormData) { uploads.push({ path, jobId: init.body.get("jobId") as string | null }); const r = o.platform?.(path, null); return r ?? Response.json({ ok: true }); }
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ path, body });
    const custom = o.platform?.(path, body);
    if (custom) return custom;
    if (path === "/agent/heartbeat") return Response.json({ commands: [], tasks: [], ai: null });
    if (path === "/agent/unlock-queue") return Response.json({ items: [], usage: { used: 0, cap: 5, remaining: 5, minScore: 63, resetsAt: "x" } });
    if (path === "/score-profile") return Response.json({ audit: { score: 80 } });
    if (path === "/import-candidate") return Response.json({ candidate: { id: "cand-1" } });
    return Response.json({ ok: true });
  }) as unknown as typeof fetch;
  const agent = createAgent({ chrome: chromeFake, fetch: fetchFake, sleep: async () => {}, heartbeatTimeoutMs: 500 });
  return { agent, store, tabs, calls, uploads };
}
const cmd = (items: J[]) => ({ id: "c1", taskId: "t1", messageId: "m1", type: "retrieve_profiles", status: "queued", payload: { creditAck: true, job: { id: JOB, title: "J" }, requests: items } });
const req = (over: J = {}) => ({ id: "r1", candidateId: "cand-1", name: "Asha Rao", profileUrl: LINK, ...over });
const profilePage = (extra: J = {}) => (m: J) => {
  if (m.type === "READ_PROFILE") return { open: true, url: "https://resdex.naukri.com/p", rawText: "Asha Rao 7 years platform engineer", cvLinks: [{ href: "https://resdex.naukri.com/cv/1" }], ...extra };
  if (m.type === "FETCH_CV") return { ok: true, name: "cv.pdf", mime: "application/pdf", base64: PDF };
  return undefined;
};

describe("issue 1: expired / invalid Naukri links", () => {
  it("a link that lands on linkUnavailable is reported as unavailable (nothing opened, no credit), and the tab goes back to the results page", async () => {
    const t = setup({ onNavigate: (url, tab) => { if (url === LINK) tab.url = ERR; }, page: profilePage() });
    const r = (await t.agent.execute(cmd([req()]) as any)) as J;
    assert.equal(r.items[0].status, "unavailable");
    assert.match(r.items[0].reason, /expired/);
    assert.equal(t.uploads.length, 0);
    assert.ok(!t.calls.some((c) => c.path === "/score-profile" || c.path === "/import-candidate"), "an error page is never scored or imported");
    assert.equal(t.tabs[0]!.url, "https://resdex.naukri.com/v3/search");
  });
  it("a tab left on the error page is not used as the place to return to", async () => {
    const t = setup({ tabs: [{ id: 7, url: ERR, active: true, session: "unknown" }], onNavigate: (url, tab) => { if (url === LINK) tab.url = ERR; } });
    await t.agent.execute(cmd([req()]) as any);
    assert.equal(t.tabs[0]!.url, "https://resdex.naukri.com/");
  });
  it("the stored link is replaced by the fresh link the same candidate's card shows on the results page", async () => {
    const opened: string[] = [];
    const fresh = "https://resdex.naukri.com/profile?resId=R1&uname=U1&searchParamStr=NEW&sid=10";
    const t = setup({ onNavigate: (u) => opened.push(u), page: (m, tab) => (m.type === "AGENT_READ_CARDS" ? { ok: true, cards: [{ rawText: "Asha Rao\n7y", profileUrl: fresh }] } : profilePage()(m)) });
    const r = (await t.agent.execute(cmd([req()]) as any)) as J;
    assert.equal(opened[0], fresh);
    assert.equal(r.items[0].status, "done");
  });
});

describe("issue 2: session detection reaches the platform correctly", () => {
  it("a stale Resdex tab (captcha) does not hide the signed-in tab the recruiter is working in", async () => {
    const t = setup({ tabs: [{ id: 1, url: "https://resdex.naukri.com/", session: "captcha" }, { id: 2, url: "https://resdex.naukri.com/v3/search", active: true, session: "signed_in" }] });
    t.store["agent.tabId"] = 1;
    const s = await t.agent.sessionNow();
    assert.deepEqual(s, { state: "signed_in", tabId: 2 });
    assert.equal(t.store["agent.tabId"], 2);
  });
  it("a real captcha is still reported as captcha (never bypassed), and no tab means no_tab", async () => {
    assert.equal((await setup({ tabs: [{ id: 1, url: "https://resdex.naukri.com/", session: "captcha" }] }).agent.sessionNow()).state, "captcha");
    const none = setup({ tabs: [] });
    assert.equal((await none.agent.sessionNow()).state, "no_tab");
  });
});

describe("issue 3: retrieval outcomes are honest", () => {
  it("profile + CV saved -> done, CV stored on the selected candidate with the job id", async () => {
    const t = setup({ page: profilePage() });
    const r = (await t.agent.execute(cmd([req()]) as any)) as J;
    assert.equal(r.items[0].status, "done");
    assert.deepEqual(t.uploads, [{ path: "/candidates/cand-1/resume", jobId: JOB }]);
  });
  it("if /import-candidate files the person under another row, the selected candidate still gets the CV", async () => {
    const t = setup({ page: profilePage(), platform: (p) => (p === "/import-candidate" ? Response.json({ candidate: { id: "other-9" } }) : undefined) });
    const r = (await t.agent.execute(cmd([req()]) as any)) as J;
    assert.equal(r.items[0].status, "done");
    assert.deepEqual(t.uploads.map((u) => u.path), ["/candidates/cand-1/resume", "/candidates/other-9/resume"]);
  });
  it("CV upload refused by the platform -> partial, never done", async () => {
    const t = setup({ page: profilePage(), platform: (p) => (p === "/candidates/cand-1/resume" ? Response.json({ error: "That file is not a PDF/DOC/DOCX" }, { status: 400 }) : undefined) });
    const r = (await t.agent.execute(cmd([req()]) as any)) as J;
    assert.equal(r.items[0].status, "partial");
    assert.match(r.items[0].reason, /not saved.*not a PDF/);
  });
  it("CV download fails -> partial with the reason; no CV link -> partial", async () => {
    const t = setup({ page: (m) => (m.type === "FETCH_CV" ? { ok: false, error: "Resdex answered 403" } : profilePage()(m)) });
    const r = (await t.agent.execute(cmd([req()]) as any)) as J;
    assert.equal(r.items[0].status, "partial");
    assert.match(r.items[0].reason, /403/);
    const n = setup({ page: profilePage({ cvLinks: [] }) });
    assert.equal(((await n.agent.execute(cmd([req()]) as any)) as J).items[0].status, "partial");
  });
  it("the next CV link is tried only after a non-file answer (an HTML viewer), not after an http error", async () => {
    const asked: string[] = [];
    const page = (m: J) => {
      if (m.type === "FETCH_CV") { asked.push(m.href); return m.href.endsWith("/viewer") ? { ok: false, error: "That link did not return a PDF, DOC or DOCX file" } : { ok: true, name: "cv.pdf", mime: "application/pdf", base64: PDF }; }
      return profilePage({ cvLinks: [{ href: "https://resdex.naukri.com/viewer" }, { href: "https://resdex.naukri.com/file" }] })(m);
    };
    const t = setup({ page });
    assert.equal(((await t.agent.execute(cmd([req()]) as any)) as J).items[0].status, "done");
    assert.equal(asked.length, 2);
  });
  it("scoring / import failing after the profile opened keeps the text and the CV file, and reports partial, not failed or done", async () => {
    const t = setup({ page: profilePage(), platform: (p) => (p === "/score-profile" ? Response.json({ error: "AI unavailable" }, { status: 500 }) : undefined) });
    const r = (await t.agent.execute(cmd([req()]) as any)) as J;
    assert.equal(r.items[0].status, "partial");
    assert.match(r.items[0].reason, /AI unavailable/);
    assert.match(r.items[0].reason, /CV saved/);
    assert.ok(t.calls.some((c) => c.path === "/agent/profile-text" && c.body.candidateId === "cand-1"));
    assert.deepEqual(t.uploads.map((u) => u.path), ["/candidates/cand-1/resume"]);
  });
  it("nothing can be saved at all after the profile opened -> failed, and the reason says a credit may have been used", async () => {
    const t = setup({ page: profilePage(), platform: (p) => (p === "/score-profile" || p === "/agent/profile-text" || p === "/candidates/cand-1/resume" ? Response.json({ error: "down" }, { status: 500 }) : undefined) });
    const r = (await t.agent.execute(cmd([req()]) as any)) as J;
    assert.equal(r.items[0].status, "failed");
    assert.match(r.items[0].reason, /credit may have been used/);
  });
  it("direct route: an expired-link page returned with HTTP 200 is not saved as the profile; the page route takes over", async () => {
    // one unlock through a real tick; the queue serves the candidate once
    let served = false;
    const t2 = setup({ gw: () => ({ ok: true, status: 200, contentType: "text/html", text: "<html><body>Uh-oh! This link is no longer valid. We are sorry, this link has expired. Try making a new search.</body></html>" }), onNavigate: (u, tab) => { if (u === LINK) tab.url = ERR; }, platform: (p) => (p === "/agent/unlock-queue" ? (served ? Response.json({ items: [], usage: { used: 1, cap: 5, remaining: 4, minScore: 63, resetsAt: "x" } }) : ((served = true), Response.json({ items: [{ unlockId: "u1", candidateId: "cand-1", name: "Asha Rao", profileUrl: LINK, naukriId: null, score: 80 }], usage: { used: 0, cap: 5, remaining: 5, minScore: 63, resetsAt: "x" } }))) : undefined) });
    await t2.agent.tick(true);
    const t0 = Date.now();
    while (!t2.calls.some((c) => c.path === "/agent/unlock-result") && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 10));
    const result = t2.calls.find((c) => c.path === "/agent/unlock-result")!.body;
    assert.equal(result.status, "unavailable");
    assert.equal(result.creditSpent, false);
    assert.ok(!t2.calls.some((c) => c.path === "/agent/profile-text"), "the error page was not stored as a profile");
  });
});

describe("manual 'Get profile & resume' uses the direct route first", () => {
  it("when Resdex's own calls answer, the tab is not moved and the profile text and CV are saved", async () => {
    const navigated: string[] = [];
    const t = setup({
      onNavigate: (u) => navigated.push(u),
      gw: (m) => (/download\/resume/.test(m.url) ? { ok: true, status: 200, contentType: "application/pdf", base64: PDF } : /htmlcv/.test(m.url) ? { ok: true, status: 200, contentType: "text/html", text: "<p>Platform engineer with nine years of Kubernetes and Go delivery.</p>" } : { ok: true, status: 200, contentType: "application/json", text: JSON.stringify({ name: "Asha Rao", skills: ["Go", "Kubernetes"], summary: "Platform engineer leading reliability work for retail clients." }) }),
    });
    const r = (await t.agent.execute(cmd([req()]) as any)) as J;
    assert.equal(r.items[0].status, "done", JSON.stringify(r));
    assert.deepEqual(navigated, [], "the recruiter's tab was never navigated");
    assert.ok(t.calls.some((c) => c.path === "/agent/profile-text" && c.body.candidateId === "cand-1"));
    assert.deepEqual(t.uploads.map((u) => u.path), ["/candidates/cand-1/resume"]);
  });
  it("a reason longer than the platform accepts is shortened so the whole result is not rejected", async () => {
    const t = setup({ page: profilePage(), platform: (p) => (p === "/score-profile" || p === "/agent/profile-text" ? Response.json({ error: "x".repeat(400) }, { status: 500 }) : undefined) });
    const r = (await t.agent.execute(cmd([req()]) as any)) as J;
    assert.ok(r.items[0].reason.length <= 380);
  });
});

describe("a profile that Resdex draws late, and a profile that never shows", () => {
  it("is read again until it appears (not once after 2.5 s)", async () => {
    let reads = 0;
    const t = setup({ page: (m) => (m.type === "READ_PROFILE" && ++reads < 4 ? { open: false, url: LINK, rawText: "", diag: "loading" } : profilePage()(m)) });
    const r = (await t.agent.execute(cmd([req()]) as any)) as J;
    assert.equal(r.items[0].status, "done");
    assert.equal(reads, 4);
  });
  it("when it never shows, the reason says what the page looked like and why Resdex's own call was not used", async () => {
    const t = setup({ page: (m) => (m.type === "READ_PROFILE" ? { open: false, url: LINK, rawText: "", phones: [], emails: [], cvLinks: [], diag: "page /v3/x; 120 chars of text; 0 cards" } : undefined), gw: () => ({ ok: false, status: 404, contentType: "" }) });
    const r = (await t.agent.execute(cmd([req()]) as any)) as J;
    assert.equal(r.items[0].status, "unavailable");
    assert.match(r.items[0].reason, /did not show the full profile/);
    assert.match(r.items[0].reason, /page \/v3\/x; 120 chars/);
    assert.ok(r.items[0].reason.length <= 380);
  });
});

describe("a CV that Resdex keeps behind a button", () => {
  const CAND = { resId: "R9", uname: "U9", searchParamStr: "S9", sid: "9" };
  const buttonPage = (cand: J | null) => (m: J) => (m.type === "GW_CAND" ? { ok: true, cand } : profilePage({ cvLinks: [], cvButton: "Download Resume" })(m));
  it("is fetched with Resdex's own download call and the ids the page used; the button is never clicked", async () => {
    const asked: string[] = [];
    const t = setup({ page: buttonPage(CAND), gw: (m) => { asked.push(m.url); return /download\/resume/.test(m.url) ? { ok: true, status: 200, contentType: "application/pdf", base64: PDF } : { ok: false, status: 404, contentType: "" }; } });
    const r = (await t.agent.execute(cmd([req()]) as any)) as J;
    assert.equal(r.items[0].status, "done", JSON.stringify(r));
    const downloads = asked.filter((u) => /download\/resume/.test(u));
    assert.equal(downloads.length, 1, "one download call, no retries");
    assert.match(downloads[0]!, /jsprofile\/download\/resume\?AT=\d+&resId=R9&uname=U9&searchParamStr=S9&sid=9/);
    assert.deepEqual(t.uploads.map((u) => u.path), ["/candidates/cand-1/resume"]);
  });
  it("without the page's candidate ids it is partial with the button named, never done", async () => {
    const t = setup({ page: buttonPage(null) });
    const r = (await t.agent.execute(cmd([req()]) as any)) as J;
    assert.equal(r.items[0].status, "partial");
    assert.match(r.items[0].reason, /Download Resume.*not a link.*could not fetch/);
    assert.equal(t.uploads.length, 0);
  });
  it("an HTML answer instead of a file is not saved as the CV", async () => {
    const t = setup({ page: buttonPage(CAND), gw: () => ({ ok: true, status: 200, contentType: "text/html", base64: PDF }) });
    const r = (await t.agent.execute(cmd([req()]) as any)) as J;
    assert.equal(r.items[0].status, "partial");
    assert.equal(t.uploads.length, 0);
  });
});

