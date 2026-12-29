/**
 * Shine Recruiter sourcing agent, page side. Runs inside the Shine tab the recruiter is already signed in to and works only through what the
 * page shows: it fills the Find Candidates form like a person would, reads it back, presses "Search Candidates", reads the result cards from the
 * page's own data and moves through the pages with the same address Shine's pager uses.
 *
 * It does NOT open profiles, view or copy phone numbers, download resumes, read cookies or tokens, or call Shine's API. Searching and reading
 * results costs "searches" on the recruiter's plan, never profile views. Same protocol as the Resdex agent (agent-content.ts), so the
 * service worker drives both the same way. Run state lives in chrome.storage.local under "agent.run" and survives Shine's full page loads.
 */
import { looksEmpty } from "./emptyResults";
import { placeNames } from "../shared/locations";
import { readBox, setBox } from "./checkboxes";
import { decideShineSession, readShineContext, shineNextPageUrl, type ShineCard, type ShineSession } from "../shared/shine";
import type { AgentRun as Run, FieldStatus, FieldVerdict, FillField, FillKey, SearchFill } from "../shared/types";

declare global {
  interface Window {
    __xsHuntShine?: boolean;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const txt = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const norm = (s: string) => s.toLowerCase().replace(/["'()\s]+/g, "");
const shown = (el: Element | null | undefined): el is HTMLElement => !!el && (el as HTMLElement).getBoundingClientRect().width > 0;

/* ───────────────────────────── session ───────────────────────────── */

export function detectShineSession(): ShineSession {
  const hasRecruiterUi = !!(document.getElementById("id_advanced_search") || document.getElementById("srp-context") || document.querySelector(".cls_loop_chng, .candidate_paginator_count, .cls_loadProfile"));
  return decideShineSession({
    url: location.href,
    text: document.body?.innerText?.slice(0, 3000) ?? "",
    hasPassword: !!document.querySelector('input[type="password"]'),
    hasRecruiterUi,
    cardCount: document.querySelectorAll(".cls_loop_chng").length,
  });
}

/* ───────────────────────────── cards + paging ───────────────────────────── */

interface Page {
  searchTerms: string[];
  cards: ShineCard[];
  page: number;
  totalPages: number;
  /** All the candidates Shine found for this search (not just this page). */
  candidateCount: number;
}

/** The result cards of this page, from the page's own data. Only whitelisted career facts are used (never the phone numbers the page data also holds). */
export function readPage(): Page {
  const links: Record<string, string> = {};
  document.querySelectorAll<HTMLAnchorElement>("a.cls_loadProfile[data-cid]").forEach((a) => {
    const id = a.getAttribute("data-cid") ?? "";
    if (id && /^https?:/i.test(a.href) && !links[id]) links[id] = a.href;
  });
  const ctx = readShineContext(document.getElementById("srp-context")?.textContent ?? "", links);
  if (!ctx) return { searchTerms: [], cards: [], page: 1, totalPages: 1, candidateCount: 0 };
  return { searchTerms: ctx.searchTerms, cards: ctx.cards, page: ctx.currentPage, totalPages: ctx.totalPages, candidateCount: ctx.candidateCount };
}

/** The same search, next page. */
export function nextPageUrl(): string | null {
  const p = readPage();
  return shineNextPageUrl(location.href, p.page, p.totalPages);
}

/* ───────────────────────────── filling the Find Candidates form ───────────────────────────── */

const setNative = (el: HTMLInputElement, value: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  set ? set.call(el, value) : (el.value = value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
};
const key = (el: HTMLElement, type: "keydown" | "keypress" | "keyup", k: string, code: number) =>
  el.dispatchEvent(new KeyboardEvent(type, { key: k, code: k === "Enter" ? "Enter" : k, keyCode: code, which: code, bubbles: true, cancelable: true }));

/** Shine's keyword boxes turn what is typed into chips (tags). `chips` are what the person sees; `hidden` is the form's own field that is submitted. */
function tagsOf(inputId: string): { chips: string[]; hidden: string[] } {
  const wrap = document.getElementById(inputId)?.closest(".cls_tagger_parent");
  if (!wrap) return { chips: [], hidden: [] };
  const chips = [...wrap.querySelectorAll<HTMLElement>(".cls_tag[data-tag-value]")].map((t) => txt(t.getAttribute("data-tag-value"))).filter(Boolean);
  const hidden = (wrap.querySelector<HTMLInputElement>('input[type="hidden"]')?.value ?? "").split(",").map(txt).filter(Boolean);
  return { chips: [...new Set(chips)], hidden: [...new Set(hidden)] };
}
const allTags = (inputId: string) => {
  const t = tagsOf(inputId);
  return [...new Set([...t.chips, ...t.hidden])];
};

const typeInto = async (input: HTMLInputElement, value: string) => {
  input.focus();
  setNative(input, value);
  await sleep(450); // Shine's suggestion list opens as you type
};
const pressEnter = (input: HTMLInputElement) => {
  for (const t of ["keydown", "keypress", "keyup"] as const) key(input, t, "Enter", 13);
};

/**
 * Adds one keyword the way a person does, trying in order: Enter (turns the typed text into a chip), clicking the SAME word in Shine's suggestion
 * list, a comma. Returns how it ended up: "chip" (shown as a chip), "field" (only the form's own submitted field holds it), or false.
 */
async function addTag(inputId: string, value: string): Promise<"chip" | "field" | false> {
  const input = document.getElementById(inputId) as HTMLInputElement | null;
  if (!input) return false;
  const isChip = () => tagsOf(inputId).chips.some((t) => norm(t) === norm(value));
  if (isChip()) return "chip";
  await typeInto(input, value);
  pressEnter(input);
  await sleep(350);
  if (isChip()) return "chip";
  // The suggestion list: pick the entry that is exactly this word (never a different one).
  const items = [...document.querySelectorAll<HTMLElement>("ul.ui-autocomplete li, .suggestion_div li")].filter((li) => shown(li));
  const exact = items.find((li) => norm(txt(li.textContent)) === norm(value));
  if (exact) {
    const target = exact.querySelector<HTMLElement>("a") ?? exact;
    for (const t of ["mouseover", "mousedown", "mouseup", "click"]) target.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true }));
    await sleep(350);
    if (isChip()) return "chip";
  }
  // A comma also ends a keyword on some builds.
  await typeInto(input, `${value},`);
  for (const t of ["keydown", "keypress", "keyup"] as const) key(input, t, ",", 188);
  await sleep(350);
  if (isChip()) return "chip";
  setNative(input, "");
  // Last resort: the form's own (hidden) field that is submitted. It is confirmed only by what Shine's results say they were searched with.
  const hidden = input.closest(".cls_tagger_parent")?.querySelector<HTMLInputElement>('input[type="hidden"]');
  if (hidden) {
    const cur = hidden.value.split(",").map(txt).filter(Boolean);
    if (!cur.some((t) => norm(t) === norm(value))) hidden.value = [...cur, value].join(",");
    hidden.dispatchEvent(new Event("change", { bubbles: true }));
    return "field";
  }
  return false;
}

function bootstrapTerms(q: string): string[] {
  return [...new Set((q.match(/"[^"]+"|[A-Za-z0-9+#.\-/]+/g) ?? []).map((t) => t.replace(/"/g, "").trim()).filter((t) => t && !/^(and|or|not)$/i.test(t) && t.length > 1))].slice(0, 10);
}

function selectOption(sel: HTMLSelectElement, pick: (o: HTMLOptionElement) => boolean): string | null {
  const o = [...sel.options].find(pick);
  if (!o) return null;
  sel.value = o.value;
  sel.dispatchEvent(new Event("input", { bubbles: true }));
  sel.dispatchEvent(new Event("change", { bubbles: true }));
  return txt(o.textContent);
}
const years = (o: HTMLOptionElement) => (/^\s*(?:&gt;|>)?\s*(\d{1,2})\s*Yrs?\b/i.exec(txt(o.textContent)) ? Number(/(\d{1,2})/.exec(txt(o.textContent))![1]) : null);
const lakhs = (o: HTMLOptionElement) => {
  const t = txt(o.textContent);
  const l = /(\d+(?:\.\d+)?)\s*Lakh/i.exec(t);
  return l ? Number(l[1]) : /crore/i.test(t) ? (/(\d+(?:\.\d+)?)/.exec(t) ? Number(/(\d+(?:\.\d+)?)/.exec(t)![1]) * 100 : null) : null;
};

/** Current Location: Shine's own multi-select. Open it, search the city, tick the matching entry (never "Bangalore Rural" for "Bangalore"). */
async function pickLocations(places: string[]): Promise<string[]> {
  const select = document.getElementById("id_Loc_DropDownList") as HTMLSelectElement | null;
  const box = select?.closest(".selectTagWrapper");
  const toggle = box?.querySelector<HTMLElement>(".ms-choice");
  const search = box?.querySelector<HTMLInputElement>(".ms-search input");
  if (!select || !box || !toggle || !search) return [];
  const chosen: string[] = [];
  toggle.click();
  await sleep(250);
  for (const place of places.slice(0, 12)) {
    const names = placeNames(place);
    const fold = (t: string) => t.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
    // Shine's list uses its own spelling ("Bangalore", not "Bengaluru"): search each known spelling until the list shows the exact place.
    let found = false;
    for (const q of [place, ...names].filter((v, i, a) => a.indexOf(v) === i).slice(0, 6)) {
      setNative(search, q);
      await sleep(350);
      const labels = [...box.querySelectorAll<HTMLLabelElement>(".ms-drop li:not(.group) label")].filter((l) => !l.closest(".ms-filter-hidden") && !l.classList.contains("optgroup"));
      const hit = labels.find((l) => names.includes(fold(txt(l.textContent))) && !/^all\b/i.test(txt(l.textContent)));
      const cb = hit?.querySelector<HTMLInputElement>('input[type="checkbox"]');
      if (hit && cb) {
        if (!cb.checked) hit.click();
        await sleep(150);
        chosen.push(txt(hit.textContent));
        found = true;
        break;
      }
    }
    void found;
    setNative(search, "");
  }
  toggle.click(); // close the list
  await sleep(150);
  return chosen;
}

const selectedLocations = (): string[] => {
  const select = document.getElementById("id_Loc_DropDownList") as HTMLSelectElement | null;
  return select ? [...select.selectedOptions].map((o) => txt(o.textContent)) : [];
};

export async function fillShine(f: SearchFill): Promise<{ ok: boolean; error?: string; filled: Record<string, string>; fields: FillField[]; notes: string[] }> {
  const fields: FillField[] = [];
  const filled: Record<string, string> = {};
  const done = (k: FillKey, label: string, status: FillField["status"], detail?: string) => {
    fields.push({ key: k, label, status, ...(detail ? { detail } : {}) } as FillField);
    filled[k] = status;
  };
  if (!document.getElementById("id_advanced_search")) return { ok: false, error: "This is not Shine's Find Candidates form (no Search Candidates button on the page).", filled, fields, notes: [] };

  // Keywords. Shine's own "any / all / exclude" boxes are used (its Boolean switch stays off): they are the search's real, verifiable inputs.
  const boolSwitch = document.getElementById("toggleSearchType") as HTMLInputElement | null;
  if (boolSwitch?.checked) boolSwitch.click();
  let any = (f.anyKeywords ?? []).filter(Boolean);
  const all = (f.allKeywords ?? []).filter(Boolean);
  if (!any.length && !all.length && f.booleanQuery.trim()) any = bootstrapTerms(f.booleanQuery);
  const put = async (k: FillKey, label: string, id: string, list: string[]) => {
    if (!list.length) return;
    if (!document.getElementById(id)) return done(k, label, "missing", "no such box on this page");
    const how: Array<"chip" | "field"> = [];
    for (const v of list.slice(0, 15)) {
      const r = await addTag(id, v);
      if (r) how.push(r);
    }
    const n = Math.min(list.length, 15);
    const viaField = how.filter((h) => h === "field").length;
    done(k, label, how.length === n ? "filled" : "manual", `${how.length}/${n} added${viaField ? ` (${viaField} only in the form's own field)` : ""}`);
  };
  if (f.booleanQuery.trim()) done("boolean", "Boolean query", "filled", "keywords from the Boolean query went into Shine's any / all boxes");
  await put("anyKeywords", "Any of these keywords", "id_any_keyword", any);
  await put("keywords", "All of these keywords", "id_all_keyword", all);
  if ((f.excludeKeywords ?? []).length) {
    document.getElementById("id_exclude_keywords")?.click(); // reveals the exclude box
    await sleep(250);
    await put("excludeKeywords", "Exclude keywords", "id_exclude_keyword", (f.excludeKeywords ?? []).filter(Boolean));
  }
  if ((f.designations ?? []).length) await put("designation", "Designation", "id_designation", (f.designations ?? []).slice(0, 3));

  if (f.locations.length) {
    const chosen = await pickLocations(f.locations);
    done("location", "Current location", chosen.length === Math.min(f.locations.length, 12) ? "filled" : chosen.length ? "manual" : "manual", chosen.length ? chosen.join(", ") : "no exact match in Shine's location list: pick it manually");
  }
  const minSel = document.getElementById("id_min_experience") as HTMLSelectElement | null;
  const maxSel = document.getElementById("id_max_experience") as HTMLSelectElement | null;
  if (f.minExp !== null && f.minExp !== undefined) {
    const v = minSel ? selectOption(minSel, (o) => years(o) === Math.floor(f.minExp!)) : null;
    done("minExp", "Min experience", v ? "filled" : "missing", v ?? "no such option");
  }
  if (f.maxExp !== null && f.maxExp !== undefined) {
    const v = maxSel ? selectOption(maxSel, (o) => years(o) === Math.ceil(f.maxExp!)) : null;
    done("maxExp", "Max experience", v ? "filled" : "missing", v ?? "no such option");
  }
  if (f.maxSalary !== null && f.maxSalary !== undefined) {
    const sel = document.getElementById("id_max_salary") as HTMLSelectElement | null;
    const opts = sel ? [...sel.options].map((o) => ({ o, l: lakhs(o) })).filter((x): x is { o: HTMLOptionElement; l: number } => x.l !== null && x.l >= f.maxSalary!).sort((a, b) => a.l - b.l) : [];
    const v = sel && opts[0] ? selectOption(sel, (o) => o === opts[0]!.o) : null;
    done("maxSalary", "Max salary", v ? "filled" : "missing", v ?? "no such option");
  }
  if (f.maxNoticeDays !== null && f.maxNoticeDays !== undefined) {
    const sel = document.getElementById("id_notice_period") as HTMLSelectElement | null;
    const label = f.maxNoticeDays <= 15 ? /immediate/i : f.maxNoticeDays <= 30 ? /1 month/i : f.maxNoticeDays <= 60 ? /2 months/i : /3 months/i;
    const v = sel ? selectOption(sel, (o) => label.test(txt(o.textContent))) : null;
    done("notice", "Notice period", v ? "filled" : "missing", v ?? "no such option");
  }
  if (f.locations.length) {
    const r = await setBox("relocate", f.includeRelocating === true);
    done("relocate", "Include people who prefer to relocate", r.found ? (r.ok ? "filled" : "manual") : "missing", r.found ? (f.includeRelocating ? "included" : "only people currently there") : "checkbox not found");
  }
  if (f.maxSalary !== null && f.maxSalary !== undefined) {
    const r = await setBox("noSalary", f.includeNoSalary === true);
    done("noSalary", "Include people with zero salary", r.found ? (r.ok ? "filled" : "manual") : "missing", r.found ? (f.includeNoSalary ? "included" : "only people who state a salary") : "checkbox not found");
  }
  if (f.education) done("education", "Education", "missing", "not mapped to Shine's degree picker in this version");
  if (f.minSalary !== null && f.minSalary !== undefined && f.minSalary > 0) done("minSalary", "Min salary", "missing", "not mapped in this version");
  return { ok: true, filled, fields, notes: [] };
}

/** Reads the form back. A field is "applied" ONLY when Shine's own form shows the value (chips, the selected options). */
export function verifyShine(fill: SearchFill, claimed: Record<string, string> = {}): Record<string, FieldVerdict> {
  const out: Record<string, FieldVerdict> = {};
  const set = (k: string, status: FieldStatus, detail?: string) => (out[k] = { status, ...(detail ? { detail } : {}) });
  const verdict = (k: string, ok: boolean, shownText: string, expected: string) => {
    if (claimed[k] === "missing") return set(k, "unsupported", "This Shine form has no matching field");
    ok ? set(k, "applied", `Shine shows: ${shownText || expected}`) : set(k, "failed", `Expected "${expected}", Shine shows "${shownText || "nothing"}"`);
  };
  const anyT = tagsOf("id_any_keyword");
  const allT = tagsOf("id_all_keyword");
  const excT = tagsOf("id_exclude_keyword");
  const fromBool = !(fill.anyKeywords ?? []).length && !(fill.allKeywords ?? []).length ? bootstrapTerms(fill.booleanQuery) : [];
  const has = (tags: string[], k: string) => tags.some((t) => norm(t) === norm(k));
  /** applied = shown as chips; attention = only in the form's own submitted field (confirmed after the search); failed = not there at all. */
  const listVerdict = (k: string, list: string[], t: { chips: string[]; hidden: string[] }) => {
    if (!list.length) return;
    if (claimed[k] === "missing") return set(k, "unsupported", "This Shine form has no matching field");
    const asChips = list.filter((x) => has(t.chips, x));
    const inForm = list.filter((x) => has(t.chips, x) || has(t.hidden, x));
    if (asChips.length === list.length) return set(k, "applied", `Shine shows: ${asChips.join(", ")}`);
    if (inForm.length === list.length) return set(k, "attention", `Set in Shine's form field but not shown as chips. Checked again after the search from what Shine says it searched with.`);
    set(k, "failed", `Expected "${list.join(", ")}", Shine shows "${[...t.chips, ...t.hidden].join(", ") || "nothing"}"`);
  };
  if (fill.booleanQuery.trim()) {
    const want = [...(fill.anyKeywords ?? []), ...(fill.allKeywords ?? []), ...fromBool];
    const got = want.filter((k) => has(anyT.chips, k) || has(allT.chips, k) || has(anyT.hidden, k) || has(allT.hidden, k));
    verdict("boolean", got.length > 0, got.join(", "), want.slice(0, 3).join(", "));
  }
  listVerdict("anyKeywords", [...(fill.anyKeywords ?? []), ...fromBool].slice(0, 15), anyT);
  listVerdict("keywords", (fill.allKeywords ?? []).slice(0, 15), allT);
  listVerdict("excludeKeywords", (fill.excludeKeywords ?? []).slice(0, 15), excT);
  if ((fill.designations ?? []).length) listVerdict("designation", (fill.designations ?? []).slice(0, 3), tagsOf("id_designation"));
  if (fill.locations.length) {
    const got = selectedLocations();
    const first = fill.locations[0] ?? "";
    verdict("location", got.some((g) => placeNames(first).includes(g.toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim())) || got.some((g) => norm(g).includes(norm(first))), got.join(", "), first);
  }
  const selText = (id: string) => txt((document.getElementById(id) as HTMLSelectElement | null)?.selectedOptions[0]?.textContent);
  if (fill.minExp !== null && fill.minExp !== undefined) verdict("minExp", new RegExp(`^${Math.floor(fill.minExp)}\\s*Yrs?`, "i").test(selText("id_min_experience")), selText("id_min_experience"), String(fill.minExp));
  if (fill.maxExp !== null && fill.maxExp !== undefined) verdict("maxExp", new RegExp(`^${Math.ceil(fill.maxExp)}\\s*Yrs?`, "i").test(selText("id_max_experience")), selText("id_max_experience"), String(fill.maxExp));
  if (fill.maxSalary !== null && fill.maxSalary !== undefined) verdict("maxSalary", /Lakh|Crore/i.test(selText("id_max_salary")), selText("id_max_salary"), `${fill.maxSalary} LPA`);
  if (fill.maxNoticeDays !== null && fill.maxNoticeDays !== undefined) verdict("notice", !!selText("id_notice_period") && !/^any$/i.test(selText("id_notice_period")), selText("id_notice_period"), `<= ${fill.maxNoticeDays} days`);
  const box = (key: "relocate" | "noSalary", want: boolean, label: string) => {
    if (claimed[key] === "missing") return set(key, "unsupported", "This Shine form has no such checkbox");
    const now = readBox(key);
    if (now === null) return set(key, "unsupported", "This Shine form has no such checkbox");
    now === want ? set(key, "applied", `${label}: ${now ? "included" : "not included"}`) : set(key, "failed", `${label} should be ${want ? "on" : "off"} but Shine shows ${now ? "on" : "off"}`);
  };
  if (fill.locations.length) box("relocate", fill.includeRelocating === true, "People who prefer to relocate");
  if (fill.maxSalary !== null && fill.maxSalary !== undefined) box("noSalary", fill.includeNoSalary === true, "People with zero salary");
  if (fill.education) set("education", "unsupported", "Education: not mapped to Shine's degree picker in this version. Set it on Shine manually.");
  return out;
}

function findSearchButton(): HTMLElement | null {
  const b = document.getElementById("id_advanced_search");
  return shown(b) && !(b as HTMLButtonElement).disabled ? b : null;
}

/* ───────────────────────────── the sourcing run ───────────────────────────── */

const RUN_KEY = "agent.run";
const getRun = async () => ((await chrome.storage.local.get(RUN_KEY))[RUN_KEY] as Run | undefined) ?? null;
const putRun = (run: Run) => chrome.storage.local.set({ [RUN_KEY]: run });

function send<T = unknown>(msg: Record<string, unknown>): Promise<{ ok: boolean; data?: T; error?: string }> {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (r) => resolve(chrome.runtime.lastError || !r ? { ok: false, error: chrome.runtime.lastError?.message ?? "No response" } : r));
    } catch {
      resolve({ ok: false, error: "Extension context invalidated" });
    }
  });
}
const event = (taskId: string, kind: "progress" | "page" | "warning" | "error" | "info" | "session", message: string, data: Record<string, unknown> = {}) => send({ type: "AGENT_EVENT", taskId, kind, message, data });

let running = false;

async function politeWait(taskId: string, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await sleep(Math.min(1000, end - Date.now()));
    const r = await getRun();
    if (!r || r.taskId !== taskId || r.state !== "running") return false;
  }
  return true;
}

/** Shine pages load in full, so each page's work is: read, deliver, wait like a person, go to the next address. The run state survives the reload and resumes here. */
export async function runShine(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const run = await getRun();
    if (!run || run.state !== "running") return;
    let session = detectShineSession();
    if (session === "unknown" || session === "signed_out") {
      // A page still loading looks "unknown", and in the middle of a fast run Shine sometimes shows its sign-in page for a moment: look again, and then
      // load the same page again a couple of times, slowing down, before concluding that the recruiter is really signed out.
      for (const wait of [1500, 3000]) {
        await sleep(wait);
        session = detectShineSession();
        if (session === "signed_in") break;
      }
      if (session !== "signed_in" && run.nextUrl && (run.retries ?? 0) < 2) {
        run.retries = (run.retries ?? 0) + 1;
        run.cooldownMs = Math.max(run.cooldownMs ?? 0, 4000); // trouble: from now on pages are read at a gentler pace
        await putRun(run);
        await event(run.taskId, "warning", `Shine showed its sign-in page. Loading the page again (try ${run.retries} of 2) and slowing down.`, { session });
        await sleep(4000 * run.retries);
        location.assign(run.nextUrl);
        return;
      }
    }
    if (session !== "signed_in") {
      run.state = "paused";
      await putRun(run);
      await event(run.taskId, "session", `Paused: Shine shows "${session.replace("_", " ")}". Sign in to Shine Recruiter and press Resume: it continues from page ${run.page + 1}.`, { session });
      await send({ type: "AGENT_RUN_STATE", taskId: run.taskId, state: "paused", reason: session });
      return;
    }
    run.retries = 0;
    // The results of a search only: on the search form there is nothing to read yet.
    let page = readPage();
    for (let i = 0; i < 8 && page.cards.length === 0 && !findSearchButton(); i++) {
      await sleep(700);
      page = readPage();
    }
    if (page.cards.length === 0) return;
    const sig = page.cards.map((c) => c.cardKey).join(",");
    let limitReached = false;
    if (sig !== run.lastSig) {
      const res = await send<{ captured: number; limitReached: boolean }>({ type: "AGENT_CAPTURE", taskId: run.taskId, page: page.page, cards: page.cards, totals: { pages: page.totalPages, profiles: page.candidateCount } });
      if (!res.ok) await event(run.taskId, "warning", `Page ${page.page} could not be delivered yet (${res.error}). It stays queued and is retried.`);
      run.lastSig = sig;
      run.pagesDone += 1;
      run.captured += res.data?.captured ?? 0;
      run.page = page.page;
      limitReached = !!res.data?.limitReached;
      await putRun(run);
      await event(run.taskId, "page", `Shine page ${page.page} of ${page.totalPages}: ${page.cards.length} candidates read, ${res.data?.captured ?? 0} new`, { page: page.page, cards: page.cards.length, captured: res.data?.captured ?? 0 });
    }
    const fresh = await getRun();
    if (!fresh || fresh.state !== "running") return;
    const finish = async (why: string) => {
      run.state = "completed";
      await putRun(run);
      await event(run.taskId, "info", why);
      await send({ type: "AGENT_RUN_STATE", taskId: run.taskId, state: "completed" });
    };
    if (limitReached || run.pagesDone >= run.limits.maxPages || run.captured >= run.limits.maxCandidates) return finish("Stopped at the configured limit.");
    const next = nextPageUrl();
    if (!next) return finish("That was the last page of results.");
    const delay = Math.max(run.limits.delaySeconds * 1000 * (0.8 + Math.random() * 0.6), run.cooldownMs ?? 0);
    run.nextUrl = next; // remembered: a retry or a resume after signing in again goes back to exactly this page
    await putRun(run);
    if (delay > 0 && !(await politeWait(run.taskId, delay))) return; // 0 = no pause: the next page is read right away
    location.assign(next); // the page reloads; this script starts again on the next page and carries on
  } finally {
    running = false;
  }
}

/* ───────────────────────────── messages ───────────────────────────── */

if (!window.__xsHuntShine) {
  window.__xsHuntShine = true;
  chrome.runtime.onMessage.addListener((msg: { type?: string; [k: string]: unknown }, _sender, sendResponse) => {
    switch (msg?.type) {
      case "AGENT_PING":
        sendResponse({ ok: true, v: 1, running, site: "shine" });
        break;
      case "AGENT_SESSION":
        sendResponse({ ok: true, session: detectShineSession(), url: location.href });
        break;
      case "AGENT_READ_CARDS": {
        const p = readPage();
        sendResponse({ ok: true, cards: p.cards, page: p.page, hasNext: !!nextPageUrl(), searchTerms: p.searchTerms, empty: p.cards.length === 0 && looksEmpty() });
        break;
      }
      case "FILL_RESDEX_SEARCH":
        void fillShine(msg.fields as SearchFill).then(sendResponse);
        return true;
      case "AGENT_VERIFY_FILTERS":
        sendResponse({ ok: true, fields: verifyShine(msg.fill as SearchFill, (msg.filled as Record<string, string>) ?? {}) });
        break;
      case "AGENT_SUBMIT_SEARCH": {
        const btn = findSearchButton();
        if (!btn) {
          sendResponse({ ok: false, error: "The Search Candidates button was not found on this Shine page." });
          break;
        }
        sendResponse({ ok: true });
        setTimeout(() => btn.click(), 80);
        break;
      }
      case "AGENT_RUN":
        void runShine();
        sendResponse({ ok: true });
        break;
      default:
        return false;
    }
    return false;
  });
  // A full page load in the middle of a run (the next results page): pick the run up again.
  void (async () => {
    await sleep(1200);
    const run = await getRun();
    if (run?.state === "running") void runShine();
  })();
  setInterval(() => void send({ type: "AGENT_TICK" }), 5_000);
  void send({ type: "AGENT_TICK" });
}
