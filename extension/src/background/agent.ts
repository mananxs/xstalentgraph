import { K, type ActiveJob, type AgentRun, type AgentRunState, type Config, type FieldVerdict, type JobSummary, type ProfileSnapshot, type SearchFill } from "../shared/types";
import { toActive } from "../sidepanel/searchParams";
import { compareCriteria, parseSearchCriteria } from "../shared/criteria";
import { placeNames } from "../shared/locations";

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

export const AGENT = { activeJobAt: "agent.activeJobAt", run: "agent.run", deviceId: "agent.deviceId", processed: "agent.processed", outbox: "agent.outbox", tab: "agent.tabId", status: "agent.status", retrieval: "agent.retrieval" } as const;
const RESDEX = "https://resdex.naukri.com/";
/** Resdex's own "Search candidates" form. */
const SEARCH_FORM = "https://resdex.naukri.com/v3?activeTab=advSrch";
export type Site = "naukri" | "shine";
/** The two sites the agent can drive. Each has its own tab, its own page script and its own fresh search form. */
const SITES: Record<Site, { name: string; home: string; pattern: string; form: string; onForm: RegExp; files: string[]; tabKey: string; signIn: string }> = {
  naukri: { name: "Naukri", home: RESDEX, pattern: `${RESDEX}*`, form: SEARCH_FORM, onForm: /activeTab=advSrch/, files: ["content.js", "agent.js"], tabKey: "agent.tabId", signIn: "Sign in to Resdex or solve the security check yourself" },
  shine: { name: "Shine", home: "https://recruiter.shine.com/", pattern: "https://recruiter.shine.com/*", form: "https://recruiter.shine.com/advancedsearch/", onForm: /\/advancedsearch\//, files: ["shine.js"], tabKey: "agent.shineTabId", signIn: "Sign in to Shine Recruiter" },
};
const siteOf = (p: Record<string, unknown>): Site => (p.source === "shine" ? "shine" : "naukri");
const MAX_PROCESSED = 200;

export interface AgentStatus {
  connected: boolean;
  lastOkAt: number | null;
  error: string | null;
  naukri: string;
  shine?: string;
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
  let lastTickAt = 0;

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
  async function api<T>(path: string, body?: unknown, formData?: FormData): Promise<T> {
    const cfg = await get<Config>(K.config);
    if (!cfg?.baseUrl || !cfg.apiKey) throw new Unauthorized("Not logged in to XS-Hunt.");
    let res: Response;
    try {
      res = await deps.fetch(`${cfg.baseUrl.replace(/\/+$/, "")}/api/extension${path}`, {
        method: body === undefined && !formData ? "GET" : "POST",
        headers: { Authorization: `Bearer ${cfg.apiKey}`, ...(formData ? {} : { "Content-Type": "application/json" }) },
        body: formData ?? (body === undefined ? undefined : JSON.stringify(body)),
      });
    } catch {
      throw new Error(`Cannot reach ${cfg.baseUrl}.`);
    }
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (res.status === 401) throw new Unauthorized(data.error ?? "Session expired.");
    if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
    return data as T;
  }

  /* ───────────── the controlled tab of each site ───────────── */
  async function siteTabs(site: Site): Promise<chrome.tabs.Tab[]> {
    return c.tabs.query({ url: SITES[site].pattern }).catch(() => []);
  }
  async function findTab(site: Site = "naukri"): Promise<number | null> {
    const saved = await get<number>(SITES[site].tabKey);
    const tabs = await siteTabs(site);
    if (saved && tabs.some((t) => t.id === saved)) return saved;
    const pick = tabs.find((t) => t.active) ?? tabs[0];
    if (pick?.id) {
      await set(SITES[site].tabKey, pick.id);
      return pick.id;
    }
    return null;
  }
  async function ensureTab(site: Site = "naukri"): Promise<number> {
    const existing = await findTab(site);
    if (existing) return existing;
    // Its own small window, NOT focused: a tab in a background tab strip is throttled by Chrome (timers once a minute after a few minutes), a
    // window of its own that is merely behind other windows keeps running at normal speed, so sourcing is not slowed down.
    let tab: chrome.tabs.Tab | undefined;
    try {
      const win = await c.windows?.create({ url: SITES[site].home, focused: false, state: "normal", width: 1100, height: 800 });
      tab = win?.tabs?.[0];
    } catch {
      tab = undefined;
    }
    tab ??= await c.tabs.create({ url: SITES[site].home, active: false });
    await waitComplete(tab.id!);
    await set(SITES[site].tabKey, tab.id);
    return tab.id!;
  }
  async function waitComplete(tabId: number, timeoutMs = 30_000): Promise<void> {
    const start = now();
    while (now() - start < timeoutMs) {
      const t = await c.tabs.get(tabId).catch(() => null);
      if (!t) throw new Error("The tab was closed.");
      if (t.status === "complete") return;
      await sleep(400);
    }
    throw new Error("The page did not finish loading.");
  }
  async function ask<T = Json>(tabId: number, msg: Json, retried = false): Promise<T> {
    try {
      return (await c.tabs.sendMessage(tabId, msg)) as T;
    } catch (e) {
      if (retried) throw e;
      const tab = await c.tabs.get(tabId).catch(() => null);
      const site: Site = /shine\.com/i.test(tab?.url ?? "") ? "shine" : "naukri";
      await c.scripting.executeScript({ target: { tabId }, files: SITES[site].files }).catch(() => {});
      await sleep(400);
      return ask<T>(tabId, msg, true);
    }
  }
  async function sessionNow(site: Site = "naukri"): Promise<{ state: string; tabId: number | null }> {
    const tabId = await findTab(site);
    if (!tabId) return { state: "no_tab", tabId: null };
    try {
      const r = await ask<{ ok?: boolean; session?: string }>(tabId, { type: "AGENT_SESSION" });
      return { state: r?.session && r.session !== "unknown" ? r.session : "unknown", tabId };
    } catch {
      return { state: "unknown", tabId };
    }
  }

  /* ───────────── outbox: never lose a captured page ───────────── */
  async function flushOutbox() {
    const box = (await get<Array<{ taskId: string; page: number; cards: unknown[]; totalPages?: number; totalProfiles?: number }>>(AGENT.outbox)) ?? [];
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

  async function capture(taskId: string, page: number, cards: unknown[], totals?: { pages?: number; profiles?: number }) {
    const body = { taskId, page, cards, ...(totals?.pages ? { totalPages: totals.pages } : {}), ...(totals?.profiles ? { totalProfiles: totals.profiles } : {}) };
    try {
      return await api<{ captured: number; duplicates: number; limitReached: boolean }>("/agent/capture", body);
    } catch (e) {
      if (e instanceof Unauthorized) throw e;
      const box = (await get<unknown[]>(AGENT.outbox)) ?? [];
      await set(AGENT.outbox, [...box, body].slice(-50));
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
        const s = await sessionNow(siteOf(p));
        return { status: "done", session: s.state };
      }
      case "apply_filters": {
        await adoptJob(p);
        const site = siteOf(p);
        const S = SITES[site];
        const tabId = await ensureTab(site);
        if (p.submit === true) {
          // Automatic sourcing never needs the recruiter to switch tabs or open the form: the controlled Resdex tab is taken to a FRESH search form
          // (so nothing left over from an earlier search can leak into this one) and we wait until Resdex shows it.
          const tab = await c.tabs.get(tabId).catch(() => null);
          if (!S.onForm.test(tab?.url ?? "") || (site === "shine" && /\/recruiter\/search\//.test(tab?.url ?? ""))) {
            await c.tabs.update(tabId, { url: S.form });
            await sleep(800);
            await waitComplete(tabId).catch(() => null);
          }
          const sess = await waitForSession(tabId, 25_000);
          if (sess !== "signed_in") return { status: "failed", error: `${S.name} is not ready (${sess.replace("_", " ")}). ${S.signIn}, then start again.` };
        }
        // One complete attempt: fill, read back, press Search, wait. Returns "empty" when the search found nobody (then a simpler version may be tried).
        const run = async (fill: SearchFill, cardsTimeoutMs: number): Promise<Json | "empty"> => {
        // A tab in the background is throttled and the page does not open its suggestion lists there: bring the controlled tab to the front of ITS window
        // (this does not take the keyboard focus from whatever the recruiter is doing in another window).
        await c.tabs.update(tabId, { active: true }).catch(() => null);
        const report = await ask<{ ok?: boolean; error?: string; fields?: Array<{ key: string; status: "filled" | "manual" | "missing"; detail?: string }>; notes?: string[] }>(tabId, { type: "FILL_RESDEX_SEARCH", fields: fill });
        const locField = report?.fields?.find((f) => f.key === "location");
        if (locField && locField.status !== "filled") await event(cmd.taskId, "warning", `Location was not fully chosen: ${locField.detail ?? locField.status}`.slice(0, 600));
        if (!report || report.ok === false) return { status: "failed", error: report?.error ?? `${S.name} did not accept the search fields (is the page a ${S.name} search page?).` };
        await sleep(600); // let the form settle before reading it back
        const filled = Object.fromEntries((report.fields ?? []).map((f) => [f.key, f.status]));
        const verify = await ask<{ ok?: boolean; fields?: Record<string, FieldVerdict> }>(tabId, { type: "AGENT_VERIFY_FILTERS", fill, filled });
        if (!verify?.fields) return { status: "failed", error: "The filters were typed but could not be read back, so they are not confirmed." };
        if (p.submit !== true) return { status: "done", fields: verify.fields };
        // Automatic sourcing: only a CONFIRMED form is submitted, and never into a login page or a security check.
        const before = await sessionNow(site);
        if (before.state !== "signed_in") return { status: "failed", error: `${S.name} is not ready (${before.state.replace("_", " ")}). ${S.signIn}, then start again.` };
        const click = await ask<{ ok?: boolean; error?: string }>(tabId, { type: "AGENT_SUBMIT_SEARCH" }).catch(() => null);
        if (!click?.ok) return { status: "done", fields: verify.fields, submitted: false };
        const cards = await waitForCards(tabId, cardsTimeoutMs);
        const after = await sessionNow(site);
        if (after.state === "captcha" || after.state === "expired" || after.state === "signed_out") return { status: "failed", error: `${S.name} stopped the search (${after.state.replace("_", " ")}). Sort it out yourself on the ${S.name} tab, then start again.` };
        if (cards === 0) return "empty";
        if (site === "naukri") {
          // Naukri prints the criteria it really ran above the results. A salary limit or a place that is not in that line was NOT applied, so nothing is sourced.
          const crit = await ask<{ text?: string }>(tabId, { type: "AGENT_READ_CRITERIA" }).catch(() => null);
          if (crit?.text) {
            const fold = (t: string) => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
            const verdict = compareCriteria(
              { locations: fill.locations, maxSalary: fill.maxSalary, minSalary: fill.minSalary, minExp: fill.minExp, maxExp: fill.maxExp },
              parseSearchCriteria(crit.text),
              (place, shown) => shown.some((s) => placeNames(place).includes(fold(s))) || shown.some((s) => fold(s) === fold(place)),
            );
            if (verdict.hard.length) return { status: "failed", error: `Naukri ran the search, but ${verdict.hard.join("; ")}. Naukri says it searched: ${crit.text.slice(-160)}. Nothing was sourced: fix it on the Resdex tab (or press Apply Search Filters again) and start again.` };
            if (verdict.soft.length) await event(cmd.taskId, "warning", `Naukri's search differs a little from the filters: ${verdict.soft.join("; ")}.`, { criteria: crit.text.slice(-200) });
          }
        }
        if (site === "shine") {
          // Shine reports what the results were searched with. If none of OUR keywords is in it, the keyword boxes did not take: sourcing would read an unrelated list.
          const wanted = [...(fill.anyKeywords ?? []), ...(fill.allKeywords ?? [])].filter(Boolean);
          const read = await ask<{ searchTerms?: string[] }>(tabId, { type: "AGENT_READ_CARDS" }).catch(() => null);
          const used = (read?.searchTerms ?? []).map((t) => t.toLowerCase().replace(/[^a-z0-9+#.]/g, ""));
          const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9+#.]/g, "");
          if (wanted.length && used.length && !wanted.some((k) => used.some((u) => u.includes(norm(k)) || norm(k).includes(u)))) {
            return { status: "failed", error: "Shine ran the search but without your keywords (its results were searched with different terms). Nothing was sourced. Check the keyword boxes on the Shine tab." };
          }
        }
        return { status: "done", fields: verify.fields, submitted: true, cards };
        };

        // Zero-result relaxation: ONLY when the search found nobody is a simpler version of it tried (generic words, soft filters, weakest keywords:
        // the platform worked the steps out). Location, experience and budget are never part of a step. A search that returned people is never touched.
        let out = await run(p.filters as SearchFill, 45_000);
        type Step = { level: number; label: string; dropped: string[]; filters: SearchFill };
        const ladder = (Array.isArray(p.relax) ? p.relax : []) as Step[];
        let relaxed: Step | null = null;
        if (out === "empty" && p.submit === true) {
          await event(cmd.taskId, "warning", ladder.length ? `The search returned no candidates. Trying ${ladder.length} simpler version${ladder.length === 1 ? "" : "s"} of it, one after the other (location, experience and budget stay as they are).` : "The search returned no candidates and there is nothing simpler to try.");
          for (const step of ladder) {
            await event(cmd.taskId, "info", `Retry ${step.level} of ${ladder.length}: ${step.label}${step.dropped.length ? ` (${step.dropped.slice(0, 6).join(", ")})` : ""}`, { relaxLevel: step.level, dropped: step.dropped });
            await c.tabs.update(tabId, { url: S.form }); // a FRESH form, so nothing of the earlier attempt stays in it
            await sleep(800);
            await waitComplete(tabId).catch(() => null);
            const again = await waitForSession(tabId, 25_000);
            if (again !== "signed_in") return { status: "failed", error: `${S.name} is not ready (${again.replace("_", " ")}). ${S.signIn}, then start again.` };
            out = await run(step.filters, 25_000);
            if (out !== "empty") { relaxed = step; break; }
          }
        }
        if (out === "empty") return { status: "failed", error: `The search ran but no candidate cards appeared${ladder.length ? `, even after ${ladder.length} simpler version${ladder.length === 1 ? "" : "s"} of it` : ""}. Check the filters on the ${S.name} tab.` };
        if (relaxed) {
          await event(cmd.taskId, "warning", `Found candidates after retry ${relaxed.level}: ${relaxed.label}. The search that ran is simpler than the JD's full query.`, { relaxLevel: relaxed.level, dropped: relaxed.dropped });
          return { ...out, relaxed: { level: relaxed.level, label: relaxed.label, dropped: relaxed.dropped } };
        }
        return out;
      }
      case "start_sourcing":
      case "resume_sourcing": {
        await adoptJob(p);
        const limits = (p.limits as AgentRun["limits"] | undefined) ?? undefined;
        const site = siteOf(p);
        // A NEW run starts from nothing (the pages, candidates and last-page marker of an earlier run on this task are not its own); a resume keeps going.
        const fresh = cmd.type === "start_sourcing" ? { pagesDone: 0, captured: 0, page: 1, lastSig: undefined, nextUrl: undefined, retries: 0, cooldownMs: 0 } : {};
        const run = await setRun({ taskId: cmd.taskId, jobId: (p.job as JobSummary | undefined)?.id, state: "running", site, ...fresh, ...(limits ? { limits } : {}) });
        const tabId = await ensureTab(site);
        const s = await sessionNow(site);
        if (s.state !== "signed_in") {
          await setRun({ taskId: cmd.taskId, state: "paused" });
          return { status: "failed", error: `${SITES[site].name} is not ready (${s.state.replace("_", " ")}). ${SITES[site].signIn} and start again.` };
        }
        // Shine after signing in again: the tab shows the dashboard, not the results, so go back to the page that was about to be read.
        if (cmd.type === "resume_sourcing" && site === "shine" && run.nextUrl) {
          const tab = await c.tabs.get(tabId).catch(() => null);
          if (!/\/recruiter\/search\//.test(tab?.url ?? "")) {
            await c.tabs.update(tabId, { url: run.nextUrl });
            await sleep(800);
            await waitComplete(tabId).catch(() => null);
          }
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
      case "resolve_profile":
        return resolveProfile(cmd);
      default:
        return { status: "failed", error: `Unknown command ${cmd.type}` };
    }
  }

  /** Waits until the Resdex tab shows a definite state (the form, a login page, a security check); "unknown" while the page is still loading. */
  async function waitForSession(tabId: number, timeoutMs: number): Promise<string> {
    const start = now();
    let state = "unknown";
    while (now() - start < timeoutMs) {
      const r = await ask<{ session?: string }>(tabId, { type: "AGENT_SESSION" }).catch(() => null);
      state = r?.session ?? "unknown";
      if (state !== "unknown") return state;
      await sleep(1000);
    }
    return state;
  }

  /** Waits (up to timeoutMs) for result cards to show up on the Resdex page; 0 when none did. Tolerates the page navigating meanwhile. */
  async function waitForCards(tabId: number, timeoutMs: number): Promise<number> {
    const start = now();
    let emptySeen = 0;
    while (now() - start < timeoutMs) {
      await sleep(1500);
      const r = await ask<{ cards?: unknown[]; empty?: boolean }>(tabId, { type: "AGENT_READ_CARDS" }).catch(() => null);
      if (r?.cards && r.cards.length > 0) return r.cards.length;
      // The page itself says nobody was found: two polls in a row, so a page that is still rendering is not mistaken for an empty result.
      emptySeen = r?.empty ? emptySeen + 1 : 0;
      if (emptySeen >= 2) return 0;
    }
    return 0;
  }

  /* ───────────── recovering an expired profile link ───────────── */
  interface RecoverPayload { name?: string | null; headline?: string | null; expYears?: number | null; refs?: Record<string, string> }
  const normName = (s: string) => s.toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
  /** The experience a card shows ("7y 3m", "7 Yrs"), in years; null when it shows none. */
  const cardYears = (text: string): number | null => {
    const m = /(\d{1,2})\s*(?:y|yrs?|years?)\b(?:\s*(\d{1,2})\s*(?:m|mos?|months?)\b)?/i.exec(text);
    return m ? Number(m[1]) + (m[2] ? Number(m[2]) / 12 : 0) : null;
  };
  /** Is this card the SAME person as the saved candidate? Name, company (when known) and experience (within a year) must agree; a differing Naukri id vetoes it. */
  function cardIsCandidate(card: { rawText: string; profileUrl: string | null }, who: RecoverPayload): boolean {
    const text = ` ${normName(card.rawText)} `;
    const parts = normName(who.name ?? "").split(" ").filter((w) => w.length >= 2);
    if (!parts.length || parts.some((w) => !text.includes(` ${w} `) && !text.includes(` ${w}`))) return false;
    const company = normName(/ at (.+)$/i.exec(who.headline ?? "")?.[1] ?? "");
    if (company.length >= 4) {
      const words = company.split(" ").filter((w) => w.length >= 3);
      if (words.length && !words.some((w) => text.includes(w))) return false;
    }
    const years = cardYears(card.rawText);
    if (typeof who.expYears === "number" && who.expYears >= 0 && years !== null && Math.abs(years - who.expYears) > 1) return false;
    if (who.refs?.resId && card.profileUrl) {
      try {
        const id = new URL(card.profileUrl).searchParams.get("resId") ?? new URL(card.profileUrl).searchParams.get("resid");
        if (id && id !== who.refs.resId) return false;
      } catch { /* not a URL */ }
    }
    return true;
  }

  async function resolveProfile(cmd: Command): Promise<Json> {
    const who = cmd.payload as RecoverPayload;
    if (!who.name || normName(who.name).length < 4) return { status: "failed", error: "The candidate's name is not known well enough to search for." };
    const s = await sessionNow();
    if (s.state !== "signed_in") return { status: "failed", error: `Naukri is not ready (${s.state.replace("_", " ")}). Sign in to Resdex or solve the security check yourself.` };
    const tabId = await ensureTab();
    // A search by name does not open any profile, so it should use no view credit. The page is left on the results.
    const fill: SearchFill = { booleanQuery: `"${who.name.replace(/"/g, "")}"`, minExp: null, maxExp: null, locations: [], useBoolean: true };
    const report = await ask<{ ok?: boolean; error?: string }>(tabId, { type: "FILL_RESDEX_SEARCH", fields: fill });
    if (!report || report.ok === false) return { status: "failed", error: report?.error ?? "Resdex did not accept the search." };
    await sleep(600);
    const click = await ask<{ ok?: boolean }>(tabId, { type: "AGENT_SUBMIT_SEARCH" }).catch(() => null);
    if (!click?.ok) return { status: "failed", error: "The Search button was not found. Search for the candidate on Resdex yourself and paste the link in XS-Hunt." };
    const n = await waitForCards(tabId, 40_000);
    if (n === 0) return { status: "done", found: false };
    const read = await ask<{ cards?: Array<{ rawText: string; profileUrl: string | null }> }>(tabId, { type: "AGENT_READ_CARDS" }).catch(() => null);
    const matches = (read?.cards ?? []).filter((card) => card.profileUrl && cardIsCandidate(card, who));
    // Exactly one verified card, or nothing: with two equally good cards the link could point at the wrong person.
    if (matches.length !== 1) return { status: "done", found: false, ...(matches.length > 1 ? { error: "More than one candidate matched, so none was chosen." } : {}) };
    return { status: "done", found: true, url: matches[0]!.profileUrl };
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
      st = { commandId: cmd.id, jobId, items: (p.requests as RetrievalItem[]) ?? [], index: 0, results: [], returnUrl: tab?.url ?? null };
      await set(AGENT.retrieval, st);
    }
    await adoptJob(p);
    const tabId = await ensureTab();
    for (; st.index < st.items.length; st.index++) {
      const item = st.items[st.index]!;
      let outcome: RetrievalState["results"][number];
      try {
        outcome = await retrieveOne(tabId, jobId, item);
      } catch (e) {
        outcome = { requestId: item.id, status: "failed", reason: (e as Error).message };
      }
      st.results.push(outcome);
      await set(AGENT.retrieval, st); // progress survives a worker restart; a finished candidate is never opened again
      if (outcome.reason && /session|captcha|signed/i.test(outcome.reason) && outcome.status === "failed") {
        for (st.index++; st.index < st.items.length; st.index++) st.results.push({ requestId: st.items[st.index]!.id, status: "failed", reason: "Stopped: the Naukri session was lost." });
        break;
      }
      if (st.index < st.items.length - 1) await sleep(4000 + Math.random() * 4000); // behave like a person, one profile at a time
    }
    if (st.returnUrl) await c.tabs.update(tabId, { url: st.returnUrl }).catch(() => null);
    await c.storage.local.remove(AGENT.retrieval);
    return { status: "done", items: st.results };
  }

  async function retrieveOne(tabId: number, jobId: string, item: RetrievalItem): Promise<RetrievalState["results"][number]> {
    if (!item.profileUrl || !/^https:\/\/([\w-]+\.)*naukri\.com\//i.test(item.profileUrl)) return { requestId: item.id, status: "unavailable", reason: "No usable Naukri profile link for this candidate." };
    await c.tabs.update(tabId, { url: item.profileUrl });
    await sleep(800);
    await waitComplete(tabId);
    await sleep(2500);
    const s = await ask<{ session?: string }>(tabId, { type: "AGENT_SESSION" }).catch(() => ({ session: "unknown" }));
    if (s.session && s.session !== "signed_in" && s.session !== "unknown") return { requestId: item.id, status: "failed", reason: `Naukri session problem (${s.session.replace("_", " ")}); stopped.` };
    const prof = await ask<ProfileSnapshot>(tabId, { type: "READ_PROFILE" }).catch(() => null);
    if (!prof?.open) return { requestId: item.id, status: "unavailable", reason: "Naukri did not show the full profile. It may need a view credit, or the link has expired. Nothing was spent by XS-Hunt." };

    const { audit } = await api<{ audit: Json }>("/score-profile", { jobId, rawText: prof.rawText, profileUrl: prof.url });
    const saved = await api<{ candidate: { id: string } }>("/import-candidate", { jobId, profileUrl: prof.url, rawText: prof.rawText, audit });
    const link = prof.cvLinks[0];
    if (!link) return { requestId: item.id, status: "partial", reason: "Profile saved. No CV download link is visible on this profile." };
    const got = await ask<{ ok: boolean; error?: string; name?: string; mime?: string; base64?: string }>(tabId, { type: "FETCH_CV", href: link.href }).catch(() => null);
    if (!got?.ok || !got.base64) return { requestId: item.id, status: "partial", reason: `Profile saved. CV not retrieved: ${got?.error ?? "download failed"}.` };
    const bytes = Uint8Array.from(atob(got.base64), (ch) => ch.charCodeAt(0));
    const fd = new FormData();
    fd.append("file", new File([bytes], got.name ?? "cv.pdf", { type: got.mime }));
    await api(`/candidates/${saved.candidate.id}/resume`, undefined, fd);
    return { requestId: item.id, status: "done" };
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
    const tabId = await findTab(run.site ?? "naukri");
    if (tabId) await ask(tabId, { type: "AGENT_RUN" }).catch(() => null);
  }

  /* ───────────── the tick ───────────── */
  async function tick(force = false): Promise<void> {
    if (ticking || (!force && now() - lastTickAt < 8000)) return;
    ticking = true;
    lastTickAt = now();
    try {
      const cfg = await get<Config>(K.config);
      if (!cfg?.apiKey) return;
      const s = await sessionNow("naukri");
      const sh = await sessionNow("shine");
      await flushOutbox().catch(() => {});
      let hb: { commands: Command[]; tasks: Array<{ id: string; sourcingState: string }>; activeJob?: (Json & { at: string }) | null};
      try {
        hb = await api("/agent/heartbeat", { deviceId: await deviceId(), version, activeJobAt: (await get<string>(AGENT.activeJobAt)) ?? undefined, naukri: { state: s.state === "unknown" ? "unknown" : s.state, tabOpen: s.tabId !== null }, shine: { state: sh.state === "unknown" ? "unknown" : sh.state, tabOpen: sh.tabId !== null } });
      } catch (e) {
        await patchStatus({ connected: false, error: (e as Error).message, naukri: s.state });
        return;
      }
      const run = (await get<AgentRun>(AGENT.run)) ?? null;
      await patchStatus({ connected: true, lastOkAt: now(), error: null, naukri: s.state, shine: sh.state, taskId: run?.taskId ?? null, run });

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
