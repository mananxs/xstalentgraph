"use client";

import { useCallback, useEffect, useState } from "react";
import { hunt, type DimensionResult, type EvaluationMeta, type EvidenceItem, type EvidenceLevel, type MatchDetail } from "@/lib/hunt";
import { toMessage } from "@/lib/api";
import { Badge, Button, inputClass, Notice, ProgressBar, Skeleton } from "./ui";

const LABEL: Record<string, string> = {
  skills: "Technical skills / core competencies", experience: "Relevant experience & domain", responsibilities: "Role & responsibility alignment", projects: "Project experience & practical exposure",
  education: "Education & certifications", tools: "Tools, technologies & platforms", softskills: "Communication, leadership & soft skills",
  compensation: "Compensation (flag)", availability: "Notice period (flag)", location: "Location (flag)",
  keywords: "Keywords & ATS (old)", domain: "Domain / industry (old)", career: "Career background (old)",
};
const STATUS_TONE = { confirmed: "green", mismatch: "red", missing: "amber", skipped: "neutral" } as const;
const STATUS_TEXT = { confirmed: "Confirmed", mismatch: "Weak fit", missing: "Missing information", skipped: "Not applicable" } as const;

/** The four evidence levels. TRANSFERABLE is blue, never red: an equivalent skill is experience, not a failure. */
const LEVEL: Record<EvidenceLevel, { tone: "green" | "sky" | "amber" | "neutral"; label: string; help: string }> = {
  DIRECT: { tone: "green", label: "Direct", help: "Explicit, proven experience with exactly this (full credit)." },
  TRANSFERABLE: { tone: "sky", label: "Transferable", help: "No exact keyword, but a direct industry equivalent (75% credit)." },
  IMPLICIT: { tone: "amber", label: "Implied", help: "Not listed, but clearly implied by the projects or outcomes described (45% credit)." },
  MISSING: { tone: "neutral", label: "Missing", help: "A true gap with no transferable equivalent (no credit)." },
};

/** One requirement with its evidence level. A transferable one shows the equivalent that was found underneath. */
function ItemBadge({ it }: { it: EvidenceItem }) {
  const l = LEVEL[it.level];
  return (
    <li className="min-w-0">
      <span className="inline-flex max-w-full flex-wrap items-center gap-1">
        <Badge tone={l.tone} title={`${l.label}: ${l.help}${it.candidate_evidence ? ` ${it.candidate_evidence}` : ""}`} className={it.level === "MISSING" ? "opacity-75" : ""}>
          <span className="font-semibold">{l.label}</span>
        </Badge>
        <span className={`text-xs ${it.level === "MISSING" ? "text-zinc-500" : "text-zinc-800"}`}>{it.item}</span>
      </span>
      {it.level !== "MISSING" && it.level !== "DIRECT" && it.candidate_evidence && <p className="ml-1 mt-0.5 border-l-2 border-zinc-200 pl-2 text-[11px] text-zinc-500">{it.candidate_evidence}</p>}
    </li>
  );
}

/** The CV scored against the job, next to the profile score (the profile breakdown below is the card / profile evaluation). */
function ResumePanel({ ev, profileScore }: { ev: NonNullable<MatchDetail["resumeEvaluation"]>; profileScore: number }) {
  const meta = (ev.dimensions._meta ?? {}) as EvaluationMeta;
  const text = meta.recruiterSummary ?? meta.summary ?? "";
  return (
    <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3" role="note" aria-label="CV score">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700">The CV against this job</p>
        <p className="text-sm tabular-nums text-zinc-900">CV <b>{ev.total}</b> · Profile <b>{profileScore}</b></p>
      </div>
      {text && <p className="mt-1 text-sm leading-relaxed text-zinc-900">{text}</p>}
      {meta.blend && typeof meta.rubricScore === "number" && typeof meta.holisticScore === "number" && (
        <p className="mt-1 text-[11px] tabular-nums text-zinc-500" title={`CV score = ${meta.blend.rubric}% rubric + ${meta.blend.holistic}% AI JD matching.`}>
          Rubric {meta.rubricScore} · AI match {meta.holisticScore} → CV {ev.total}
        </p>
      )}
      {ev.strengths.length > 0 && <p className="mt-1 text-xs text-zinc-700"><b>Strengths:</b> {ev.strengths.slice(0, 3).join(" · ")}</p>}
      {ev.concerns.length > 0 && <p className="mt-0.5 text-xs text-zinc-700"><b>Concerns:</b> {ev.concerns.slice(0, 3).join(" · ")}</p>}
    </div>
  );
}

export const isDimension = (v: unknown): v is DimensionResult => typeof v === "object" && v !== null && "status" in v && "weight" in v;

/** Per-criterion scores with the evidence behind each, what is missing vs what truly mismatches, and the recruiter override. */
export function WhyMatches({ matchId, canEdit, onChanged }: { matchId: string; canEdit: boolean; onChanged: () => void }) {
  const [detail, setDetail] = useState<MatchDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [score, setScore] = useState("");
  const [tier, setTier] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    hunt.match(matchId).then(setDetail).catch((e: unknown) => setError(toMessage(e)));
  }, [matchId]);
  useEffect(load, [load]);

  async function override() {
    setBusy(true);
    setError(null);
    try {
      await hunt.act(matchId, { action: "override", reason, ...(score ? { score: Number(score) } : {}), ...(tier ? { tier } : {}) });
      setReason("");
      setScore("");
      load();
      onChanged();
    } catch (e) {
      setError(toMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function clear() {
    setBusy(true);
    try {
      await hunt.act(matchId, { action: "clear_override" });
      load();
      onChanged();
    } catch (e) {
      setError(toMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (error && !detail) return <Notice>{error}</Notice>;
  if (!detail) return <Skeleton className="h-32" />;
  const ev = detail.evaluation;
  if (!ev) return <Notice tone="amber">This candidate has not been evaluated under the job&apos;s rubric yet. Start AI analysis in Find Candidates, or re-evaluate from the Rubric tab.</Notice>;
  const dims = Object.entries(ev.dimensions).filter((entry): entry is [string, DimensionResult] => entry[0] !== "_meta" && isDimension(entry[1]));
  // Older evaluations have no recruiter summary (or only a one-line verdict) and no blend: every new field is optional.
  const meta = (ev.dimensions._meta ?? {}) as EvaluationMeta;
  const summary = meta.recruiterSummary ?? meta.summary ?? "";
  const blended = meta.blend && typeof meta.holisticScore === "number" && typeof meta.rubricScore === "number";

  return (
    <div className="space-y-3 rounded-lg border border-zinc-200 bg-zinc-50 p-3">
      {summary && (
        <div className="rounded-lg border border-accent/30 bg-accent/5 p-3" role="note" aria-label="Recruiter summary">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-accent">Why this candidate</p>
          <p className="mt-1 text-sm leading-relaxed text-zinc-900">{summary}</p>
          {blended && (
            <p className="mt-2 text-[11px] tabular-nums text-zinc-500" title={`The final score is ${meta.blend?.rubric ?? 50}% the weighted rubric and ${meta.blend?.holistic ?? 50}% the AI's JD matching (a senior hiring manager's overall view).`}>
              Rubric {meta.rubricScore} · Hiring-manager view {meta.holisticScore} → final {ev.total}
            </p>
          )}
        </div>
      )}
      {detail.resumeEvaluation && <ResumePanel ev={detail.resumeEvaluation} profileScore={ev.total} />}
      <p className="text-xs text-zinc-600">
        Rubric v{ev.rubricVersion} · {Math.round(ev.evidenceCoverage * 100)}% of the rubric is backed by real data · evaluated {new Date(ev.createdAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
      </p>
      <ul className="space-y-2">
        {dims.map(([key, d]) => (
          <li key={key} className="rounded-lg border border-zinc-200 bg-white p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium text-zinc-950">{LABEL[key] ?? (key.startsWith("custom_") ? `Custom criterion ${Number(key.slice(7)) + 1}` : key)}</span>
              <span className="flex items-center gap-2">
                <span className="text-[11px] tabular-nums text-zinc-500" title="Share of the final score after factors the job leaves blank were left out">{d.status === "skipped" ? "weight shared by the others" : typeof d.effectiveWeight === "number" ? `${d.effectiveWeight}% of score` : `weight ${d.weight}`}</span>
                {key === "softskills" && d.status === "missing" ? <Badge tone="neutral" title="A profile can rarely show soft skills: counted as neutral (half marks), not as zero.">Neutral (not shown)</Badge> : <Badge tone={STATUS_TONE[d.status]}>{STATUS_TEXT[d.status]}</Badge>}
                {d.score !== null && <span className="text-sm font-semibold tabular-nums text-zinc-950">{d.score}</span>}
              </span>
            </div>
            {d.score !== null && <div className="mt-1.5"><ProgressBar value={d.score} max={100} tone={d.score >= 75 ? "green" : d.score >= 55 ? "indigo" : "amber"} label={`${key} score`} /></div>}
            <p className="mt-1.5 text-xs text-zinc-700">{d.note}</p>
            {d.items && d.items.length > 0 && (
              <ul className="mt-2 space-y-1.5" aria-label={`${LABEL[key] ?? key} requirements`}>
                {d.items.map((it) => <ItemBadge key={`${it.kind}:${it.item}`} it={it} />)}
              </ul>
            )}
            {d.evidence.length > 0 && <p className="mt-1 text-[11px] text-zinc-500">Evidence: {d.evidence.join(" · ")}</p>}
          </li>
        ))}
      </ul>
      {detail.history.length > 1 && (
        <details className="text-xs text-zinc-600">
          <summary className="cursor-pointer font-medium text-zinc-700">Evaluation history ({detail.history.length})</summary>
          <ul className="mt-1 space-y-0.5 tabular-nums">
            {detail.history.map((h) => (
              <li key={h.id}>
                {new Date(h.createdAt).toLocaleDateString("en-IN")}: {h.total} ({h.tier}), rubric v{h.rubricVersion}
              </li>
            ))}
          </ul>
        </details>
      )}

      <div className="rounded-lg border border-zinc-200 bg-white p-2.5">
        <p className="text-xs font-medium text-zinc-800">Recruiter override</p>
        {detail.match.overrideReason ? (
          <p className="mt-1 text-xs text-zinc-700">
            Set to <b>{detail.match.overrideScore ?? "—"}</b> {detail.match.overrideTier ? `(${detail.match.overrideTier})` : ""} because: {detail.match.overrideReason}. The AI score ({detail.match.aiScore ?? "n/a"}) is kept.{" "}
            {canEdit && (
              <button type="button" className="font-medium text-accent hover:underline" onClick={() => void clear()} disabled={busy}>
                Remove override
              </button>
            )}
          </p>
        ) : canEdit ? (
          <div className="mt-1.5 grid gap-1.5 sm:grid-cols-[80px_130px_1fr_auto]">
            <input className={inputClass} inputMode="numeric" placeholder="Score" value={score} onChange={(e) => setScore(e.target.value.replace(/\D/g, "").slice(0, 3))} aria-label="Override score" />
            <select className={inputClass} value={tier} onChange={(e) => setTier(e.target.value)} aria-label="Override tier">
              <option value="">Tier (optional)</option>
              <option value="strong">Strong</option>
              <option value="potential">Potential</option>
              <option value="weak">Weak</option>
            </select>
            <input className={inputClass} placeholder="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Override reason" />
            <Button size="sm" variant="primary" disabled={reason.trim().length < 3 || (!score && !tier)} loading={busy} onClick={() => void override()}>
              Override
            </Button>
          </div>
        ) : (
          <p className="mt-1 text-xs text-zinc-500">No override.</p>
        )}
      </div>
      {error && <Notice>{error}</Notice>}
    </div>
  );
}
