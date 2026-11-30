// The extension's credit-gated unlock worker (src/background/agent.ts) with a fake `chrome`, a fake platform and a scripted Resdex tab.
// Proves: direct gateway route, fallback to the page-driven route, session / rate back-off, the CV upload carrying the jobId, and that a hung
// platform call can never freeze the agent. It does NOT touch Naukri or a real XS-Hunt server.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createAgent } from "../src/background/agent";

type J = Record<string, any>;

function setup(opts: { gw: (msg: J) => J; page?: (msg: J) => J; queue: J[]; hangHeartbeat?: boolean; heartbeatTimeoutMs?: number }) {
  const store: J = {
    config: { baseUrl: "http://platform.test", apiKey: "k", user: { id: "u", email: "a@b.c", name: "A" } },
    activeJob: { id: "11111111-1111-4111-8111-111111111111", title: "MDM Lead", coreKeywords: [], mustHaveSkills: [] },
    settings: { autoOpen: true },
    "gw.learn": { ids: { companyId: "11", recruiterId: "22" } },
  };
  const calls: Array<{ path: string; body: any }> = [];
  const uploads: Array<{ path: string; jobId: string | null; fileType: string }> = [];
  const queue = [...opts.queue];
  const tab = { id: 7, url: "https://resdex.naukri.com/", status: "complete", active: true };
  const chromeFake: any = {
    storage: { local: {
      get: async (k: string | string[]) => (Array.isArray(k) ? Object.fromEntries(k.map((x) => [x, store[x]])) : { [k]: store[k] }),
      set: async (o: J) => void Object.assign(store, o),
      remove: async (k: string) => void delete store[k],
    } },
    tabs: {
      query: async () => [tab],
      get: async () => tab,
      create: async () => tab,
      update: async (_id: number, p: J) => { Object.assign(tab, p); return tab; },
      sendMessage: async (_id: number, msg: J) => {
        if (msg.type === "AGENT_SESSION") return { ok: true, session: "signed_in" };
        if (msg.type === "GW_IDS") return { ok: true, ids: { companyId: "11", recruiterId: "22" } };
        if (msg.type === "GW_FETCH") return opts.gw(msg);
        return opts.page ? opts.page(msg) : { ok: false };
      },
    },
    scripting: { executeScript: async () => [] },
  };
  const fetchFake = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname.replace("/api/extension", "");
    if (init?.body instanceof FormData) {
      const f = init.body.get("file") as File;
      uploads.push({ path, jobId: init.body.get("jobId") as string | null, fileType: f.type });
      return Response.json({ resumeScore: 81 });
    }
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ path, body });
    if (path === "/agent/heartbeat") {
      if (opts.hangHeartbeat) return new Promise((_r, rej) => init?.signal?.addEventListener("abort", () => rej(new Error("aborted"))));
      return Response.json({ commands: [], tasks: [], ai: null });
    }
    if (path === "/agent/unlock-queue") {
      const item = queue.shift();
      return Response.json({ items: item ? [item] : [], usage: { used: 1, cap: 5, remaining: item ? 4 : 0, minScore: 63, resetsAt: "x" } });
    }
    if (path === "/agent/unlock-result" || path === "/agent/profile-text") return Response.json({ ok: true });
    if (path === "/score-profile") return Response.json({ audit: { score: 80 } });
    if (path === "/import-candidate") return Response.json({ candidate: { id: "cand-1" } });
    return Response.json({});
  }) as unknown as typeof fetch;
  const agent = createAgent({ chrome: chromeFake, fetch: fetchFake, now: () => Date.now(), sleep: async () => {}, heartbeatTimeoutMs: opts.heartbeatTimeoutMs });
  return { agent, store, calls, uploads };
}

const item = (n = 1, url = "https://resdex.naukri.com/profile?resId=R1&uname=U1&searchParamStr=S1&sid=9") => ({ unlockId: `unlock-${n}`, candidateId: `cand-${n}`, name: `Cand ${n}`, profileUrl: url, naukriId: null, score: 80 });
const waitFor = async (cond: () => boolean, ms = 3000) => { const t = Date.now(); while (!cond() && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 10)); };
const profileJson = JSON.stringify({ name: "Cand 1", skills: ["Master Data Management", "Data Governance"], experience: [{ designation: "MDM Lead", companyName: "Acme" }], summary: "Led data governance programmes for retail clients." });

describe("credit-gated unlock worker", () => {
  it("direct route: profile + HTML CV + CV file, uploaded with the job id, reported done", async () => {
    const seen: string[] = [];
    const t = setup({
      queue: [item()],
      gw: (m) => {
        seen.push(`${m.method} ${m.url}`);
        if (/\/htmlcv/.test(m.url)) return { ok: true, status: 200, contentType: "text/html", text: "<p>Master Data Management lead, 9 years, data governance and migration.</p>" };
        if (/download\/resume/.test(m.url)) return { ok: true, status: 200, contentType: "application/pdf", base64: btoa("%PDF-1.4 fake") };
        return { ok: true, status: 200, contentType: "application/json", text: profileJson };
      },
    });
    await t.agent.tick(true);
    await waitFor(() => t.calls.some((c) => c.path === "/agent/unlock-result"));
    const result = t.calls.find((c) => c.path === "/agent/unlock-result")!.body;
    assert.equal(result.status, "done");
    assert.equal(result.creditSpent, true);
    assert.ok(t.calls.some((c) => c.path === "/agent/profile-text" && /Master Data Management/.test(c.body.rawText) && c.body.candidateId === "cand-1"));
    assert.deepEqual(t.uploads.map((u) => [u.path, u.jobId, u.fileType]), [["/candidates/cand-1/resume", "11111111-1111-4111-8111-111111111111", "application/pdf"]]);
    // company / recruiter ids come from what was learned, the candidate's params from its own link, AT is the current time
    assert.ok(seen.every((s) => s.includes("/companies/11/recruiters/22/jsprofile")), seen.join("\n"));
    assert.ok(seen.some((s) => /download\/resume\?AT=\d{10}&resId=R1&uname=U1&searchParamStr=S1&sid=9/.test(s)));
  });

  it("falls back to the page-driven route when Naukri does not accept the direct call", async () => {
    const t = setup({
      queue: [item()],
      gw: () => ({ ok: false, status: 404, contentType: "", text: "not found" }),
      page: (m) => {
        if (m.type === "READ_PROFILE") return { open: true, rawText: "Cand 1\n9 years MDM", url: "https://resdex.naukri.com/p", cvLinks: [{ href: "https://resdex.naukri.com/cv" }] };
        if (m.type === "FETCH_CV") return { ok: true, name: "cv.pdf", mime: "application/pdf", base64: btoa("%PDF-1.4 fake") };
        return { ok: true, session: "signed_in" };
      },
    });
    await t.agent.tick(true);
    await waitFor(() => t.calls.some((c) => c.path === "/agent/unlock-result"));
    const result = t.calls.find((c) => c.path === "/agent/unlock-result")!.body;
    assert.equal(result.status, "done", JSON.stringify(result));
    assert.equal(result.creditSpent, true);
    assert.equal(t.uploads[0]?.jobId, "11111111-1111-4111-8111-111111111111");
    const diag = t.store["agent.gwDiag"] as Array<{ kind: string; status: number }>;
    assert.ok(diag.some((d) => d.kind === "profile" && d.status === 404), "the refusal is visible in the diagnostics");
  });

  it("a candidate whose link has no candidate parameters goes straight to the page-driven route", async () => {
    const calledGw: string[] = [];
    const t = setup({
      queue: [item(1, "https://resdex.naukri.com/profile/abc")],
      gw: (m) => { calledGw.push(m.url); return { ok: false, status: 500, contentType: "" }; },
      page: (m) => (m.type === "READ_PROFILE" ? { open: false } : { ok: true, session: "signed_in" }),
    });
    await t.agent.tick(true);
    await waitFor(() => t.calls.some((c) => c.path === "/agent/unlock-result"));
    assert.equal(calledGw.length, 0);
    const result = t.calls.find((c) => c.path === "/agent/unlock-result")!.body;
    assert.equal(result.status, "unavailable");
    assert.equal(result.creditSpent, false, "a profile that never opened spent nothing");
  });

  it("a session problem stops the worker and backs off for 30 minutes; a rate limit for 6 hours", async () => {
    const t = setup({ queue: [item(1), item(2)], gw: () => ({ ok: false, status: 403, contentType: "", problem: "session" }) });
    await t.agent.tick(true);
    await waitFor(() => t.calls.some((c) => c.path === "/agent/unlock-result"));
    await new Promise((r) => setTimeout(r, 50));
    const results = t.calls.filter((c) => c.path === "/agent/unlock-result");
    assert.equal(results.length, 1, "the second candidate was not touched");
    assert.equal(results[0]!.body.status, "failed");
    assert.equal(results[0]!.body.creditSpent, false);
    const until = t.store["agent.backoffUntil"] as number;
    assert.ok(until - Date.now() > 29 * 60_000 && until - Date.now() < 31 * 60_000);

    const r = setup({ queue: [item(1)], gw: () => ({ ok: false, status: 429, contentType: "", problem: "rate" }) });
    await r.agent.tick(true);
    await waitFor(() => r.calls.some((c) => c.path === "/agent/unlock-result"));
    await new Promise((x) => setTimeout(x, 50));
    assert.ok((r.store["agent.backoffUntil"] as number) - Date.now() > 5.9 * 3600_000);
  });

  it("does nothing when the platform has no candidate to open (cap reached / none above the threshold), or when auto-open is off", async () => {
    const t = setup({ queue: [], gw: () => { throw new Error("must not be called"); } });
    await t.agent.tick(true);
    await waitFor(() => t.calls.some((c) => c.path === "/agent/unlock-queue"));
    await new Promise((x) => setTimeout(x, 30));
    assert.equal(t.calls.filter((c) => c.path === "/agent/unlock-result").length, 0);
    assert.match((t.store["agent.unlock"] as { note: string }).note, /Daily limit reached|No candidate/);

    const off = setup({ queue: [item()], gw: () => { throw new Error("must not be called"); } });
    off.store.settings = { autoOpen: false };
    await off.agent.tick(true);
    await new Promise((x) => setTimeout(x, 60));
    assert.equal(off.calls.filter((c) => c.path === "/agent/unlock-queue").length, 0);
  });

  it("a hung heartbeat times out instead of freezing the agent, and the next tick works again", async () => {
    const t = setup({ queue: [], gw: () => ({ ok: false, status: 0, contentType: "" }), hangHeartbeat: true, heartbeatTimeoutMs: 120 });
    const started = Date.now();
    await t.agent.tick(true); // returns after the timeout, not never
    assert.ok(Date.now() - started < 3000, "the tick ended");
    const status = t.store["agent.status"] as { connected: boolean; error: string };
    assert.equal(status.connected, false);
    assert.match(status.error, /did not answer/);
    await t.agent.tick(true); // not stuck: a new tick can start
  });
});
