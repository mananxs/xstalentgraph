"use client";

import { useCallback, useEffect, useState } from "react";
import { toMessage } from "@/lib/api";
import { hunt, SOURCE_LABEL, type DupGroup } from "@/lib/hunt";
import { Modal } from "../Modal";
import { Badge, Button, Notice } from "./ui";

const DISMISS_KEY = "xshunt:dup-dismissed";
const keyOf = (g: DupGroup) => g.members.map((m) => m.id).sort().join("+");
const readDismissed = (): string[] => { try { return JSON.parse(window.localStorage.getItem(DISMISS_KEY) ?? "[]") as string[]; } catch { return []; } };

/** Finds candidates of this job that look like the same person (any source) and merges them on confirmation. Nothing is merged automatically. */
export function DuplicatesDialog({ jobId, canEdit, onClose, onChanged }: { jobId: string; canEdit: boolean; onClose: () => void; onChanged: () => void }) {
  const [groups, setGroups] = useState<DupGroup[] | null>(null);
  const [keep, setKeep] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<string[]>([]);

  const load = useCallback(async () => {
    try {
      const r = await hunt.duplicates(jobId);
      setGroups(r.groups);
      setKeep((k) => { const next = { ...k }; for (const g of r.groups) next[keyOf(g)] ??= g.members[0]!.id; return next; });
    } catch (e) { setError(toMessage(e)); }
  }, [jobId]);
  useEffect(() => { setDismissed(readDismissed()); void load(); }, [load]);

  const merge = async (g: DupGroup) => {
    const k = keyOf(g);
    const keepId = keep[k] ?? g.members[0]!.id;
    setBusy(k); setError(null);
    try {
      await hunt.mergeDuplicates(jobId, keepId, g.members.filter((m) => m.id !== keepId).map((m) => m.id));
      setInfo("Merged. Sources, links, resumes, scores and history were kept on the candidate you chose.");
      await load();
      onChanged();
    } catch (e) { setError(toMessage(e)); } finally { setBusy(null); }
  };
  const notDup = (g: DupGroup) => { const next = [...dismissed, keyOf(g)]; setDismissed(next); try { window.localStorage.setItem(DISMISS_KEY, JSON.stringify(next)); } catch { /* private mode */ } };
  const fixNames = async () => {
    setBusy("names"); setError(null);
    try { const r = await hunt.fixNames(jobId); setInfo(r.fixed ? `Fixed ${r.fixed} name${r.fixed === 1 ? "" : "s"} that were saved from site banners (like "AI found").` : "No banner names to fix."); await load(); onChanged(); } catch (e) { setError(toMessage(e)); } finally { setBusy(null); }
  };
  const shown = (groups ?? []).filter((g) => !dismissed.includes(keyOf(g)));

  return (
    <Modal open onClose={onClose} title="Possible duplicates" description="The same person can come from Naukri, Shine, LinkedIn or a resume. Check each group and merge the ones that are the same person." widthClass="max-w-3xl">
      <div className="space-y-4 text-sm">
        {error && <Notice>{error}</Notice>}
        {info && <Notice tone="green">{info}</Notice>}
        {groups === null ? <p className="text-zinc-600">Looking…</p> : shown.length === 0 ? <p className="text-zinc-700">No possible duplicates in this job.</p> : shown.map((g) => {
          const k = keyOf(g);
          return (
            <section key={k} className="space-y-2 rounded-lg border border-zinc-200 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2"><Badge tone={g.confidence === "high" ? "red" : "amber"}>{g.confidence === "high" ? "Very likely the same person" : "Possibly the same person"}</Badge><span className="text-xs text-zinc-500">{g.reasons.join(", ")}</span></div>
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => notDup(g)}>Not duplicates</Button>
                  <Button size="sm" variant="primary" disabled={!canEdit} loading={busy === k} onClick={() => void merge(g)}>Merge into the selected one</Button>
                </div>
              </div>
              <ul className="space-y-1">
                {g.members.map((m) => (
                  <li key={m.id}>
                    <label className="flex cursor-pointer items-start gap-2 rounded-md p-2 hover:bg-zinc-50">
                      <input type="radio" className="mt-1 accent-[#4f46e5]" name={`keep-${k}`} checked={(keep[k] ?? g.members[0]!.id) === m.id} onChange={() => setKeep({ ...keep, [k]: m.id })} aria-label={`Keep ${m.name}`} />
                      <span className="min-w-0 flex-1">
                        <b>{m.name}</b> <span className="text-zinc-600">{m.headline ?? ""}</span>
                        <span className="block text-xs text-zinc-500">{[m.experienceYears !== null ? `${m.experienceYears} yrs` : null, m.location, m.score !== null ? `score ${m.score}` : null, m.stage].filter(Boolean).join(" · ")}</span>
                      </span>
                      <span className="flex gap-1">{m.sources.map((s) => <Badge key={s}>{SOURCE_LABEL[s] ?? s}</Badge>)}</span>
                    </label>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-zinc-500">The selected candidate stays. The others are removed after everything they hold (sources, links, resumes, scores, notes, history) is moved onto it.</p>
            </section>
          );
        })}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-3 text-xs text-zinc-500">
          <span>Some candidates were saved with a banner as their name (for example &ldquo;AI found&rdquo;).</span>
          <Button size="sm" disabled={!canEdit} loading={busy === "names"} onClick={() => void fixNames()}>Fix banner names</Button>
        </div>
      </div>
    </Modal>
  );
}
