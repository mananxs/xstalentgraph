import { attemptsFor, candidateParams, flattenToText, hasCandidateParams, htmlToText, humanDelay, listingToCards, type CandidateParams, type GwAttempt, type GwIds } from "../shared/gateway";
import { DEFAULT_SETTINGS, K, type ActiveJob, type AgentRun, type AgentRunState, type Config, type FieldVerdict, type JobSummary, type ProfileSnapshot, type SearchFill, type Settings } from "../shared/types";
import { freshLinkFor, LINK_EXPIRED_REASON, linkProblem, looksLikeNaukriError, safeReturnUrl } from "../shared/naukriPage";
import { toActive } from "../sidepanel/searchParams";

/**
 * XS-Hunt agent (service-worker side): the extension's half of the platform <-> extension protocol.
 *
 *   heartbeat  -> platform: "I am alive, and in the Resdex tab I SEE: signed_in / signed_out / captcha / expired / no_tab"
 *   platform   -> commands: check_session, apply_filters, start/pause/resume/stop_sourcing, retrieve_profiles
 *   extension  -> ack, then a RESULT that says what really happened (filters are read back from the Naukri form first)
 *   page agent -> capture (cards per result page), events (progress / warnings / errors)
 *
 * No Naukri cookie, token or session value ever leaves the browser: the platform only receives card text, profile text, CV files the
 * recruiter's own session was allowed to open, and status words.
 * Everything is persisted in chrome.storage.local, so a restarted browser or a killed worker picks up where it stopped.
 */

export interface AgentDeps {
  chrome: typeof chrome;
  fetch: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Extension version reported to the platform. */
  version?: string;
  /** Time limit of the heartbeat call (default 20 s). Tests shorten it. */
  heartbeatTimeoutMs?: number;
}

type Json = Record<string, unknown>;
export interface Command {
  id: string;
  taskId: string;
  messageId: string;
  type: string;
  payload: Json;
  status: string;
}
interface RetrievalItem {
  id: string;
  candidateId: string;
  name: string | null;
  profileUrl: string | null;
}
interface RetrievalState {
  commandId: string;
  jobId: string;
  items: RetrievalItem[];
  index: number;
  results: Array<{ requestId: string; status: "done" | "partial" | "failed" | "unavailable"; reason?: string }>;
  returnUrl: string | null;
}

export const AGENT = { activeJobAt: "agent.activeJobAt", run: "agent.run", deviceId: "agent.deviceId", processed: "agent.processed", outbox: "agent.outbox", tab: "agent.tabId", status: "agent.status", retrieval: "agent.retrieval", unlock: "agent.unlock", gwDiag: "agent.gwDiag", backoff: "agent.backoffUntil", similarAt: "agent.similarAt" } as const;
const GW_LEARN_KEY = "gw.learn";
const RESDEX = "https://resdex.naukri.com/";
const MAX_PROCESSED = 200;

export interface AgentStatus {
  connected: boolean;
  lastOkAt: number | null;
  error: string | null;
  naukri: string;
  taskId: string | null;
  run: AgentRun | null;
  note: string | null;
}

export function createAgent(deps: AgentDeps) {
  const c = deps.chrome;
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const version = deps.version ?? "2.0.0";
  let ticking = false;
  let tickStartedAt = 0;
  let lastTickAt = 0;
  let unlocking = false;
  let analyzing = false;

  /* ───────────── storage helpers ───────────── */
  const get = async <T>(key: string): Promise<T | undefined> => ((await c.storage.local.get(key))[key] as T | undefined);
  const set = (key: string, value: unknown) => c.storage.local.set({ [key]: value });
  async function patchStatus(p: Partial<AgentStatus>) {
    const cur = (await get<AgentStatus>(AGENT.status)) ?? { connected: false, lastOkAt: null, error: null, naukri: "unknown", taskId: null, run: null, note: null };
    await set(AGENT.status, { ...cur, ...p });
  }
  async function deviceId(): Promise<string> {
    let id = await get<string>(AGENT.deviceId);
    if (!id) {
      id = `dev-${crypto.randomUUID()}`;
      await set(AGENT.deviceId, id);
    }
    return id;
  }

  /* ───────────── platform calls ───────────── */
  class Unauthorized extends Error {}
  /** Every platform call has a time limit: a hung request used to freeze the whole agent (the heartbeat waited for it forever). */
  async function api<T>(path: string, body?: unknown, formData?: FormData, timeoutMs = formData ? 90_000 : 30_000): Promise<T> {
    const cfg = await get<Config>(K.config);
    if (!cfg?.baseUrl || !cfg.apiKey) throw new Unauthorized("Not logged in to XS-Hunt.");
    let res: Response;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      res = await deps.fetch(`${cfg.baseUrl.replace(/\/+$/, "")}/api/extension${path}`, {
        method: body === undefined && !formData ? "GET" : "POST",
        headers: { Authorization: `Bearer ${cfg.apiKey}`, ...(formData ? {} : { "Content-Type": "application/json" }) },
        body: formData ?? (body === undefined ? undefined : JSON.stringify(body)),
        signal: ctl.signal,
      });
    } catch (e) {
      throw new Error(ctl.signal.aborted ? `${cfg.baseUrl} did not answer in ${Math.round(timeoutMs / 1000)} s.` : `Cannot reach ${cfg.baseUrl}.`);
    } finally {
      clearTimeout(timer);
    }
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (res.status === 401) throw new Unauthorized(data.error ?? "Session expired.");
    if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
    return data as T;
  }

  /* ───────────── the controlled Resdex tab ───────────── */
  async function resdexTabs(): Promise<chrome.tabs.Tab[]> {
    return c.tabs.query({ url: `${RESDEX}*` }).catch(() => []);
  }
  async function findTab(): Promise<number | null> {
    const saved = await get<number>(AGENT.tab);
    const tabs = await resdexTabs();
    if (saved && tabs.some((t) => t.id === saved)) return saved;
    const pick = tabs.find((t) => t.active) ?? tabs[0];
    if (pick?.id) {
      await set(AGENT.tab, pick.id);
      return pick.id;
    }
    return null;
  }
  async function ensureTab(): Promise<number> {
    const existing = await findTab();
    if (existing) return existing;
    const tab = await c.tabs.create({ url: RESDEX, active: false });
    await waitComplete(tab.id!);
    await set(AGENT.tab, tab.id);
    return tab.id!;
  }
  async function waitComplete(tabId: number, timeoutMs = 30_000): Promise<void> {
    const start = now();
    while (now() - start < timeoutMs) {
      const t = await c.tabs.get(tabId).catch(() => null);
      if (!t) throw new Error("The Resdex tab was closed.");
      if (t.status === "complete") return;
      await sleep(400);
    }
    throw new Error("The Resdex page did not finish loading.");
  }
  async function ask<T = Json>(tabId: number, msg: Json, retried = false): Promise<T> {
    try {
      return (await c.tabs.sendMessage(tabId, msg)) as T;
    } catch (e) {
      if (retried) throw e;
      await c.scripting.executeScript({ target: { tabId }, files: ["content.js", "agent.js", "gateway.js"] }).catch(() => {});
      await sleep(400);
      return ask<T>(tabId, msg, true);
    }
  }
  async function readSession(tabId: number): Promise<string> {
    try {
      const r = await ask<{ ok?: boolean; session?: string }>(tabId, { type: "AGENT_SESSION" });
      return r?.session && r.session !== "unknown" ? r.session : "unknown";
    } catch {
      return "unknown";
    }
  }
  /**
   * The Naukri state the platform is told. The remembered tab is read first; when it is not signed in (an old background tab, a tab
   * left on an error page) any other open Resdex tab that IS signed in wins and becomes the controlled tab, so an active, working
   * Resdex tab is never reported as "not ready" because of a stale one.
   */
  async function sessionNow(): Promise<{ state: string; tabId: number | null }> {
    const tabId = await findTab();
    if (!tabId) return { state: "no_tab", tabId: null };
    const state = await readSession(tabId);
    if (state === "signed_in") return { state, tabId };
    const others = (await resdexTabs()).filter((t) => t.id && t.id !== tabId).sort((x, y) => Number(!!y.active) - Number(!!x.active));
    for (const t of others) {
      if ((await readSession(t.id!)) === "signed_in") {
        await set(AGENT.tab, t.id);
        return { state: "signed_in", tabId: t.id! };
      }
    }
    return { state, tabId };
  }

  /* ───────────── outbox: never lose a captured page ───────────── */
  async function flushOutbox() {
    const box = (await get<Array<{ taskId: string; page: number; cards: unknown[] }>>(AGENT.outbox)) ?? [];
    if (!box.length) return;
    const left: typeof box = [];
    for (const item of box) {
      try {
        await api("/agent/capture", item);
      } catch (e) {
        if (e instanceof Unauthorized) throw e;
        if (/not found|404/i.test((e as Error).message)) continue; // the task is gone: drop it
        left.push(item);
      }
    }
    await set(AGENT.outbox, left.slice(-50));
  }

  async function capture(taskId: string, page: number, cards: unknown[]) {
    try {
      return await api<{ captured: number; duplicates: number; limitReached: boolean }>("/agent/capture", { taskId, page, cards });
    } catch (e) {
      if (e instanceof Unauthorized) throw e;
      const box = (await get<unknown[]>(AGENT.outbox)) ?? [];
      await set(AGENT.outbox, [...box, { taskId, page, cards }].slice(-50));
      throw e;
    }
  }

  async function event(taskId: string, kind: string, message: string, data: Json = {}, state?: AgentRunState, error?: string) {
    try {
      await api("/agent/events", { taskId, events: [{ kind, message, data }], ...(state ? { state } : {}), ...(error ? { error } : {}) });
    } catch {
      /* progress events are best effort */
    }
  }

  /* ───────────── commands ───────────── */
  const processedMap = async () => ((await get<Record<string, { at: number; result: Json }>>(AGENT.processed)) ?? {});
  async function remember(messageId: string, result: Json) {
    const map = await processedMap();
    map[messageId] = { at: now(), result };
    const keep = Object.entries(map).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_PROCESSED);
    await set(AGENT.processed, Object.fromEntries(keep));
  }

  async function adoptJob(payload: Json) {
    const job = payload.job as JobSummary | undefined;
    if (job?.id) await set(K.activeJob, toActive(job) satisfies ActiveJob);
  }

  async function setRun(patch: Partial<AgentRun> & { taskId: string }): Promise<AgentRun> {
    const cur = await get<AgentRun>(AGENT.run);
    const next: AgentRun = cur && cur.taskId === patch.taskId ? { ...cur, ...patch } : { state: "idle", limits: { maxPages: 5, maxCandidates: 100, delaySeconds: 6 }, page: 1, pagesDone: 0, captured: 0, ...patch };
    await set(AGENT.run, next);
    return next;
  }

  async function execute(cmd: Command): Promise<Json> {
    const p = cmd.payload;
    switch (cmd.type) {
      case "check_session": {
        const s = await sessionNow();
        return { status: "done", session: s.state };
      }
      case "apply_filters": {
        await adoptJob(p);
        const tabId = await ensureTab();
        const fill = p.filters as SearchFill;
        const report = await ask<{ ok?: boolean; error?: string; fields?: Array<{ key: string; status: "filled" | "manual" | "missing" }> }>(tabId, { type: "FILL_RESDEX_SEARCH", fields: fill });
        if (!report || report.ok === false) return { status: "failed", error: report?.error ?? "Resdex did not accept the search fields (is the page a Resdex search page?)." };
        await sleep(600); // let the form settle before reading it back
        const filled = Object.fromEntries((report.fields ?? []).map((f) => [f.key, f.status]));
        const verify = await ask<{ ok?: boolean; fields?: Record<string, FieldVerdict> }>(tabId, { type: "AGENT_VERIFY_FILTERS", fill, filled });
        if (!verify?.fields) return { status: "failed", error: "The filters were typed but could not be read back, so they are not confirmed." };
        return { status: "done", fields: verify.fields };
      }
      case "start_sourcing":
      case "resume_sourcing": {
        await adoptJob(p);
        const limits = (p.limits as AgentRun["limits"] | undefined) ?? undefined;
        const run = await setRun({ taskId: cmd.taskId, jobId: (p.job as JobSummary | undefined)?.id, state: "running", ...(limits ? { limits } : {}) });
        const tabId = await ensureTab();
        const s = await sessionNow();
        if (s.state !== "signed_in") {
          await setRun({ taskId: cmd.taskId, state: "paused" });
          return { status: "failed", error: `Naukri is not ready (${s.state.replace("_", " ")}). Sign in to Resdex and start again.` };
        }
        await ask(tabId, { type: "AGENT_RUN" }).catch(() => null);
        return { status: "done", state: run.state };
      }
      case "pause_sourcing":
        await setRun({ taskId: cmd.taskId, state: "paused" });
        return { status: "done", state: "paused" };
      case "stop_sourcing":
        await setRun({ taskId: cmd.taskId, state: "stopped" });
        return { status: "done", state: "stopped" };
      case "retrieve_profiles":
        return retrieve(cmd);
      default:
        return { status: "failed", error: `Unknown command ${cmd.type}` };
    }
  }

  /* ───────────── credit-gated profile / CV retrieval ───────────── */
  async function retrieve(cmd: Command): Promise<Json> {
    const p = cmd.payload;
    if (p.creditAck !== true) return { status: "failed", error: "The recruiter did not approve the Naukri credit warning." };
    const jobId = (p.job as JobSummary | undefined)?.id ?? "";
    let st = await get<RetrievalState>(AGENT.retrieval);
    if (!st || st.commandId !== cmd.id) {
      const tabId0 = await ensureTab();
      const tab = await c.tabs.get(tabId0).catch(() => null);
      st = { commandId: cmd.id, jobId, items: (p.requests as RetrievalItem[]) ?? [], index: 0, results: [], returnUrl: safeReturnUrl(tab?.url, RESDEX) };
      await refreshLinks(tabId0, st.items); // while the results page is still on screen: its cards carry current links
      await set(AGENT.retrieval, st);
    }
    await adoptJob(p);
    const tabId = await ensureTab();
    for (; st.index < st.items.length; st.index++) {
      const item = st.items[st.index]!;
      let outcome: RetrievalState["results"][number];
      let stopped = false;
      try {
        // Same route as the automatic unlock: Resdex's own calls from the Resdex tab first (the tab is not moved), then the page-driven route.
        const o = await openOne(jobId, { unlockId: item.id, candidateId: item.candidateId, name: item.name, profileUrl: item.profileUrl, naukriId: null, score: 0 });
        outcome = { requestId: item.id, status: o.status, ...(o.reason ? { reason: o.reason } : {}) };
        stopped = Boolean(o.stop);
      } catch (e) {
        outcome = { requestId: item.id, status: "failed", reason: (e as Error).message };
      }
      st.results.push(outcome);
      await set(AGENT.retrieval, st); // progress survives a worker restart; a finished candidate is never opened again
      if (stopped || (outcome.reason && /session|captcha|signed/i.test(outcome.reason) && outcome.status === "failed")) {
        for (st.index++; st.index < st.items.length; st.index++) st.results.push({ requestId: st.items[st.index]!.id, status: "failed", reason: "Stopped: the Naukri session was lost." });
        break;
      }
      if (st.index < st.items.length - 1) await sleep(4000 + Math.random() * 4000); // behave like a person, one profile at a time
    }
    // Back to the results page only when the tab was moved away from it (never reload a page that is already there).
    const here = await c.tabs.get(tabId).catch(() => null);
    if (st.returnUrl && here?.url !== st.returnUrl) await c.tabs.update(tabId, { url: st.returnUrl }).catch(() => null);
    await c.storage.local.remove(AGENT.retrieval);
    // The platform rejects a whole result whose reason is over 400 characters, which would leave every request "pending" for ever.
    return { status: "done", items: st.results.map((r) => (r.reason && r.reason.length > 380 ? { ...r, reason: `${r.reason.slice(0, 377)}...` } : r)) };
  }

  /** The links the candidate cards on the Resdex page show right now (read-only). Stored links carry search-scoped parameters that expire. */
  async function currentCards(tabId: number): Promise<Array<{ rawText: string; profileUrl: string | null }>> {
    const r = await ask<{ cards?: Array<{ rawText: string; profileUrl: string | null }> }>(tabId, { type: "AGENT_READ_CARDS" }).catch(() => null);
    return Array.isArray(r?.cards) ? r!.cards! : [];
  }
  async function refreshLinks(tabId: number, items: Array<{ name: string | null; profileUrl: string | null }>) {
    const cards = await currentCards(tabId);
    if (!cards.length) return;
    for (const it of items) {
      const fresh = freshLinkFor(it.name, cards);
      if (fresh) it.profileUrl = fresh;
    }
  }

  /**
   * The CV through Resdex's own download call (verified on a real page: GET .../jsprofile/download/resume with AT, resId, uname, searchParamStr, sid
   * answers application/pdf). The candidate parameters are the ones the open profile page used for itself.
   */
  async function cvViaGateway(tabId: number): Promise<{ got?: { name: string; mime: string; base64: string }; error?: string }> {
    const cand = (await ask<{ cand?: CandidateParams | null }>(tabId, { type: "GW_CAND" }).catch(() => null))?.cand;
    if (!cand || !hasCandidateParams(cand)) return { error: "the page's own profile request was not seen, so this candidate's ids are unknown" };
    const ids = await learnedIds(tabId);
    if (!ids) return { error: "the Resdex account ids are not known yet" };
    const r = await gwTry(tabId, "resume", attemptsFor("resume", ids, cand, now()).slice(0, 1), "base64");
    if (r.problem) return { error: `Naukri said: ${r.problem}` };
    const type = (r.reply?.contentType ?? "").split(";")[0]!.trim();
    if (!r.reply?.base64 || !/pdf|msword|officedocument|rtf|octet-stream/i.test(type)) return { error: "Resdex did not return a CV file" };
    const ext = /pdf/i.test(type) ? ".pdf" : /officedocument/i.test(type) ? ".docx" : /rtf/i.test(type) ? ".rtf" : /msword/i.test(type) ? ".doc" : ".pdf";
    return { got: { name: `cv${ext}`, mime: type || "application/pdf", base64: r.reply.base64 } };
  }

  /** `opened` = the full profile really opened in the recruiter's session (a Naukri credit may have been used), whatever happened afterwards. */
  async function retrieveOne(tabId: number, jobId: string, item: RetrievalItem): Promise<{ outcome: RetrievalState["results"][number]; opened: boolean }> {
    const res = (status: "done" | "partial" | "failed" | "unavailable", reason?: string, opened = false) => ({ outcome: { requestId: item.id, status, ...(reason ? { reason } : {}) }, opened });
    if (!item.profileUrl || !/^https:\/\/([\w-]+\.)*naukri\.com\//i.test(item.profileUrl)) return res("unavailable", "No usable Naukri profile link for this candidate.");
    const expired = async () => linkProblem((await c.tabs.get(tabId).catch(() => null))?.url) !== null;
    await c.tabs.update(tabId, { url: item.profileUrl });
    await sleep(800);
    await waitComplete(tabId);
    if (await expired()) return res("unavailable", LINK_EXPIRED_REASON);
    await sleep(2500);
    if (await expired()) return res("unavailable", LINK_EXPIRED_REASON); // Naukri can redirect after the page has loaded
    const s = await ask<{ session?: string }>(tabId, { type: "AGENT_SESSION" }).catch(() => ({ session: "unknown" }));
    if (s.session && s.session !== "signed_in" && s.session !== "unknown") return res("failed", `Naukri session problem (${s.session.replace("_", " ")}); stopped.`);
    // Resdex draws the profile after the page has loaded: look for it for up to ~12 s instead of once.
    let prof: ProfileSnapshot | null = null;
    for (let tries = 0; tries < 8; tries++) {
      prof = await ask<ProfileSnapshot>(tabId, { type: "READ_PROFILE" }).catch(() => null);
      if (prof?.open) break;
      if (await expired()) return res("unavailable", LINK_EXPIRED_REASON);
      await sleep(1500);
    }
    if (!prof?.open) return res("unavailable", `Naukri did not show the full profile. It may need a view credit, or the link has expired. Nothing was spent by XS-Hunt.${prof?.diag ? ` (${prof.diag})` : ""}`);

    // From here the profile is open (a Naukri credit may have been used). Each part is saved and reported on its own: the CV file, the profile
    // text and the scores. "done" only when all of them are saved; nothing is lost because another part failed.
    // 1. The CV file first (no AI needed; the file is what the recruiter wants most).
    let got: { ok?: boolean; error?: string; name?: string; mime?: string; base64?: string } | null = null;
    let cvError = "download failed";
    if (prof.cvLinks?.length) {
      // The next link is tried only when the last one answered with something that is not a file (e.g. an HTML viewer page).
      for (const link of prof.cvLinks.slice(0, 3)) {
        const r = await ask<{ ok: boolean; error?: string; name?: string; mime?: string; base64?: string }>(tabId, { type: "FETCH_CV", href: link.href }).catch(() => null);
        if (r?.ok && r.base64) {
          got = r;
          break;
        }
        cvError = r?.error ?? "download failed";
        if (!/did not return/i.test(cvError)) break;
      }
    } else {
      // No link: Resdex keeps the CV behind a button (Download Resume). The button only makes one gateway call; that same call is made here,
      // with the ids the page itself used for this candidate. The button is never clicked.
      const g = await cvViaGateway(tabId);
      got = g.got ?? null;
      cvError = g.error ?? cvError;
    }
    // 2. The profile: scored, filed, or at least its text kept. These calls run an AI judge, so they get more than the usual 30 s.
    const slow = 100_000;
    let importedId = item.candidateId;
    let profile: "full" | "text" | "none" = "none";
    let profileWhy = "";
    try {
      const { audit } = await api<{ audit: Json }>("/score-profile", { jobId, rawText: prof.rawText, profileUrl: prof.url }, undefined, slow);
      const saved = await api<{ candidate: { id: string } }>("/import-candidate", { jobId, profileUrl: prof.url, rawText: prof.rawText, audit }, undefined, slow);
      importedId = saved.candidate.id;
      profile = "full";
    } catch (e) {
      if (e instanceof Unauthorized) throw e;
      profileWhy = (e as Error).message.slice(0, 140);
      const textSaved = await api("/agent/profile-text", { jobId, candidateId: item.candidateId, rawText: prof.rawText }, undefined, slow).then(() => true).catch(() => false);
      profile = textSaved ? "text" : "none";
    }
    // 3. Store the CV file with the candidate the recruiter selected (the platform also scores it against the job).
    let cvSaved = false;
    let cvWhy = got?.base64 ? "" : `CV not retrieved: ${cvError}.`;
    if (got?.base64) {
      const bytes = Uint8Array.from(atob(got.base64), (ch) => ch.charCodeAt(0));
      const form = (withJob: boolean) => {
        const fd = new FormData();
        fd.append("file", new File([bytes], got!.name ?? "cv.pdf", { type: got!.mime }));
        if (withJob) fd.append("jobId", jobId); // the platform scores the CV against this job
        return fd;
      };
      try {
        await api(`/candidates/${item.candidateId}/resume`, undefined, form(true));
        cvSaved = true;
        // /import-candidate can answer with another row for the same person: it gets the file too.
        if (importedId !== item.candidateId) await api(`/candidates/${importedId}/resume`, undefined, form(false)).catch(() => null);
      } catch (e) {
        if (e instanceof Unauthorized) throw e;
        cvWhy = `The CV was downloaded but not saved: ${(e as Error).message.slice(0, 140)}`;
      }
    } else if (!prof.cvLinks?.length) {
      cvWhy = `${prof.cvButton ? `The CV is behind a "${prof.cvButton}" button, not a link, and` : "No CV link is visible, and"} XS-Hunt could not fetch it: ${cvError}.`;
    }
    if (profile === "full" && cvSaved) return res("done", undefined, true);
    const profileNote = profile === "full" ? "Profile saved." : profile === "text" ? `Profile text saved but not scored: ${profileWhy}.` : `Profile could not be saved: ${profileWhy}.`;
    const note = `${cvSaved ? "CV saved." : cvWhy} ${profileNote}`.replace(/\.\./g, ".").trim();
    if (profile === "none" && !cvSaved) return res("failed", `Profile opened (a Naukri credit may have been used) but nothing could be saved. ${cvWhy} ${profileWhy}`.slice(0, 380), true);
    return res("partial", note.slice(0, 380), true);
  }

  /* ───────────── gateway calls (made inside the Resdex tab, with its own session) ───────────── */
  interface GwReply { ok: boolean; status: number; contentType: string; text?: string; base64?: string; problem?: "session" | "rate" | null; error?: string }
  const settingsNow = async (): Promise<Settings> => ({ ...DEFAULT_SETTINGS, ...((await get<Partial<Settings>>(K.settings)) ?? {}) });

  /** The last direct calls and what Naukri answered, so a refusal is visible instead of silent (agent.gwDiag). */
  async function diag(kind: string, status: number, note = "") {
    const list = (await get<Array<{ kind: string; status: number; at: number; note: string }>>(AGENT.gwDiag)) ?? [];
    await set(AGENT.gwDiag, [{ kind, status, at: now(), note }, ...list].slice(0, 12));
  }
  async function learnedIds(tabId: number): Promise<GwIds | null> {
    const l = await get<{ ids?: GwIds }>(GW_LEARN_KEY);
    if (l?.ids) return l.ids;
    const r = await ask<{ ids?: GwIds | null }>(tabId, { type: "GW_IDS" }).catch(() => null);
    return r?.ids ?? null;
  }
  /** The attempts of one call in order; the first accepted reply wins. A session / rate problem ends everything at once. */
  async function gwTry(tabId: number, kind: string, attempts: GwAttempt[], as: "text" | "base64"): Promise<{ reply?: GwReply; problem?: "session" | "rate" }> {
    for (const a of attempts) {
      const reply = await ask<GwReply>(tabId, { type: "GW_FETCH", ...a, as }).catch((e) => ({ ok: false, status: 0, contentType: "", error: (e as Error).message }) as GwReply);
      await diag(kind, reply.status, reply.error ?? a.method);
      if (reply.problem) return { problem: reply.problem };
      if (reply.ok) return { reply };
      await sleep(500 + Math.random() * 700);
    }
    return {};
  }
  const backoffFor = (problem: "session" | "rate") => (problem === "rate" ? 6 * 3600_000 : 30 * 60_000);

  /* ───────────── credit-gated unlock: open the profile, download + score the CV ───────────── */
  interface UnlockItem { unlockId: string; candidateId: string; name: string | null; profileUrl: string | null; naukriId: string | null; score: number }
  interface UnlockOutcome { status: "done" | "partial" | "failed" | "unavailable"; creditSpent: boolean; reason?: string; stop?: "session" | "rate" }

  /** Direct route: Resdex's own gateway calls from the Resdex tab. null = not possible for this candidate (the page-driven route takes over). */
  /** Why Resdex's own calls were not used for the last candidate (shown with a failure so it can be explained). */
  let directNote = "";
  async function openDirect(jobId: string, item: UnlockItem): Promise<UnlockOutcome | null> {
    directNote = "";
    const params = candidateParams(item.profileUrl);
    if (!hasCandidateParams(params)) {
      directNote = "the stored link has no candidate ids";
      return null;
    }
    const tabId = await ensureTab();
    const ids = await learnedIds(tabId);
    if (!ids) {
      directNote = "Resdex account ids not learned yet (run one search in Resdex first)";
      return null;
    }
    const profile = await gwTry(tabId, "profile", attemptsFor("profile", ids, params, now()), "text");
    if (profile.problem) return { status: "failed", creditSpent: false, reason: `Naukri said: ${profile.problem}.`, stop: profile.problem };
    const body = profile.reply?.text ?? "";
    // Not accepted (too short, or an expired-link / login page that came back as 200): nothing was opened, use the fallback.
    if (!profile.reply || body.trim().length < 50 || looksLikeNaukriError(body)) {
      directNote = !profile.reply ? "Resdex did not answer the profile call" : "Resdex answered with an error page, not a profile";
      return null;
    }
    // From here the profile was opened (a credit may be spent): whatever fails next, the outcome is at least "partial".
    let profileText: string;
    try {
      profileText = flattenToText(JSON.parse(body));
    } catch {
      profileText = htmlToText(body);
    }
    await sleep(700 + Math.random() * 900);
    const cv = await gwTry(tabId, "htmlcv", attemptsFor("htmlcv", ids, params, now()), "text");
    const cvText = cv.reply?.text && !looksLikeNaukriError(cv.reply.text) ? htmlToText(cv.reply.text) : "";
    const rawText = [item.name, profileText, cvText && `CV (HTML):\n${cvText}`].filter(Boolean).join("\n\n").slice(0, 55_000);
    const profileSaved = rawText.length >= 80 ? await api("/agent/profile-text", { jobId, candidateId: item.candidateId, rawText }).then(() => true).catch(() => false) : false;
    const lead = profileSaved ? "Profile read." : "Profile opened but its text was not saved.";
    if (cv.problem) return { status: "partial", creditSpent: true, reason: `${lead} Naukri said: ${cv.problem}.`, stop: cv.problem };
    await sleep(700 + Math.random() * 900);
    const file = await gwTry(tabId, "resume", attemptsFor("resume", ids, params, now()).slice(0, 1), "base64");
    if (file.problem) return { status: "partial", creditSpent: true, reason: `${lead} Naukri said: ${file.problem}.`, stop: file.problem };
    if (!file.reply?.base64) return { status: "partial", creditSpent: true, reason: `${lead} The CV file was not returned.` };
    try {
      const bytes = Uint8Array.from(atob(file.reply.base64), (ch) => ch.charCodeAt(0));
      const fd = new FormData();
      fd.append("file", new File([bytes], "cv", { type: file.reply.contentType.split(";")[0] || "application/pdf" }));
      fd.append("jobId", jobId);
      await api(`/candidates/${item.candidateId}/resume`, undefined, fd);
      return profileSaved ? { status: "done", creditSpent: true } : { status: "partial", creditSpent: true, reason: `${lead} The CV file was saved.` };
    } catch (e) {
      return { status: "partial", creditSpent: true, reason: `${lead} The CV was not saved: ${(e as Error).message.slice(0, 160)}` };
    }
  }

  /** Fallback route: open the profile page in the Resdex tab like a person would, read it and fetch the CV link on it. */
  async function openByPage(jobId: string, item: UnlockItem): Promise<UnlockOutcome> {
    const tabId = await ensureTab();
    const tab = await c.tabs.get(tabId).catch(() => null);
    const back = safeReturnUrl(tab?.url, RESDEX);
    try {
      const { outcome: r, opened } = await retrieveOne(tabId, jobId, { id: item.unlockId, candidateId: item.candidateId, name: item.name, profileUrl: item.profileUrl });
      const stop = r.reason && /session|captcha|signed/i.test(r.reason) ? ("session" as const) : undefined;
      return { status: r.status, creditSpent: opened || r.status === "done" || r.status === "partial", ...(r.reason ? { reason: r.reason } : {}), ...(stop ? { stop } : {}) };
    } finally {
      await c.tabs.update(tabId, { url: back }).catch(() => null);
    }
  }

  async function openOne(jobId: string, queued: UnlockItem): Promise<UnlockOutcome> {
    // The stored link may be from an earlier search and expired; prefer the one the candidate's card shows on the page right now.
    let item = queued;
    const fresh = freshLinkFor(queued.name, await currentCards(await ensureTab()).catch(() => []));
    if (fresh) item = { ...queued, profileUrl: fresh };
    const direct = await openDirect(jobId, item).catch((e) => ({ status: "failed", creditSpent: false, reason: (e as Error).message.slice(0, 200) }) as UnlockOutcome);
    if (direct) return direct;
    const viaPage = await openByPage(jobId, item);
    if (directNote && viaPage.status === "unavailable" && viaPage.reason) return { ...viaPage, reason: `${viaPage.reason} Resdex's own call was not used: ${directNote}.`.slice(0, 390) };
    return viaPage;
  }

  async function unlockLoop(jobId: string) {
    let handled = 0;
    while (handled < 5) {
      const cfg = await settingsNow();
      if (!cfg.autoOpen) break;
      const q = await api<{ items: UnlockItem[]; usage: { used: number; cap: number; remaining: number; minScore: number; resetsAt: string } }>("/agent/unlock-queue", { jobId, limit: 1 });
      await set(AGENT.unlock, { at: now(), usage: q.usage, note: q.items.length ? `Opening ${q.items[0]!.name ?? "a candidate"} (${q.items[0]!.score}%)` : q.usage.remaining === 0 ? `Daily limit reached (${q.usage.cap}); resets tomorrow.` : `No candidate above ${q.usage.minScore}% waiting.` });
      const item = q.items[0];
      if (!item) break;
      let out: UnlockOutcome;
      try {
        out = await openOne(jobId, item);
      } catch (e) {
        out = { status: "failed", creditSpent: false, reason: (e as Error).message.slice(0, 300) };
      }
      await api("/agent/unlock-result", { unlockId: item.unlockId, status: out.status, creditSpent: out.creditSpent, reason: out.reason ?? null }).catch(() => null);
      await patchStatus({ note: `Opened ${item.name ?? "a candidate"}: ${out.status}${out.reason ? ` (${out.reason.slice(0, 80)})` : ""}` });
      handled += 1;
      if (out.stop) {
        await set(AGENT.backoff, now() + backoffFor(out.stop));
        await set(AGENT.unlock, { at: now(), note: out.stop === "rate" ? "Naukri asked to slow down: paused for 6 hours." : "Naukri session problem: paused for 30 minutes. Sign in to Resdex." });
        break;
      }
      await sleep(humanDelay()); // a person opens one profile at a time, with pauses
    }
  }

  /** Starts the unlock worker in the background (never awaited by the heartbeat). One at a time; none during a back-off or without a signed-in Resdex session. */
  function maybeUnlock(session: string) {
    if (unlocking || session !== "signed_in") return;
    unlocking = true;
    void (async () => {
      try {
        if (!(await settingsNow()).autoOpen) return;
        const job = await get<ActiveJob>(K.activeJob);
        const until = (await get<number>(AGENT.backoff)) ?? 0;
        if (!job || now() < until) return;
        await unlockLoop(job.id);
      } catch (e) {
        if (!(e instanceof Unauthorized)) await set(AGENT.unlock, { at: now(), note: `Unlock paused: ${(e as Error).message.slice(0, 120)}` });
      } finally {
        unlocking = false;
      }
    })();
  }

  /** EXPERIMENTAL: profiles similar to the job's best candidates, asked from Naukri's own similar-CV call, added to the job. At most once per 30 minutes. */
  function maybeSimilar(session: string) {
    if (session !== "signed_in") return;
    void (async () => {
      try {
        if (!(await settingsNow()).similarExpand) return;
        const job = await get<ActiveJob>(K.activeJob);
        const last = (await get<number>(AGENT.similarAt)) ?? 0;
        const until = (await get<number>(AGENT.backoff)) ?? 0;
        if (!job || now() - last < 30 * 60_000 || now() < until) return;
        await set(AGENT.similarAt, now());
        const { items } = await api<{ items: Array<{ candidateId: string; name: string | null; profileUrl: string | null }> }>("/agent/seeds", { jobId: job.id, limit: 2 });
        const tabId = await ensureTab();
        const ids = await learnedIds(tabId);
        if (!ids) return;
        for (const seed of items) {
          const params = candidateParams(seed.profileUrl);
          if (!hasCandidateParams(params)) continue;
          const r = await gwTry(tabId, "simcv", attemptsFor("simcv", ids, params, now()), "text");
          if (r.problem) { await set(AGENT.backoff, now() + backoffFor(r.problem)); return; }
          if (r.reply?.text) {
            let cards: Array<{ rawText: string; profileUrl?: string }> = [];
            try { cards = listingToCards(JSON.parse(r.reply.text)); } catch { /* not JSON */ }
            if (cards.length) await autoCapture(job.id, cards);
          }
          await sleep(humanDelay());
        }
      } catch {
        /* experimental: never disturb the heartbeat */
      }
    })();
  }

  /** Scores the waiting candidates in the background, in its own loop, so a slow AI call can never hold up the heartbeat. */
  function drainAnalysis() {
    if (analyzing) return;
    analyzing = true;
    void (async () => {
      try {
        for (let i = 0; i < 8; i++) {
          const r = await api<{ remaining: number; processed: number }>("/agent/analyze", {}, undefined, 75_000);
          if (!r.remaining || r.processed === 0) break;
          await sleep(400);
        }
      } catch {
        /* the next heartbeat starts it again */
      } finally {
        analyzing = false;
      }
    })();
  }

  /* ───────────── reconciling the desired run state ───────────── */
  async function reconcile(tasks: Array<{ id: string; sourcingState: string }>) {
    const run = await get<AgentRun>(AGENT.run);
    if (!run) return;
    const desired = tasks.find((t) => t.id === run.taskId)?.sourcingState;
    if (!desired) {
      if (run.state === "running") await setRun({ taskId: run.taskId, state: "stopped" }); // the task is gone
      return;
    }
    if (desired === "stopped" && run.state !== "stopped") await setRun({ taskId: run.taskId, state: "stopped" });
    else if (desired === "paused" && run.state === "running") await setRun({ taskId: run.taskId, state: "paused" });
    else if (desired === "completed" && run.state === "running") await setRun({ taskId: run.taskId, state: "completed" });
  }

  async function keepRunnerAlive() {
    const run = await get<AgentRun>(AGENT.run);
    if (run?.state !== "running") return;
    const tabId = await findTab();
    if (tabId) await ask(tabId, { type: "AGENT_RUN" }).catch(() => null);
  }

  /* ───────────── the tick ───────────── */
  async function tick(force = false): Promise<void> {
    // A tick that has been running for over two minutes is stuck (a hung call): let a new one start.
    if (ticking && now() - tickStartedAt > 120_000) ticking = false;
    if (ticking || (!force && now() - lastTickAt < 8000)) return;
    ticking = true;
    lastTickAt = now();
    tickStartedAt = now();
    try {
      const cfg = await get<Config>(K.config);
      if (!cfg?.apiKey) return;
      const s = await sessionNow();
      await flushOutbox().catch(() => {});
      let hb: { commands: Command[]; tasks: Array<{ id: string; sourcingState: string }>; activeJob?: (Json & { at: string }) | null; ai?: { remaining: number; processed: number } | null };
      try {
        hb = await api("/agent/heartbeat", { deviceId: await deviceId(), version, activeJobAt: (await get<string>(AGENT.activeJobAt)) ?? undefined, naukri: { state: s.state === "unknown" ? "unknown" : s.state, tabOpen: s.tabId !== null } }, undefined, deps.heartbeatTimeoutMs ?? 20_000);
      } catch (e) {
        await patchStatus({ connected: false, error: (e as Error).message, naukri: s.state });
        return;
      }
      const run = (await get<AgentRun>(AGENT.run)) ?? null;
      await patchStatus({ connected: true, lastOkAt: now(), error: null, naukri: s.state, taskId: run?.taskId ?? null, run });

      // The job uploaded / opened in XS-Hunt becomes this extension's job by itself.
      if (hb.activeJob?.job) {
        await adoptJob(hb.activeJob);
        await set(AGENT.activeJobAt, hb.activeJob.at);
        await patchStatus({ note: `Job from XS-Hunt: ${(hb.activeJob.job as JobSummary).title}` });
      }

      const done = await processedMap();
      for (const cmd of hb.commands ?? []) {
        // A command we already finished (but whose result never reached the platform) is answered from memory, never executed twice.
        if (done[cmd.messageId]) {
          await api(`/agent/commands/${cmd.id}/result`, done[cmd.messageId]!.result).catch(() => {});
          continue;
        }
        await api(`/agent/commands/${cmd.id}/ack`, {}).catch(() => {});
        let result: Json;
        try {
          result = await execute(cmd);
        } catch (e) {
          result = { status: "failed", error: (e as Error).message.slice(0, 400) };
        }
        await remember(cmd.messageId, result);
        await api(`/agent/commands/${cmd.id}/result`, result).catch(() => {});
        await patchStatus({ note: `${cmd.type}: ${result.status}` });
      }
      await reconcile(hb.tasks ?? []);
      await keepRunnerAlive();
      // Background work, each on its own: none of it can delay the next heartbeat.
      if (hb.ai && hb.ai.remaining > 0) drainAnalysis();
      maybeUnlock(s.state);
      maybeSimilar(s.state);
      const after = (await get<AgentRun>(AGENT.run)) ?? null;
      await patchStatus({ run: after, taskId: after?.taskId ?? null });
    } finally {
      ticking = false;
    }
  }

  /* ───────────── page agent -> platform relays ───────────── */
  async function onRunState(taskId: string, state: AgentRunState, reason?: string) {
    await setRun({ taskId, state });
    await event(taskId, reason ? "session" : "info", reason ? `Sourcing ${state}: ${reason}` : `Sourcing ${state}`, {}, state);
  }

  /* ───────────── auto-capture: what the HR is looking at goes to the active job ───────────── */
  const sent = new Set<string>();
  const hashOf = (text: string) => {
    let h = 5381;
    for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
    return String(h);
  };
  /** Sends cards not sent before (this browser session) to the platform. Safe to call on every scan; the platform de-duplicates too. */
  async function autoCapture(jobId: string, cards: Array<{ rawText: string; profileUrl?: string }>): Promise<{ captured: number } | null> {
    const fresh = cards.map((c, position) => ({ c, position, id: `${jobId}:${hashOf(c.rawText + (c.profileUrl ?? ""))}` })).filter((x) => x.c.rawText.length >= 20 && !sent.has(x.id));
    if (!fresh.length) return null;
    let captured = 0;
    for (let i = 0; i < fresh.length; i += 50) {
      const chunk = fresh.slice(i, i + 50);
      const r = await api<{ captured: number }>("/agent/auto-capture", { jobId, cards: chunk.map((x) => ({ position: x.position, rawText: x.c.rawText.slice(0, 6000), profileUrl: x.c.profileUrl ?? null })) });
      for (const x of chunk) sent.add(x.id);
      captured += r.captured;
    }
    if (sent.size > 4000) sent.clear();
    if (captured) await patchStatus({ note: `Sent ${captured} new candidate${captured === 1 ? "" : "s"} to XS-Hunt` });
    return { captured };
  }

  return { tick, capture, autoCapture, event, onRunState, execute, sessionNow, deviceId, AGENT };
}

export type Agent = ReturnType<typeof createAgent>;
