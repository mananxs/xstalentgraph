/**
 * Gateway executor (content script, isolated world, resdex.naukri.com). Two jobs, both inside the Resdex tab the recruiter is signed in to:
 *   1. LEARN: remember the company / recruiter ids and the request headers the Resdex app uses for its own gateway calls (stored in
 *      chrome.storage.local "gw.learn", never sent to XS-Hunt).
 *   2. EXECUTE: when the extension's service worker asks (GW_FETCH), make ONE same-origin request with the session cookies (credentials: "include")
 *      and return the status and body. It makes no request by itself and never retries.
 */
import { candidateFromUrls, idsFromUrls, sanitizeHeaders, problemOf, type CandidateParams } from "../shared/gateway";

declare global {
  interface Window {
    __xsGateway?: boolean;
  }
}
export const GW_LEARN_KEY = "gw.learn";
const MAX_BYTES = 12 * 1024 * 1024;

interface Learn {
  ids?: { companyId: string; recruiterId: string };
  headers?: Record<string, string>;
  at: number;
}

async function remember(patch: Partial<Learn>) {
  const cur = ((await chrome.storage.local.get(GW_LEARN_KEY))[GW_LEARN_KEY] as Learn | undefined) ?? { at: 0 };
  await chrome.storage.local.set({ [GW_LEARN_KEY]: { ...cur, ...patch, at: Date.now() } });
}

function idsNow() {
  try {
    return idsFromUrls(performance.getEntriesByType("resource").map((e) => e.name));
  } catch {
    return null;
  }
}

/** The candidate the page is showing, from the page's own gateway calls (the call may have happened before this script started: resource timing has it too). */
const seenUrls: string[] = [];
function candidateNow(): CandidateParams | null {
  try {
    return candidateFromUrls([...performance.getEntriesByType("resource").map((e) => e.name), ...seenUrls]);
  } catch {
    return candidateFromUrls(seenUrls);
  }
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export interface GwFetchReply {
  ok: boolean;
  status: number;
  contentType: string;
  /** "json" and "text" replies carry `text`; "base64" replies carry `base64`. */
  text?: string;
  base64?: string;
  problem?: "session" | "rate" | null;
  error?: string;
}

async function gwFetch(msg: { url: string; method?: "GET" | "POST"; body?: unknown; as?: "text" | "base64"; headers?: Record<string, string> }): Promise<GwFetchReply> {
  let url: URL;
  try {
    url = new URL(msg.url, location.href);
  } catch {
    return { ok: false, status: 0, contentType: "", error: "Bad URL." };
  }
  // Only the Resdex gateway of this very origin; nothing else can be fetched through this door.
  if (url.origin !== location.origin || !url.pathname.startsWith("/cloudgateway-resdex/")) return { ok: false, status: 0, contentType: "", error: "Only Resdex gateway URLs are allowed." };
  const learned = ((await chrome.storage.local.get(GW_LEARN_KEY))[GW_LEARN_KEY] as Learn | undefined)?.headers ?? {};
  const headers: Record<string, string> = { accept: msg.as === "base64" ? "*/*" : "application/json, text/plain, */*", ...learned, ...(msg.headers ?? {}) };
  if (msg.method === "POST") headers["content-type"] = headers["content-type"] ?? "application/json";
  try {
    const res = await fetch(url.href, { method: msg.method ?? "GET", credentials: "include", headers, body: msg.method === "POST" ? JSON.stringify(msg.body ?? {}) : undefined });
    const contentType = res.headers.get("content-type") ?? "";
    if (msg.as === "base64" && res.ok) {
      const buf = await res.arrayBuffer();
      if (buf.byteLength > MAX_BYTES) return { ok: false, status: res.status, contentType, error: "The file is larger than 12 MB." };
      return { ok: true, status: res.status, contentType, base64: toBase64(buf) };
    }
    const text = (await res.text()).slice(0, 2_000_000);
    return { ok: res.ok, status: res.status, contentType, text, problem: res.ok ? null : problemOf(res.status, text) };
  } catch (e) {
    return { ok: false, status: 0, contentType: "", error: (e as Error).message };
  }
}

if (!window.__xsGateway) {
  window.__xsGateway = true;
  window.addEventListener("message", (ev) => {
    const d = ev.data as { source?: string; url?: string; headers?: Record<string, string> } | null;
    if (ev.source !== window || ev.origin !== location.origin || d?.source !== "xs-gw" || typeof d.url !== "string") return;
    if (seenUrls.length < 200) seenUrls.push(d.url);
    const ids = idsFromUrls([d.url]);
    const headers = d.headers && Object.keys(d.headers).length ? sanitizeHeaders(d.headers) : undefined;
    void remember({ ...(ids ? { ids } : {}), ...(headers && Object.keys(headers).length ? { headers } : {}) });
  });
  const ids = idsNow();
  if (ids) void remember({ ids });
  chrome.runtime.onMessage.addListener((msg: { type?: string; [k: string]: unknown }, _s, reply) => {
    if (msg?.type === "GW_IDS") {
      reply({ ok: true, ids: idsNow() });
      return false;
    }
    if (msg?.type === "GW_CAND") {
      reply({ ok: true, cand: candidateNow() });
      return false;
    }
    if (msg?.type === "GW_FETCH") {
      void gwFetch(msg as never).then(reply);
      return true;
    }
    return false;
  });
}
