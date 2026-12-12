import { useEffect, useRef, useState } from "react";
import { RESUME_KEY } from "../../background/resumes";
import type { PendingResume } from "../../shared/resumeName";
import { call, useStorage } from "../lib";

const CONF: Record<string, { text: string; cls: string }> = {
  high: { text: "Name and experience match", cls: "bg-emerald-100 text-emerald-800" },
  possible: { text: "Name matches (experience unknown)", cls: "bg-amber-100 text-amber-800" },
  low: { text: "Weak match: check carefully", cls: "bg-rose-100 text-rose-800" },
};

const toBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(new Error("The file could not be read."));
    r.readAsDataURL(file);
  });

/** Can this extension read the downloaded file from disk? (The recruiter turns that on once in chrome://extensions.) */
function useFileAccess(): boolean | null {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    const fn = (chrome.extension as unknown as { isAllowedFileSchemeAccess?: () => Promise<boolean> }).isAllowedFileSchemeAccess;
    if (!fn) return setAllowed(false);
    void Promise.resolve(fn.call(chrome.extension)).then((v) => live && setAllowed(Boolean(v))).catch(() => live && setAllowed(false));
    const t = setInterval(() => void Promise.resolve(fn.call(chrome.extension)).then((v) => live && setAllowed(Boolean(v))).catch(() => {}), 4000); // picks up the switch being turned on
    return () => { live = false; clearInterval(t); };
  }, []);
  return allowed;
}
const openExtensionSettings = () => void chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });

/** Naukri resumes the browser just downloaded (Naukri_Name[3y_5m].pdf): who they belong to, and one tap to attach and score them. */
export default function ResumeInbox() {
  const items = useStorage<PendingResume[]>("local", RESUME_KEY);
  const open = items ?? [];
  if (!open.length) return null;
  return (
    <section className="space-y-2" aria-label="Downloaded resumes">
      {open.map((i) => <Item key={i.id} item={i} />)}
    </section>
  );
}

function Item({ item }: { item: PendingResume }) {
  const [pick, setPick] = useState<string>(() => (item.candidates.filter((c) => c.confidence === "high").length === 1 ? item.candidates.find((c) => c.confidence === "high")!.candidateId : ""));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const fileAccess = useFileAccess();
  const chosen = item.candidates.find((c) => c.candidateId === pick);

  async function attach(file?: File, refetch = false, local = false) {
    if (!chosen) return setErr("Choose which candidate this resume belongs to first.");
    setBusy(true);
    setErr("");
    try {
      await call({ type: "RESUME_ATTACH", id: item.id, candidateId: chosen.candidateId, jobId: chosen.jobId, ...(file ? { fileBase64: await toBase64(file) } : {}), refetch, local });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-3 text-[12px] text-indigo-950">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <b>Resume downloaded</b>
          <p className="truncate" title={item.fileName}>{item.name}{item.expText ? ` · ${item.expText} experience` : ""}</p>
        </div>
        <button className="text-[11px] underline" onClick={() => void call({ type: "RESUME_DISMISS", id: item.id })}>Dismiss</button>
      </div>

      {item.status === "matching" && <p className="mt-1">Finding the candidate in XS-Hunt…</p>}
      {item.status === "error" && (
        <p className="mt-1 text-rose-700">{item.error} <button className="underline" onClick={() => void call({ type: "RESUME_RECHECK", id: item.id })}>Try again</button></p>
      )}
      {item.status === "nomatch" && <p className="mt-1">No candidate named {item.name} is in your jobs yet. Source them first, or open the candidate in XS-Hunt and drop the file there. <button className="underline" onClick={() => void call({ type: "RESUME_RECHECK", id: item.id })}>Check again</button></p>}
      {item.status === "attached" && (
        <p className="mt-1 text-emerald-800">
          Attached to <b>{item.attached?.name ?? "the candidate"}</b>.{" "}
          {item.attached?.resumeScore != null ? <>Resume Match Score <b>{item.attached.resumeScore}</b> (the profile score is unchanged).</> : "It had too little text to score."}
        </p>
      )}

      {item.status === "ready" && (
        <div className="mt-2 space-y-1.5">
          <p>Is this their resume? Pick the candidate:</p>
          <ul className="space-y-1">
            {item.candidates.map((c) => (
              <li key={c.candidateId}>
                <label className="flex cursor-pointer items-start gap-1.5 rounded-lg bg-white/70 p-1.5">
                  <input type="radio" name={item.id} className="mt-0.5" checked={pick === c.candidateId} onChange={() => setPick(c.candidateId)} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{c.name} <span className="font-normal text-slate-600">· {c.jobTitle}</span></span>
                    <span className="block truncate text-slate-600">{c.headline ?? ""}{c.expYears != null ? ` · ${c.expYears} yrs` : ""}</span>
                    <span className={`mt-0.5 inline-block rounded px-1.5 py-0.5 text-[10px] ${CONF[c.confidence]?.cls ?? ""}`}>{CONF[c.confidence]?.text}</span>
                    {c.hasResume && <span className="ml-1 text-[10px] text-slate-500">has a resume already{c.resumeScore != null ? ` (score ${c.resumeScore})` : ""}</span>}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {fileAccess === true && item.localPath !== undefined && (
            <button className="w-full rounded-lg bg-indigo-600 py-2 font-semibold text-white disabled:opacity-50" disabled={busy || !chosen} onClick={() => void attach(undefined, false, true)}>
              {busy ? "Reading and scoring the resume…" : "Attach and score this resume"}
            </button>
          )}
          {fileAccess === false && (
            <div className="rounded-lg bg-white/80 p-2 text-[11px] text-slate-700">
              <b>Skip the dragging:</b> allow the extension to read the file Chrome just saved. One time: open the extension&apos;s settings and turn on <i>Allow access to file URLs</i>.{" "}
              <button className="font-semibold underline" onClick={openExtensionSettings}>Open settings</button>
            </div>
          )}
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) void attach(f); }}
            className="rounded-lg border border-dashed border-indigo-300 bg-white/60 p-2 text-center"
          >
            {busy ? "Reading and scoring the resume…" : <>{fileAccess === true ? "Or drop" : "Drop"} <b>{item.fileName}</b> here, or <button className="font-semibold underline" onClick={() => input.current?.click()}>choose the file</button></>}
            <input ref={input} type="file" accept=".pdf,.doc,.docx" className="sr-only" aria-label="Choose the downloaded resume" onChange={(e) => { const f = e.target.files?.[0]; if (f) void attach(f); e.target.value = ""; }} />
          </div>
          {item.url && <button className="text-[11px] underline" disabled={busy} title="Asks Naukri for the same file again. This may count as another download on Naukri." onClick={() => void attach(undefined, true)}>Or fetch it again from Naukri (may count as another download)</button>}
        </div>
      )}
      {item.status === "ready" && item.error && <p className="mt-1 text-amber-800">{item.error}</p>}
      {err && <p className="mt-1 text-rose-700">{err}</p>}
    </div>
  );
}
