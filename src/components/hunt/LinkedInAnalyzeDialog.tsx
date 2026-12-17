"use client";

import { useState } from "react";
import { toMessage } from "@/lib/api";
import { hunt, type LinkedInAnalyzeResult } from "@/lib/hunt";
import { Modal } from "../Modal";
import { LinkedInAnalysisView } from "./LinkedInAnalysisView";
import { Badge, Button, inputClass, Notice } from "./ui";

/** Analyze a LinkedIn profile that does not come through the extension: paste its text, get the full analysis, and rank the person for this job. */
export function LinkedInAnalyzeDialog({ jobId, canEdit, onClose, onChanged }: { jobId: string; canEdit: boolean; onClose: () => void; onChanged: () => void }) {
  const [url, setUrl] = useState("");
  const [text, setText] = useState("");
  const [save, setSave] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<LinkedInAnalyzeResult | null>(null);

  const run = async () => {
    setBusy(true); setError(null); setResult(null);
    try {
      const r = await hunt.analyzeLinkedIn(jobId, { url: url.trim(), text, save: save && canEdit });
      setResult(r);
      if (r.candidateId) onChanged();
    } catch (e) { setError(toMessage(e)); } finally { setBusy(false); }
  };
  const ready = /linkedin\.com\/in\//i.test(url) && text.trim().length >= 80;

  return (
    <Modal open onClose={onClose} title="Analyze a LinkedIn profile" description="Reads the whole profile (every role with its dates, place and work mode, skills, education) and ranks it against this job. No extension needed.">
      <div className="space-y-3 text-sm">
        <ol className="list-decimal space-y-0.5 pl-5 text-xs text-zinc-600">
          <li>Open the person&apos;s LinkedIn profile, scroll to the end so everything loads, press <b>Ctrl+A</b> then <b>Ctrl+C</b> (or use LinkedIn&apos;s <b>More → Save to PDF</b> and copy the text).</li>
          <li>Paste it below with the profile address.</li>
        </ol>
        {error && <Notice>{error}</Notice>}
        <label className="block text-xs font-medium text-zinc-700">LinkedIn address
          <input className={`${inputClass} mt-1`} placeholder="https://www.linkedin.com/in/their-name" value={url} onChange={(e) => setUrl(e.target.value)} />
        </label>
        <label className="block text-xs font-medium text-zinc-700">Profile text
          <textarea className="mt-1 h-44 w-full rounded-lg border border-zinc-200 bg-white p-3 text-sm outline-none placeholder:text-zinc-400 focus:border-accent focus:ring-2 focus:ring-accent/20" placeholder="Paste the whole profile here" value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-center gap-2 text-xs text-zinc-700"><input type="checkbox" className="accent-[#4f46e5]" checked={save && canEdit} disabled={!canEdit} onChange={(e) => setSave(e.target.checked)} /> Save this person to the job and rank them with the others</label>
          <Button variant="primary" onClick={() => void run()} disabled={!ready || busy} loading={busy}>Analyze</Button>
        </div>
        {result && (
          <div className="space-y-2">
            {result.warnings.map((w, i) => <Notice key={i} tone="amber">{w}</Notice>)}
            <p className="text-xs text-zinc-600">
              Read: <b>{result.parsed.name ?? "name not found"}</b>{result.parsed.headline ? ` · ${result.parsed.headline}` : ""} · {result.parsed.roles} role{result.parsed.roles === 1 ? "" : "s"} · {result.parsed.skills} skill{result.parsed.skills === 1 ? "" : "s"}
              {result.score && <> · <Badge tone="indigo">Ranked {result.score.total}/100</Badge></>}
              {result.candidateId && <> · saved to this job</>}
            </p>
            {result.possibleDuplicates && result.possibleDuplicates.length > 0 && <Notice tone="amber">Possibly the same person as {result.possibleDuplicates.map((d) => d.name ?? "a saved candidate").join(", ")}. Use Duplicates to check.</Notice>}
            <LinkedInAnalysisView analysis={result.analysis} />
          </div>
        )}
      </div>
    </Modal>
  );
}
