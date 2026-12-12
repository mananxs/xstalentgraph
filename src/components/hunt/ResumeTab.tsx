"use client";

import { Download, ExternalLink, FileWarning } from "lucide-react";
import { useEffect, useState } from "react";
import { type DimensionResult, type MatchDetail } from "@/lib/hunt";
import { ScoreRing } from "../ScoreRing";
import { isDimension, LABEL } from "./WhyMatches";
import { ResumeDrop } from "./ResumeDrop";
import { Badge, Notice, ProgressBar, Skeleton, TierBadge } from "./ui";

interface Meta { hasFile: boolean; fileName: string | null; fileType: string | null; hasText: boolean; chars: number }

/**
 * The Resume section of the candidate card. It SHOWS what XS-Hunt already holds: the resume's match analysis against the job and a preview of the
 * stored resume (a PDF inline, a Word file as its text). Nothing is downloaded to look at it; Download is a button for when the HR wants the file.
 */
export function ResumeTab({ candidateId, detail, canEdit, onChanged }: { candidateId: string; detail: MatchDetail; canEdit: boolean; onChanged: () => void }) {
  const [meta, setMeta] = useState<Meta | null | undefined>(undefined);
  const [text, setText] = useState<string | null>(null);
  const [replace, setReplace] = useState(false);
  const ev = detail.resumeEvaluation ?? null;
  const base = `/api/candidates/${candidateId}/resume`;

  useEffect(() => {
    let live = true;
    setMeta(undefined);
    setText(null);
    fetch(`${base}?meta=1`, { cache: "no-store" })
      .then(async (r) => {
        if (!live) return;
        if (!r.ok) return setMeta(null);
        const m = (await r.json()) as Meta;
        setMeta(m);
        if (m.hasText && (m.fileType ?? "").toLowerCase() !== "pdf") {
          const t = await fetch(`${base}?text=1`, { cache: "no-store" });
          if (live && t.ok) setText(await t.text());
        }
      })
      .catch(() => live && setMeta(null));
    return () => { live = false; };
  }, [base, detail.match.resumeScore]);

  const dims = ev ? Object.entries(ev.dimensions).filter((e): e is [string, DimensionResult] => e[0] !== "_meta" && isDimension(e[1]) && e[1].status !== "skipped" && e[1].weight > 0) : [];
  const meta2 = (ev?.dimensions._meta ?? {}) as { recruiterSummary?: string; summary?: string };
  const summary = meta2.recruiterSummary ?? meta2.summary ?? "";
  const isPdf = (meta?.fileType ?? "").toLowerCase() === "pdf";

  if (meta === undefined) return <Skeleton className="h-64" />;
  if (meta === null) {
    return (
      <div className="space-y-4">
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-zinc-300 px-6 py-10 text-center">
          <FileWarning className="size-8 text-zinc-400" aria-hidden="true" />
          <h3 className="font-medium text-zinc-950">No resume saved for this candidate yet</h3>
          <p className="max-w-md text-sm text-zinc-600">Download it from Naukri as usual: the XS-Hunt extension recognises a file named like <code>Naukri_Name[3y_5m].pdf</code> and attaches it here by itself. Or drop it below.</p>
        </div>
        <ResumeDrop candidateId={candidateId} jobId={detail.match.job.id} canEdit={canEdit} onDone={onChanged} />
      </div>
    );
  }

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <section className="space-y-3" aria-label="Resume match analysis">
        {ev ? (
          <>
            <div className="flex items-center gap-4 rounded-xl border border-emerald-200 bg-emerald-50/60 p-4">
              <ScoreRing score={ev.total} size={72} name="Resume match" />
              <div className="min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700">Resume match</p>
                <div className="mt-0.5 flex items-center gap-2"><TierBadge tier={ev.tier} /><span className="text-xs text-zinc-600">Profile match {detail.match.aiScore ?? "n/a"} (scored separately)</span></div>
                {summary && <p className="mt-1.5 text-sm leading-relaxed text-zinc-900">{summary}</p>}
              </div>
            </div>
            {(ev.strengths.length > 0 || ev.concerns.length > 0) && (
              <div className="grid gap-2 sm:grid-cols-2">
                {ev.strengths.length > 0 && <div className="rounded-lg bg-emerald-50 p-3 text-xs text-emerald-950"><b className="block text-[11px] uppercase tracking-wide">Strengths</b><ul className="mt-1 list-disc space-y-1 pl-4">{ev.strengths.slice(0, 4).map((s) => <li key={s}>{s}</li>)}</ul></div>}
                {ev.concerns.length > 0 && <div className="rounded-lg bg-rose-50 p-3 text-xs text-rose-950"><b className="block text-[11px] uppercase tracking-wide">Concerns</b><ul className="mt-1 list-disc space-y-1 pl-4">{ev.concerns.slice(0, 4).map((s) => <li key={s}>{s}</li>)}</ul></div>}
              </div>
            )}
            <ul className="space-y-2">
              {dims.map(([key, d]) => (
                <li key={key} className="rounded-lg border border-zinc-200 bg-white p-2.5">
                  <div className="flex items-center justify-between gap-2"><span className="text-sm font-medium text-zinc-950">{LABEL[key] ?? key}</span>{d.score !== null ? <span className="text-sm font-semibold tabular-nums">{d.score}</span> : <Badge tone="neutral">Not shown</Badge>}</div>
                  {d.score !== null && <div className="mt-1.5"><ProgressBar value={d.score} max={100} tone={d.score >= 75 ? "green" : d.score >= 55 ? "indigo" : "amber"} label={`${key} score`} /></div>}
                  {d.note && <p className="mt-1.5 text-xs text-zinc-700">{d.note}</p>}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <Notice tone="amber">This resume is stored but has not been scored against the job yet. Use <b>Re-score resumes</b> on the job page, or attach it again.</Notice>
        )}
      </section>

      <section className="min-w-0 space-y-2" aria-label="Resume">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 truncate text-sm font-medium text-zinc-950" title={meta.fileName ?? undefined}>{meta.fileName ?? "Resume"}</p>
          <span className="flex gap-2">
            <a className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-200 px-2.5 text-xs font-medium hover:bg-zinc-50" href={`${base}?download=1`}><Download className="size-3.5" aria-hidden="true" /> Download</a>
            {isPdf && <a className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-200 px-2.5 text-xs font-medium hover:bg-zinc-50" href={base} target="_blank" rel="noopener noreferrer"><ExternalLink className="size-3.5" aria-hidden="true" /> Open in new tab</a>}
          </span>
        </div>
        {isPdf ? (
          <iframe title="Resume preview" src={base} className="h-[62vh] w-full rounded-lg border border-zinc-200 bg-zinc-50" />
        ) : text ? (
          <>
            <p className="text-[11px] text-zinc-500">Shown as text so nothing has to be downloaded. The original file is kept: Download gives it back.</p>
            <pre className="max-h-[62vh] overflow-auto whitespace-pre-wrap rounded-lg border border-zinc-200 bg-zinc-50 p-3 font-sans text-sm leading-relaxed text-zinc-800">{text}</pre>
          </>
        ) : (
          <Notice tone="amber">No text could be read from this file, so there is nothing to preview. Download it to open it.</Notice>
        )}
        {canEdit && (
          <details open={replace} onToggle={(e) => setReplace((e.target as HTMLDetailsElement).open)} className="rounded-lg border border-zinc-200 p-2 text-xs text-zinc-600">
            <summary className="cursor-pointer font-medium text-zinc-700">Attach a different resume</summary>
            <div className="mt-2"><ResumeDrop candidateId={candidateId} jobId={detail.match.job.id} canEdit={canEdit} onDone={onChanged} /></div>
          </details>
        )}
      </section>
    </div>
  );
}
