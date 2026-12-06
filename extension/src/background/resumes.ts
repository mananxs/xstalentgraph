import type { ActiveJob, Config } from "../shared/types";
import { K } from "../shared/types";
import { parseNaukriResumeName, type PendingResume } from "../shared/resumeName";

/**
 * Resume download detection. When a file named like `Naukri_DeepakChaturvedi[3y_5m].pdf` finishes downloading, the extension:
 *   1. reads the name and the experience out of the file name,
 *   2. asks XS-Hunt which of the recruiter's candidates it is (name AND experience must agree for a confident match),
 *   3. shows the result in the side panel for ONE tap: the recruiter confirms the candidate and gives the file,
 *   4. uploads it; the platform stores it and scores it as the Resume Match Score (separately from the profile score).
 * The extension cannot read files from disk, so the file comes from the recruiter (drag it onto the panel or choose it); fetching the same
 * Naukri link again is offered as a second option, with its warning. Nothing is attached without that confirmation.
 */
export const RESUME_KEY = "resume.pending";
const MAX_PENDING = 10;

export interface InboxDeps {
  chrome: typeof chrome;
  fetch: typeof fetch;
  now?: () => number;
}

export function createResumeInbox(deps: InboxDeps) {
  const c = deps.chrome;
  const now = deps.now ?? (() => Date.now());
  const get = async <T>(k: string) => (await c.storage.local.get(k))[k] as T | undefined;
  const list = async () => (await get<PendingResume[]>(RESUME_KEY)) ?? [];
  async function save(items: PendingResume[]) {
    await c.storage.local.set({ [RESUME_KEY]: items.slice(0, MAX_PENDING) });
    const waiting = items.filter((i) => i.status === "ready" || i.status === "nomatch").length;
    await c.action?.setBadgeText?.({ text: waiting ? String(waiting) : "" }).catch?.(() => {});
    await c.action?.setBadgeBackgroundColor?.({ color: "#4f46e5" }).catch?.(() => {});
  }
  async function patch(id: string, p: Partial<PendingResume>) {
    await save((await list()).map((i) => (i.id === id ? { ...i, ...p } : i)));
  }
  async function cfg(): Promise<Config> {
    const conf = await get<Config>(K.config);
    if (!conf?.baseUrl || !conf.apiKey) throw new Error("Not connected to XS-Hunt.");
    return conf;
  }
  async function post<T>(path: string, body: unknown, timeoutMs = 30_000): Promise<T> {
    const conf = await cfg();
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await deps.fetch(`${conf.baseUrl.replace(/\/+$/, "")}/api/extension${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${conf.apiKey}`, ...(body instanceof FormData ? {} : { "Content-Type": "application/json" }) },
        body: body instanceof FormData ? body : JSON.stringify(body),
        signal: ctl.signal,
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
      return data as T;
    } finally {
      clearTimeout(t);
    }
  }

  /** A download finished. Ignores every file that is not a Naukri resume. */
  async function onDownloaded(item: { id: number; filename?: string; url?: string; finalUrl?: string; mime?: string }): Promise<PendingResume | null> {
    const parsed = item.filename ? parseNaukriResumeName(item.filename) : null;
    if (!parsed) return null;
    const id = `dl-${item.id}`;
    if ((await list()).some((i) => i.id === id)) return null; // one event per download
    const fileName = item.filename!.replace(/^.*[\\/]/, "");
    const entry: PendingResume = { id, fileName, name: parsed.name, expText: parsed.expText, status: "matching", candidates: [], url: item.finalUrl || item.url, mime: item.mime, at: now() };
    await save([entry, ...(await list())]);
    return recheck(id);
  }

  /** (Re)runs the identification: the active job first, then every job of the recruiter. */
  async function recheck(id: string): Promise<PendingResume | null> {
    const entry = (await list()).find((i) => i.id === id);
    if (!entry) return null;
    try {
      const job = await get<ActiveJob>(K.activeJob);
      type Res = { isNaukriResume: boolean; candidates: PendingResume["candidates"] };
      let r = job ? await post<Res>("/resume-match", { fileName: entry.fileName, jobId: job.id }) : { isNaukriResume: true, candidates: [] };
      if (r.candidates.length === 0) r = await post<Res>("/resume-match", { fileName: entry.fileName });
      const status = r.candidates.length ? "ready" : "nomatch";
      await patch(id, { status, candidates: r.candidates, error: undefined });
    } catch (e) {
      await patch(id, { status: "error", error: (e as Error).message.slice(0, 200) });
    }
    return (await list()).find((i) => i.id === id) ?? null;
  }

  /**
   * Attaches the resume to the candidate the recruiter confirmed. `file` is the file the recruiter gave (base64); without it `refetch` asks Naukri for the
   * same link again (this may count as another download on Naukri's side).
   */
  async function attach(id: string, p: { candidateId: string; jobId: string; fileBase64?: string; refetch?: boolean }): Promise<PendingResume | null> {
    const entry = (await list()).find((i) => i.id === id);
    if (!entry) throw new Error("That resume is no longer in the list.");
    const cand = entry.candidates.find((x) => x.candidateId === p.candidateId);
    let blob: Blob;
    if (p.fileBase64) {
      const bytes = Uint8Array.from(atob(p.fileBase64), (ch) => ch.charCodeAt(0));
      blob = new Blob([bytes], { type: entry.mime || "application/pdf" });
    } else if (p.refetch && entry.url && /^https:\/\/([\w-]+\.)*naukri\.com\//i.test(entry.url)) {
      const res = await deps.fetch(entry.url, { credentials: "include" });
      if (!res.ok) throw new Error(`Naukri answered ${res.status} when the file was fetched again. Choose the downloaded file instead.`);
      blob = await res.blob();
    } else {
      throw new Error("Choose the downloaded file, or drag it onto this panel.");
    }
    if (blob.size === 0 || blob.size > 10 * 1024 * 1024) throw new Error("The file is empty or larger than 10 MB.");
    const fd = new FormData();
    fd.append("file", new File([blob], entry.fileName, { type: blob.type || "application/pdf" }));
    fd.append("jobId", p.jobId);
    const r = await post<{ resumeScore: number | null }>(`/candidates/${p.candidateId}/resume`, fd, 90_000);
    await patch(id, { status: "attached", attached: { candidateId: p.candidateId, name: cand?.name ?? null, resumeScore: r.resumeScore } });
    return (await list()).find((i) => i.id === id) ?? null;
  }

  async function dismiss(id: string) {
    await save((await list()).filter((i) => i.id !== id));
  }

  return { onDownloaded, recheck, attach, dismiss, list };
}
export type ResumeInbox = ReturnType<typeof createResumeInbox>;
