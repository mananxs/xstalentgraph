"use client";

import { Bookmark, BookmarkCheck, FileText, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toMessage } from "@/lib/api";
import { Requirement } from "./Requirement";
import { hunt, STAGES, STAGE_LABEL, type CandidateRow, type MatchDetail } from "@/lib/hunt";
import { DualScores } from "./DualScores";
import { ProfileLink } from "./ProfileLink";
import { ResumeTab } from "./ResumeTab";
import { WhyMatches } from "./WhyMatches";
import { Avatar, Badge, Button, inputClass, Notice, Skeleton, SourceBadge, TierBadge } from "./ui";

type Tab = "overview" | "notes" | "resume" | "activity";

const EVENT_TEXT: Record<string, string> = { stage: "Stage change", note: "Note added", override: "Score overridden", override_cleared: "Override removed", capture: "Captured from Naukri", evaluation: "Evaluated", rubric: "Rubric changed", rescore: "Re-evaluated", interview: "Interview scheduled", reminder: "Reminder set", resume_view: "Resume viewed", resume_download: "Resume downloaded" };

/** Everything about one candidate for one job, as a centered overlay: the person on the left, the details (overview, resume, notes, activity) on the right. */
export function CandidateDrawer({ matchId, candidateId, row, initialTab = "overview", canEdit, onClose, onChanged }: { matchId: string; candidateId: string; row?: CandidateRow | null; initialTab?: Tab; canEdit: boolean; onClose: () => void; onChanged: () => void }) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [detail, setDetail] = useState<MatchDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [when, setWhen] = useState("");
  const [remind, setRemind] = useState({ at: "", text: "" });
  const [rejecting, setRejecting] = useState(false);

  const load = useCallback(() => {
    hunt.match(matchId).then(setDetail).catch((e: unknown) => setError(toMessage(e)));
  }, [matchId]);
  useEffect(load, [load]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function act(body: Record<string, unknown>, after?: () => void) {
    setBusy(true);
    setError(null);
    try {
      await hunt.act(matchId, body);
      after?.();
      load();
      onChanged();
    } catch (e) {
      setError(toMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const c = detail?.match.candidate;
  const tabs: Array<[Tab, string]> = [["overview", "Overview"], ["resume", "Resume"], ["notes", "Notes & interviews"], ["activity", "Activity"]];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/45 p-2 backdrop-blur-sm sm:p-6" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Candidate details" className="flex max-h-[94vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl lg:h-[88vh] lg:flex-row">
        {/* the person */}
        <aside className="flex shrink-0 flex-col gap-4 overflow-y-auto border-b border-zinc-200 bg-zinc-50 p-5 lg:w-80 lg:border-b-0 lg:border-r">
          <div className="flex items-start gap-3">
            <Avatar name={c?.name ?? null} size={52} />
            <div className="min-w-0 flex-1">
              <h2 className="text-lg font-semibold leading-snug text-zinc-950">{c?.name ?? "Loading…"}</h2>
              <p className="text-sm text-zinc-600">{c?.headline}</p>
            </div>
            <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-zinc-600 hover:bg-zinc-200 lg:hidden"><X className="size-5" aria-hidden="true" /></button>
          </div>
          {detail && <DualScores profile={detail.match.overrideScore ?? detail.match.aiScore} resume={detail.match.resumeScore} size={60} />}
          <div className="flex flex-wrap items-center gap-1.5">
            {c?.sources.map((s) => <SourceBadge key={s} source={s} />)}
            {detail?.evaluation && <TierBadge tier={detail.evaluation.tier} />}
          </div>
          {row && (
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
              {[["Experience", row.experienceYears !== null ? `${row.experienceYears} yrs` : null], ["Location", row.location], ["CTC", row.ctc], ["Notice", row.noticePeriod]].filter(([, v]) => v).map(([k, v]) => (
                <div key={k as string}><dt className="text-zinc-500">{k}</dt><dd className="font-medium text-zinc-900">{v}</dd></div>
              ))}
            </dl>
          )}
          {detail?.requirement && (
            <div className="rounded-lg border border-zinc-200 bg-white p-2.5">
              <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-zinc-500">Requirement</p>
              <p className="text-sm font-medium text-zinc-900">{detail.requirement.jobTitle}</p>
              <div className="mt-1"><Requirement hrName={detail.requirement.hrName} clientName={detail.requirement.clientName} domain={detail.requirement.domain} compact /></div>
            </div>
          )}
          {detail && (
            <div className="space-y-2">
              <label htmlFor="drawer-stage" className="block text-xs font-medium text-zinc-700">Candidate status</label>
              <select id="drawer-stage" disabled={!canEdit || busy} value={detail.match.stage} onChange={(e) => (e.target.value === "rejected" ? setRejecting(true) : void act({ action: "stage", to: e.target.value }))} className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-2 text-sm">
                {STAGES.map((s) => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}
              </select>
              {detail.match.stage === "rejected" && <Badge tone="red">Rejected: {detail.match.rejectionReason}</Badge>}
              {rejecting && detail.match.stage !== "rejected" && canEdit && <RejectForm busy={busy} onReject={(reason) => void act({ action: "stage", to: "rejected", reason }, () => setRejecting(false))} onCancel={() => setRejecting(false)} />}
              {canEdit && detail.match.stage !== "rejected" && (
                <Button className="w-full" onClick={() => void act({ action: "shortlist", value: !detail.match.shortlisted })} disabled={busy}>
                  {detail.match.shortlisted ? <BookmarkCheck className="size-3.5" aria-hidden="true" /> : <Bookmark className="size-3.5" aria-hidden="true" />} {detail.match.shortlisted ? "Shortlisted" : "Shortlist"}
                </Button>
              )}
            </div>
          )}
          {(detail?.links ?? []).length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {detail!.links!.map((l) => (
                <ProfileLink key={l.url} link={l} matchId={matchId} primary canEdit={canEdit} label={`Open on ${l.source === "linkedin" ? "LinkedIn" : l.source === "naukri" ? "Naukri" : l.source === "shine" ? "Shine" : l.source === "github" ? "GitHub" : l.source}`} onChanged={() => load()} />
              ))}
            </div>
          )}
        </aside>

        {/* the details */}
        <section className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex items-center justify-between border-b border-zinc-200 pr-3">
            <nav role="tablist" aria-label="Candidate sections" className="flex gap-1 overflow-x-auto px-3">
              {tabs.map(([id, label]) => (
                <button key={id} role="tab" aria-selected={tab === id} type="button" onClick={() => setTab(id)} className={`-mb-px whitespace-nowrap border-b-2 px-3 py-3 text-sm ${tab === id ? "border-accent font-medium text-accent" : "border-transparent text-zinc-600 hover:text-zinc-950"}`}>
                  {label}
                </button>
              ))}
            </nav>
            <button type="button" onClick={onClose} aria-label="Close" className="hidden rounded-lg p-1.5 text-zinc-600 hover:bg-zinc-100 lg:block"><X className="size-5" aria-hidden="true" /></button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            {error && <div className="mb-3"><Notice>{error}</Notice></div>}
            {!detail && !error && <Skeleton className="h-48" />}

            {detail && tab === "overview" && (
              <WhyMatches matchId={matchId} canEdit={canEdit} onChanged={() => { load(); onChanged(); }} />
            )}

            {detail && tab === "resume" && (
              <ResumeTab candidateId={candidateId} detail={detail} canEdit={canEdit} onChanged={() => { load(); onChanged(); }} />
            )}

          {detail && tab === "notes" && (
            <div className="space-y-5">
              <section>
                <h3 className="mb-1.5 text-sm font-medium text-zinc-950">Notes</h3>
                {canEdit && (
                  <div className="flex gap-2">
                    <input className={inputClass} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note" aria-label="New note" />
                    <Button variant="primary" disabled={!note.trim()} loading={busy} onClick={() => void act({ action: "note", body: note }, () => setNote(""))}>Add</Button>
                  </div>
                )}
                <ul className="mt-2 space-y-1.5">
                  {detail.notes.map((n) => (
                    <li key={n.id} className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-800">
                      {n.body}
                      <span className="mt-0.5 block text-[11px] text-zinc-500">{new Date(n.createdAt).toLocaleString("en-IN")}</span>
                    </li>
                  ))}
                  {detail.notes.length === 0 && <li className="text-sm text-zinc-500">No notes yet.</li>}
                </ul>
              </section>
              <section>
                <h3 className="mb-1.5 text-sm font-medium text-zinc-950">Interviews</h3>
                {canEdit && (
                  <div className="flex gap-2">
                    <input className={inputClass} type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} aria-label="Interview time" />
                    <Button variant="primary" disabled={!when} loading={busy} onClick={() => void act({ action: "interview", scheduledAt: new Date(when).toISOString() }, () => setWhen(""))}>Schedule</Button>
                  </div>
                )}
                <ul className="mt-2 space-y-1.5 text-sm">
                  {detail.interviews.map((i) => <li key={i.id} className="rounded-lg border border-zinc-200 px-3 py-2">{new Date(i.scheduledAt).toLocaleString("en-IN")} · {i.mode}{i.outcome ? ` · ${i.outcome}` : ""}</li>)}
                  {detail.interviews.length === 0 && <li className="text-zinc-500">None scheduled.</li>}
                </ul>
              </section>
              <section>
                <h3 className="mb-1.5 text-sm font-medium text-zinc-950">Reminders</h3>
                {canEdit && (
                  <div className="grid gap-2 sm:grid-cols-[200px_1fr_auto]">
                    <input className={inputClass} type="datetime-local" value={remind.at} onChange={(e) => setRemind({ ...remind, at: e.target.value })} aria-label="Reminder time" />
                    <input className={inputClass} value={remind.text} onChange={(e) => setRemind({ ...remind, text: e.target.value })} placeholder="What to do" aria-label="Reminder text" />
                    <Button variant="primary" disabled={!remind.at || !remind.text.trim()} loading={busy} onClick={() => void act({ action: "reminder", dueAt: new Date(remind.at).toISOString(), text: remind.text }, () => setRemind({ at: "", text: "" }))}>Set</Button>
                  </div>
                )}
                <ul className="mt-2 space-y-1.5 text-sm">
                  {detail.reminders.map((r) => (
                    <li key={r.id} className="flex items-center justify-between rounded-lg border border-zinc-200 px-3 py-2">
                      <span className={r.doneAt ? "text-zinc-400 line-through" : ""}>{new Date(r.dueAt).toLocaleString("en-IN")}: {r.text}</span>
                      {!r.doneAt && canEdit && <button type="button" className="text-xs font-medium text-accent hover:underline" onClick={() => void act({ action: "reminder_done", reminderId: r.id })}>Done</button>}
                    </li>
                  ))}
                  {detail.reminders.length === 0 && <li className="text-zinc-500">No reminders.</li>}
                </ul>
              </section>
            </div>
          )}

          {detail && tab === "activity" && (
            <ol className="space-y-2">
              {detail.events.map((e) => (
                <li key={e.id} className="flex gap-3 text-sm">
                  <FileText className="mt-0.5 size-4 shrink-0 text-zinc-400" aria-hidden="true" />
                  <div>
                    <p className="text-zinc-900">
                      {EVENT_TEXT[e.kind] ?? e.kind}
                      {e.kind === "stage" && `: ${STAGE_LABEL[e.fromStage as keyof typeof STAGE_LABEL] ?? e.fromStage} → ${STAGE_LABEL[e.toStage as keyof typeof STAGE_LABEL] ?? e.toStage}`}
                      {typeof e.data?.reason === "string" && <span className="text-zinc-600"> ({e.data.reason})</span>}
                    </p>
                    <p className="text-[11px] tabular-nums text-zinc-500">{new Date(e.createdAt).toLocaleString("en-IN")}</p>
                  </div>
                </li>
              ))}
              {detail.events.length === 0 && <li className="text-sm text-zinc-500">No activity yet.</li>}
            </ol>
          )}
          </div>
        </section>
      </div>
    </div>
  );
}

export function RejectForm({ busy, onReject, onCancel }: { busy: boolean; onReject: (reason: string) => void; onCancel?: () => void }) {
  const [reason, setReason] = useState("");
  return (
    <section className="rounded-lg border border-rose-200 bg-rose-50 p-3">
      <h3 className="text-sm font-medium text-rose-900">Reject candidate</h3>
      <div className="mt-1.5 flex flex-col gap-2">
        <input className={inputClass} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (required, kept in the history)" aria-label="Rejection reason" />
        <div className="flex justify-end gap-2">
          {onCancel && <Button onClick={onCancel}>Cancel</Button>}
          <Button variant="danger" disabled={reason.trim().length < 3} loading={busy} onClick={() => onReject(reason.trim())}>Reject</Button>
        </div>
      </div>
    </section>
  );
}
