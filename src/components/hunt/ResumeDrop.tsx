"use client";

import { UploadCloud } from "lucide-react";
import { useRef, useState } from "react";
import { toMessage } from "@/lib/api";
import { Notice } from "./ui";

/**
 * Drag and drop (or choose) a candidate's resume, PDF or DOCX. It is stored with the candidate and scored against this job as the Resume Match Score,
 * separately from the profile score. Works whether or not the extension is connected.
 */
export function ResumeDrop({ candidateId, jobId, canEdit, onDone }: { candidateId: string; jobId: string; canEdit: boolean; onDone: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function upload(file: File) {
    setMsg(null);
    if (!/\.(pdf|docx?)$/i.test(file.name)) return setMsg({ ok: false, text: "Choose a PDF or Word (DOC / DOCX) file." });
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("jobId", jobId);
      const res = await fetch(`/api/candidates/${candidateId}/resume`, { method: "POST", body: fd });
      const data = (await res.json().catch(() => ({}))) as { error?: string; resumeScore?: number | null; resume?: { duplicate: boolean } };
      if (!res.ok) throw new Error(data.error ?? `Upload failed (${res.status})`);
      setMsg({ ok: true, text: data.resumeScore != null ? `Resume attached. Resume Match Score: ${data.resumeScore} (the profile score is unchanged).` : "Resume attached. It had too little text to score." });
      onDone();
    } catch (e) {
      setMsg({ ok: false, text: toMessage(e) });
    } finally {
      setBusy(false);
    }
  }

  if (!canEdit) return null;
  return (
    <div className="space-y-2">
      <div
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files?.[0]; if (f) void upload(f); }}
        className={`flex flex-col items-center gap-1 rounded-xl border border-dashed px-4 py-5 text-center text-sm transition-colors ${over ? "border-accent bg-accent/5" : "border-zinc-300 bg-zinc-50"}`}
      >
        <UploadCloud className="size-5 text-zinc-500" aria-hidden="true" />
        <p className="text-zinc-800">{busy ? "Reading and scoring the resume…" : <>Drop a PDF or DOCX here, or <button type="button" className="font-medium text-accent hover:underline" onClick={() => input.current?.click()}>choose a file</button></>}</p>
        <p className="text-xs text-zinc-500">It is scored against this job on its own: the Profile score never changes.</p>
        <input ref={input} type="file" accept=".pdf,.doc,.docx,application/pdf" className="sr-only" aria-label="Choose a resume file" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ""; }} />
      </div>
      {msg && <Notice tone={msg.ok ? "green" : "red"}>{msg.text}</Notice>}
    </div>
  );
}
