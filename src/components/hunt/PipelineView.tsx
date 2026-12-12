"use client";

import { DualScores } from "./DualScores";
import { LayoutList, Kanban } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useJobs } from "@/hooks/useJobs";
import { useRole } from "@/hooks/useRole";
import { toMessage } from "@/lib/api";
import { Requirement } from "./Requirement";
import { hunt, STAGES, STAGE_LABEL, type CandidateRow } from "@/lib/hunt";
import { CandidateDrawer } from "./CandidateDrawer";
import { RejectDialog } from "./Dialogs";
import { Avatar, Badge, Empty, Notice, PageHeader, Skeleton, SourceBadge, TierBadge } from "./ui";

const COL_TONE: Record<string, string> = { hired: "border-t-emerald-500", rejected: "border-t-rose-400", offer: "border-t-indigo-500", l1: "border-t-sky-400", l2: "border-t-sky-500", client_round: "border-t-violet-500" };
/** The board starts at Sourced ("New" candidates are shown there). Short column titles keep ten columns readable in one window. */
const KANBAN_STAGES = STAGES.filter((s) => s !== "new");
const SHORT: Record<string, string> = { sourced: "Sourced", shortlisted: "Shortlisted", screening: "Screening", shared_with_client: "Shared to client", l1: "L1", l2: "L2", client_round: "Client round", offer: "Offer", hired: "Hired", rejected: "Rejected" };
const EDGE = 70;

/** The eleven-stage ATS pipeline of one job: list or drag-and-drop Kanban, with live stage counts. Every move is saved and audited. */
export function PipelineView({ initialJobId, pending }: { initialJobId: string | null; pending: boolean }) {
  const { canEdit } = useRole();
  const { jobs, status } = useJobs();
  const [jobId, setJobId] = useState<string | null>(initialJobId);
  const [view, setView] = useState<"kanban" | "list">("kanban");
  const [rows, setRows] = useState<CandidateRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [open, setOpen] = useState<CandidateRow | null>(null);
  const [reject, setReject] = useState<CandidateRow | null>(null);
  const lists = useRef<Record<string, HTMLUListElement | null>>({});
  const pointer = useRef<{ x: number; y: number; col: string | null }>({ x: 0, y: 0, col: null });

  useEffect(() => { if (!jobId && jobs[0]) setJobId(jobs[0].id); }, [jobs, jobId]);
  const load = useCallback(async () => {
    if (!jobId) return;
    setLoading(true);
    try {
      setRows((await hunt.candidates(jobId, { limit: 300 })).rows);
      setError(null);
    } catch (e) {
      setError(toMessage(e));
    } finally {
      setLoading(false);
    }
  }, [jobId]);
  useEffect(() => { void load(); }, [load]);

  const shown = useMemo(() => (pending ? rows.filter((r) => ["new", "sourced"].includes(r.stage)) : rows), [rows, pending]);
  const byStage = useMemo(() => {
    const m = new Map<string, CandidateRow[]>(KANBAN_STAGES.map((s) => [s, []]));
    for (const r of shown) (m.get(r.stage) ?? m.get("sourced")!).push(r);
    return m;
  }, [shown]);

  // While a card is being dragged, the page (and the column under the pointer) scrolls by itself near its edges, so a long list never has to be scrolled by hand.
  useEffect(() => {
    if (!dragId) return;
    const track = (e: DragEvent) => { pointer.current.x = e.clientX; pointer.current.y = e.clientY; };
    window.addEventListener("dragover", track);
    let raf = 0;
    const step = () => {
      const { y, col } = pointer.current;
      const speed = (d: number) => Math.round(Math.min(1, (EDGE - d) / EDGE) * 22);
      if (y > 0 && y < EDGE) window.scrollBy(0, -speed(y));
      else if (y > window.innerHeight - EDGE) window.scrollBy(0, speed(window.innerHeight - y));
      const list = col ? lists.current[col] : null;
      if (list) {
        const r = list.getBoundingClientRect();
        if (y > r.top && y < r.top + EDGE) list.scrollTop -= speed(y - r.top);
        else if (y < r.bottom && y > r.bottom - EDGE) list.scrollTop += speed(r.bottom - y);
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => { window.removeEventListener("dragover", track); cancelAnimationFrame(raf); };
  }, [dragId]);

  async function move(row: CandidateRow, to: string, reason?: string) {
    if (row.stage === to) return;
    const before = rows;
    setRows((rs) => rs.map((r) => (r.matchId === row.matchId ? { ...r, stage: to, shortlisted: ["shortlisted", "screening", "shared_with_client", "l1", "l2", "client_round", "offer", "hired"].includes(to) } : r))); // optimistic
    try {
      await hunt.act(row.matchId, { action: "stage", to, ...(reason ? { reason } : {}) });
      void load();
    } catch (e) {
      setRows(before);
      setError(toMessage(e));
    }
  }

  return (
    <div className="mx-auto flex max-w-[1600px] flex-col gap-4 px-4 py-6 sm:px-6 lg:px-8">
      <PageHeader
        title="Pipeline"
        subtitle={pending ? "Candidates still waiting for a first decision (New or Sourced, not shortlisted yet)." : "Drag a candidate to a column, or open their card to change the status. Every move is recorded."}
        actions={
          <>
            <select value={jobId ?? ""} onChange={(e) => setJobId(e.target.value)} aria-label="Job" className="h-9 max-w-64 rounded-lg border border-zinc-200 bg-white px-2 text-sm">
              {jobs.map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}
            </select>
            <div role="group" aria-label="View" className="inline-flex rounded-lg border border-zinc-200 bg-white p-0.5">
              {([["kanban", "Kanban", Kanban], ["list", "List", LayoutList]] as const).map(([id, label, Icon]) => (
                <button key={id} type="button" aria-pressed={view === id} onClick={() => setView(id)} className={`flex h-8 items-center gap-1.5 rounded-md px-3 text-sm ${view === id ? "bg-accent text-white" : "text-zinc-600 hover:text-zinc-950"}`}><Icon className="size-3.5" aria-hidden="true" /> {label}</button>
              ))}
            </div>
          </>
        }
      />
      {error && <Notice>{error}</Notice>}
      {status === "ready" && jobs.length === 0 && <Empty title="No jobs yet">Create a job first; its candidates then move through the pipeline here.</Empty>}
      {loading && rows.length === 0 && <Skeleton className="h-64" />}

      {jobId && view === "kanban" && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5 xl:grid-cols-10" role="list" aria-label="Pipeline stages">
          {KANBAN_STAGES.map((s) => {
            const list = byStage.get(s) ?? [];
            const isOver = over === s;
            return (
              <section key={s} role="listitem" aria-label={`${STAGE_LABEL[s]}, ${list.length} candidates`}
                onDragOver={(e) => { if (canEdit) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; pointer.current.col = s; if (over !== s) setOver(s); } }}
                onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((o) => (o === s ? null : o)); }}
                onDrop={(e) => { e.preventDefault(); setOver(null); const row = rows.find((r) => r.matchId === dragId); setDragId(null); if (!row || !canEdit) return; if (s === "rejected") setReject(row); else void move(row, s); }}
                className={`flex min-w-0 flex-col rounded-xl border border-t-4 transition-colors ${COL_TONE[s] ?? "border-t-zinc-300"} ${isOver ? "border-accent bg-accent/10 ring-2 ring-accent/30" : "border-zinc-200 bg-zinc-100/60"}`}>
                <header className="flex items-center justify-between gap-1 px-2 py-1.5" title={STAGE_LABEL[s]}>
                  <h2 className="truncate text-xs font-semibold text-zinc-900">{SHORT[s] ?? STAGE_LABEL[s]}</h2>
                  <span className="rounded-full bg-white px-1.5 text-[11px] font-medium tabular-nums text-zinc-700 ring-1 ring-zinc-200">{list.length}</span>
                </header>
                <ul ref={(el) => { lists.current[s] = el; }} className="flex max-h-[calc(100vh-17rem)] min-h-28 flex-1 flex-col gap-1.5 overflow-y-auto p-1.5">
                  {list.map((r) => (
                    <li key={r.matchId} draggable={canEdit} onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", r.matchId); setDragId(r.matchId); }} onDragEnd={() => { setDragId(null); setOver(null); pointer.current.col = null; }}
                      className={`group rounded-lg border border-zinc-200 bg-white shadow-sm transition hover:border-accent/50 hover:shadow ${canEdit ? "cursor-grab active:cursor-grabbing" : ""} ${dragId === r.matchId ? "opacity-40" : ""}`}>
                      <button type="button" onClick={() => setOpen(r)} className="block w-full p-1.5 text-left" title={`${r.name ?? ""}${r.headline ? ` · ${r.headline}` : ""}${r.clientName ? ` · ${r.clientName}` : ""}`}>
                        <span className="flex items-center gap-1.5">
                          <Avatar name={r.name} src={r.avatarUrl} size={20} />
                          <span className="min-w-0 flex-1 truncate text-xs font-medium text-zinc-950 group-hover:text-accent">{r.name}</span>
                        </span>
                        <span className="mt-1 flex items-center justify-between gap-1">
                          <span className="min-w-0 flex-1 truncate text-[10px] text-zinc-500">{r.headline}</span>
                          <span className={`shrink-0 rounded-md px-1 text-[11px] font-semibold tabular-nums ${r.score === null ? "bg-zinc-100 text-zinc-400" : r.score >= 75 ? "bg-emerald-100 text-emerald-800" : r.score >= 55 ? "bg-indigo-100 text-indigo-800" : "bg-amber-100 text-amber-800"}`} title={`Profile ${r.score ?? "n/a"}${typeof r.resumeScore === "number" ? ` · Resume ${r.resumeScore}` : ""}`}>{r.score ?? "–"}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                  {list.length === 0 && <li className={`rounded-lg border border-dashed px-1 py-4 text-center text-[11px] ${isOver ? "border-accent text-accent" : "border-zinc-300 text-zinc-400"}`}>{isOver ? "Drop here" : "Empty"}</li>}
                </ul>
              </section>
            );
          })}
        </div>
      )}

      {jobId && view === "list" && (
        <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="border-b border-zinc-200 bg-zinc-50 text-xs text-zinc-600"><tr><th className="p-2.5">Candidate</th><th>Source</th><th>Match</th><th>Stage</th><th>Updated</th></tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.matchId} className="border-b border-zinc-100 hover:bg-zinc-50">
                  <td className="p-2.5"><button type="button" onClick={() => setOpen(r)} className="group text-left"><span className="font-medium text-zinc-950 group-hover:text-accent group-hover:underline">{r.name}</span><span className="block text-xs text-zinc-600">{r.headline}</span></button></td>
                  <td>{r.sources.map((x) => <SourceBadge key={x} source={x} size={12} />)}</td>
                  <td><span className="mr-1.5 font-semibold tabular-nums">{r.score ?? "n/a"}</span><TierBadge tier={r.tier} /></td>
                  <td>
                    <label><span className="sr-only">Stage of {r.name}</span>
                      <select disabled={!canEdit} value={r.stage} onChange={(e) => (e.target.value === "rejected" ? setReject(r) : void move(r, e.target.value))} className="h-8 rounded-md border border-zinc-200 bg-white px-1.5 text-sm disabled:opacity-60">{STAGES.map((x) => <option key={x} value={x}>{STAGE_LABEL[x]}</option>)}</select>
                    </label>
                  </td>
                  <td className="text-xs tabular-nums text-zinc-500">{new Date(r.updatedAt).toLocaleDateString("en-IN")}</td>
                </tr>
              ))}
              {shown.length === 0 && <tr><td colSpan={5} className="p-6 text-center text-sm text-zinc-500">No candidates in this job yet.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {open && <CandidateDrawer matchId={open.matchId} candidateId={open.candidateId} row={open} canEdit={canEdit} onClose={() => setOpen(null)} onChanged={() => void load()} />}
      <RejectDialog row={reject} onClose={() => setReject(null)} onConfirm={async (reason) => { if (reject) await move(reject, "rejected", reason); }} />
    </div>
  );
}
