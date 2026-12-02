"use client";

import { LocationAutocomplete } from "@/components/LocationAutocomplete";
import { History } from "lucide-react";
import { useEffect, useState } from "react";
import { toMessage } from "@/lib/api";
import { hunt, type RubricData } from "@/lib/hunt";
import { ChipInput } from "../ChipInput";
import { Badge, Button, Card, inputClass, Notice, Skeleton } from "./ui";

const HELP: Record<string, string> = {
  skills: "Technical skills / core competencies the job asks for, read from the JD. Works for any field.",
  experience: "Years against the requirement, how relevant past roles are to the target titles, and experience in the job's industry or domain.",
  responsibilities: "What this role is responsible for (read from the JD). Candidates are matched on the duties they have already carried out.",
  projects: "Projects and achievements that touch this job's skills, with measurable results. Nothing described counts as no evidence.",
  tools: "Tools, technologies and platforms the job asks for, beyond the core skills.",
  softskills: "A profile can only hint at these, so they are read from what the person did (led a team, presented to clients, worked across functions). With no sign either way the factor counts as neutral, not zero.",
  compensation: "Flag only, never scored. Budget in LPA.",
  availability: "Flag only, never scored. Longest acceptable notice period in days.",
  location: "Flag only, never scored. Cities you can hire in; remote forgives a different city.",
  education: "Degrees and certifications the job asks for. If the job asks for neither, this factor is left out and the others are scaled to fill the score.",
};

/** The standard rubric of a job: seven scored factors with FIXED weights (not editable), three unscored flags, targets read from the JD and correctable, versioned, optional re-scoring. */
export function RubricEditor({ jobId, canEdit, onSaved }: { jobId: string; canEdit: boolean; onSaved: () => void }) {
  const [data, setData] = useState<RubricData | null>(null);
  const [version, setVersion] = useState(0);
  const [versions, setVersions] = useState<Array<{ id: string; version: number; notes: string | null; createdAt: string }>>([]);
  const [notes, setNotes] = useState("");
  const [rescore, setRescore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const load = () => hunt.rubric(jobId).then((r) => { setData(r.rubric); setVersion(r.version); setVersions(r.versions); }).catch((e: unknown) => setError(toMessage(e)));
  useEffect(() => { void load(); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId]);

  const setCfg = (key: string, patch: Record<string, unknown>) => setData((d) => d && { ...d, dimensions: d.dimensions.map((x) => (x.key === key ? { ...x, config: { ...x.config, ...patch } } : x)) });
  const cfg = (key: string) => data?.dimensions.find((d) => d.key === key)?.config ?? {};
  const list = (v: unknown) => (Array.isArray(v) ? (v as string[]) : []);
  const numVal = (v: unknown) => (typeof v === "number" ? String(v) : "");
  const num = (s: string) => (s.trim() === "" || Number.isNaN(Number(s)) ? null : Number(s));

  async function save() {
    if (!data) return;
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      const r = await hunt.saveRubric(jobId, data, notes, rescore);
      setOk(`Saved as version ${r.version}.${r.rescored !== null ? ` ${r.rescored} candidates were re-evaluated.` : " Existing scores keep the version that produced them."}`);
      setNotes("");
      await load();
      onSaved();
    } catch (e) {
      setError(toMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (!data) return error ? <Notice>{error}</Notice> : <Skeleton className="h-64" />;
  const scored = data.dimensions.filter((d) => d.enabled);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-zinc-950">Evaluation rubric <Badge tone="indigo">version {version}</Badge></h2>
          <p className="text-sm text-zinc-600">
            One fixed standard for every job: the weights below cannot be changed by anyone, so every candidate is judged the same way. What each factor looks for is read from this job&apos;s description, and you can correct those targets.
          </p>
        </div>
      </div>

      <Card className="p-4">
        <div className="flex h-3 w-full overflow-hidden rounded-full bg-zinc-100" role="img" aria-label="Score weights">
          {scored.map((d, i) => <div key={d.key} style={{ width: `${d.weight}%`, opacity: 1 - i * 0.1 }} className="bg-[#4f46e5]" title={`${d.label} ${d.weight}%`} />)}
        </div>
        <p className="mt-2 text-xs text-zinc-500">Total {scored.reduce((s, d) => s + d.weight, 0)}%. A field you leave blank is “not applicable”: that factor is left out and its weight is shared proportionally by the others, so a blank field never lowers anyone’s score.</p>
      </Card>

      <ul className="space-y-3">
        {data.dimensions.map((d) => (
          <li key={d.key}>
            <Card className="space-y-2 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-sm font-semibold text-zinc-950">{d.label}</h3>
                {d.enabled ? <Badge tone="indigo">{d.weight}% of score · fixed</Badge> : <Badge>Flag only · not scored</Badge>}
              </div>
              <p className="text-xs text-zinc-500">{HELP[d.key]}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                {d.key === "skills" && (<>
                  <ChipInput label="Core must-haves" values={list(d.config.mustHave)} onChange={(v) => setCfg("skills", { mustHave: v })} placeholder="Add skill" hint="These carry the skills score. A direct equivalent (e.g. BigQuery for Snowflake) still earns most of the credit." />
                  <ChipInput label="Nice-to-have / bonus" values={list(d.config.nice)} onChange={(v) => setCfg("skills", { nice: v })} placeholder="Add skill" hint="Bonus only: they can add points but never lower the score." />
                </>)}
                {d.key === "experience" && (<>
                  <Num label="Minimum years" hint="Leave blank to not require any: it is then not applicable and costs no candidate anything." value={numVal(cfg("experience").minYears)} onChange={(s) => setCfg("experience", { minYears: num(s) })} />
                  <Num label="Maximum years" hint="Blank = no upper limit." value={numVal(cfg("experience").maxYears)} onChange={(s) => setCfg("experience", { maxYears: num(s) })} />
                  <ChipInput label="Target job titles" values={list(d.config.targetTitles)} onChange={(v) => setCfg("experience", { targetTitles: v })} placeholder="Add title" hint="An equivalent title counts (e.g. Staff Data Architect for Lead Data Engineer). Blank = not applicable." />
                  <ChipInput label="Industries / domains (optional)" values={list(d.config.industries)} onChange={(v) => setCfg("experience", { industries: v })} placeholder="Add industry" />
                </>)}
                {d.key === "responsibilities" && <div className="sm:col-span-2"><ChipInput label="Responsibilities of the role" values={list(d.config.responsibilities)} onChange={(v) => setCfg("responsibilities", { responsibilities: v })} placeholder="Add a responsibility" hint="Blank = not applicable." /></div>}
                {d.key === "education" && (<>
                  <ChipInput label="Accepted education" values={list(d.config.required)} onChange={(v) => setCfg("education", { required: v })} placeholder="e.g. B.Tech" />
                  <ChipInput label="Certifications" values={list(d.config.certifications)} onChange={(v) => setCfg("education", { certifications: v })} placeholder="e.g. PMP" />
                </>)}
                {d.key === "tools" && <div className="sm:col-span-2"><ChipInput label="Tools, technologies and platforms" values={list(d.config.tools)} onChange={(v) => setCfg("tools", { tools: v })} placeholder="Add tool" /></div>}
                {d.key === "softskills" && <div className="sm:col-span-2"><ChipInput label="Soft skills the job asks for" values={list(d.config.softSkills)} onChange={(v) => setCfg("softskills", { softSkills: v })} placeholder="leadership, communication, stakeholder management, collaboration" /></div>}
                {d.key === "compensation" && (<>
                  <Num label="Budget minimum (LPA)" hint="Flag only. Blank = no budget check." value={numVal(cfg("compensation").minLpa)} onChange={(s) => setCfg("compensation", { minLpa: num(s) })} />
                  <Num label="Budget maximum (LPA)" value={numVal(cfg("compensation").maxLpa)} onChange={(s) => setCfg("compensation", { maxLpa: num(s) })} />
                </>)}
                {d.key === "availability" && <Num label="Maximum notice period (days)" hint="Flag only. Blank = no limit." value={numVal(cfg("availability").maxNoticeDays)} onChange={(s) => setCfg("availability", { maxNoticeDays: num(s) })} />}
                {d.key === "location" && (<>
                  <LocationAutocomplete label="Locations" values={list(d.config.locations)} onChange={(v) => setCfg("location", { locations: v })} placeholder="Add city" />
                  <label className="flex items-center gap-2 self-end text-sm text-zinc-700"><input type="checkbox" className="accent-[#4f46e5]" disabled={!canEdit} checked={Boolean(d.config.remote)} onChange={(e) => setCfg("location", { remote: e.target.checked })} /> Remote work is allowed</label>
                </>)}
              </div>
            </Card>
          </li>
        ))}
      </ul>

      {canEdit && (
        <Card className="space-y-3 p-4">
          <input className={inputClass} placeholder="What changed? (optional note for the history)" value={notes} onChange={(e) => setNotes(e.target.value)} aria-label="Version note" />
          <label className="flex items-start gap-2 text-sm text-zinc-700"><input type="checkbox" className="mt-0.5 accent-[#4f46e5]" checked={rescore} onChange={(e) => setRescore(e.target.checked)} /> Re-evaluate this job&apos;s existing candidates with the new version. Evaluations made under older versions stay in each candidate&apos;s history.</label>
          {error && <Notice>{error}</Notice>}
          {ok && <Notice tone="green">{ok}</Notice>}
          <Button variant="primary" onClick={() => void save()} loading={busy}>Save as version {version + 1}</Button>
        </Card>
      )}

      <Card className="p-4">
        <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-zinc-950"><History className="size-4" aria-hidden="true" /> Version history</h3>
        <ul className="space-y-1 text-sm">
          {versions.map((v) => <li key={v.id} className="flex justify-between"><span>Version {v.version}{v.notes ? `: ${v.notes}` : ""}</span><span className="tabular-nums text-zinc-500">{new Date(v.createdAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</span></li>)}
        </ul>
      </Card>
    </div>
  );
}

function Num({ label, value, onChange, hint }: { label: string; value: string; onChange: (s: string) => void; hint?: string }) {
  return (
    <label className="block text-xs font-medium text-zinc-700">
      {label}
      <input className={`${inputClass} mt-1`} inputMode="decimal" placeholder="Not set" value={value} onChange={(e) => onChange(e.target.value)} />
      {hint && <span className="mt-1 block text-[11px] font-normal text-zinc-500">{hint}</span>}
    </label>
  );
}
