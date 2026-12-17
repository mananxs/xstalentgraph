"use client";

import type { LinkedInAnalysis } from "@/server/linkedin/analyzer";
import { Badge, ProgressBar } from "./ui";

const MODE_LABEL = { remote: "Remote", hybrid: "Hybrid", onsite: "On-site", unknown: "Not stated" } as const;
const LEVEL_TONE = { strong: "green", used: "indigo", listed: "amber", none: "red" } as const;
const LEVEL_LABEL = { strong: "Proven in roles", used: "Used briefly", listed: "Only listed", none: "No sign" } as const;
const years = (months: number | null) => (months === null ? "?" : `${Math.round((months / 12) * 10) / 10}y`);

/** The complete LinkedIn analysis of one profile against one job: score, the five factors, work mode and location, every role, and skill depth. */
export function LinkedInAnalysisView({ analysis: a, compact = false }: { analysis: LinkedInAnalysis & { blended?: boolean; share?: number }; compact?: boolean }) {
  const wm = a.workMode;
  const locScore = a.dimensions.find((d) => d.key === "location")?.score ?? null;
  return (
    <section className="space-y-3 rounded-lg border border-sky-200 bg-sky-50/50 p-3" aria-label="LinkedIn profile analysis">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-sky-800">LinkedIn profile analysis</p>
        <div className="flex items-center gap-2 text-sm">
          <Badge tone={a.band === "strong" ? "green" : a.band === "potential" ? "indigo" : "amber"}>{a.score}/100</Badge>
          {a.thin ? <Badge tone="amber" title="Only a headline or snippet was available">Provisional</Badge> : <Badge tone="neutral" title="How much of the profile could be read">{Math.round(a.completeness * 100)}% of the profile read</Badge>}
        </div>
      </div>
      <p className="text-sm text-zinc-900">{a.summary}</p>
      {a.blended && <p className="text-[11px] text-zinc-500">This analysis is {a.share ?? 50}% of the candidate&apos;s final score, the standard evaluation the other half.</p>}

      <ul className="grid gap-2 sm:grid-cols-2">
        {a.dimensions.filter((d) => d.status !== "skipped" && d.key !== "location").map((d) => (
          <li key={d.key} className="rounded-lg border border-zinc-200 bg-white p-2.5">
            <div className="flex items-center justify-between gap-2"><span className="text-sm font-medium text-zinc-950">{d.label}</span><span className="text-sm font-semibold tabular-nums">{d.score ?? "–"}</span></div>
            {d.score !== null && <div className="mt-1"><ProgressBar value={d.score} max={100} tone={d.score >= 75 ? "green" : d.score >= 55 ? "indigo" : "amber"} label={d.label} /></div>}
            <p className="mt-1 text-xs text-zinc-600">{d.note}</p>
            {!compact && d.evidence.map((e, i) => <p key={i} className="mt-0.5 text-[11px] text-zinc-500">{e}</p>)}
          </li>
        ))}
      </ul>

      <div className="rounded-lg border border-zinc-200 bg-white p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-medium text-zinc-950">Location and work mode{locScore !== null && <span className="ml-2 font-semibold tabular-nums">{locScore}</span>}</span>
          <Badge tone={wm.verdict === "match" ? "green" : wm.verdict === "partial" ? "amber" : wm.verdict === "mismatch" ? "red" : "neutral"}>{wm.verdict === "match" ? "Fits" : wm.verdict === "partial" ? "Partly fits" : wm.verdict === "mismatch" ? "Does not fit" : "Not known"}</Badge>
        </div>
        <p className="mt-1 text-xs text-zinc-700">{wm.note}</p>
        <p className="mt-1 text-[11px] text-zinc-500">The job: <b>{MODE_LABEL[wm.job.mode]}</b>{wm.job.places.length ? ` in ${wm.job.places.join(" / ")}` : ""} · Now: <b>{MODE_LABEL[wm.current.mode]}</b>{wm.current.location ? ` in ${wm.current.location}` : ""}</p>
        {(wm.history.remote + wm.history.hybrid + wm.history.onsite) > 0 && (
          <p className="mt-0.5 text-[11px] text-zinc-500">Career so far: {(["onsite", "hybrid", "remote"] as const).filter((m) => wm.history[m] > 0).map((m) => `${MODE_LABEL[m]} ${years(wm.history[m])}`).join(" · ")}{wm.history.unknown > 0 ? ` · not stated ${years(wm.history.unknown)}` : ""}</p>
        )}
      </div>

      {a.roles.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-zinc-200 bg-white">
          <table className="w-full min-w-[560px] text-left text-xs">
            <caption className="sr-only">Roles, most recent first</caption>
            <thead className="bg-zinc-50 text-[11px] uppercase tracking-wide text-zinc-500"><tr><th className="px-2 py-1.5">Role</th><th className="px-2 py-1.5">When</th><th className="px-2 py-1.5">Where</th><th className="px-2 py-1.5">Mode</th><th className="px-2 py-1.5 text-right">Close to job</th></tr></thead>
            <tbody>
              {a.roles.slice(0, compact ? 4 : 15).map((r, i) => (
                <tr key={i} className="border-t border-zinc-100 align-top">
                  <td className="px-2 py-1.5"><span className="font-medium text-zinc-900">{r.title || "–"}</span>{r.company && <span className="text-zinc-600"> · {r.company}</span>}{r.skills.length > 0 && <span className="mt-0.5 block text-[11px] text-zinc-500">{r.skills.slice(0, 6).join(", ")}</span>}</td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-zinc-600">{[r.from, r.to].filter(Boolean).join(" – ")}<span className="block text-[11px] text-zinc-400">{years(r.months)}</span></td>
                  <td className="px-2 py-1.5 text-zinc-600">{r.location || "–"}</td>
                  <td className="px-2 py-1.5"><Badge tone={r.workMode === "unknown" ? "neutral" : "indigo"}>{MODE_LABEL[r.workMode]}</Badge></td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{r.relevance}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {a.skills.length > 0 && (
        <div className="flex flex-wrap gap-1.5" aria-label="Skill evidence">
          {a.skills.map((s) => <Badge key={s.skill} tone={LEVEL_TONE[s.level]} title={`${LEVEL_LABEL[s.level]}${s.months ? ` · ${years(s.months)} in roles` : ""}${s.lastUsed ? ` · last used ${s.lastUsed}` : ""}${s.must ? " · required" : " · nice to have"}`}>{s.skill}{s.must ? " *" : ""}: {LEVEL_LABEL[s.level]}</Badge>)}
        </div>
      )}
      {(a.strengths.length > 0 || a.concerns.length > 0) && (
        <div className="grid gap-2 text-xs sm:grid-cols-2">
          {a.strengths.length > 0 && <div><p className="font-semibold text-emerald-800">Strengths</p><ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-zinc-700">{a.strengths.map((s, i) => <li key={i}>{s}</li>)}</ul></div>}
          {a.concerns.length > 0 && <div><p className="font-semibold text-amber-800">Concerns</p><ul className="mt-0.5 list-disc space-y-0.5 pl-4 text-zinc-700">{a.concerns.map((s, i) => <li key={i}>{s}</li>)}</ul></div>}
        </div>
      )}
    </section>
  );
}
