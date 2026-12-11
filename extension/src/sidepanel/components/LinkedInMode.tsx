import { useCallback, useEffect, useState } from "react";
import { K, type ActiveJob, type JobSummary } from "../../shared/types";
import { normalizeLocation } from "../../shared/locations";
import { call, useStorage } from "../lib";
import { toActive } from "../searchParams";
import LinkedInCard from "./LinkedInCard";

/** Interns, trainees, freshers: their profiles say "Student" / "Intern" / "Aspiring ...", never a senior title. */
export const isEntryLevelJob = (job: ActiveJob): boolean => /\b(intern(?:ship)?s?|trainee|fresher|freshers|graduate|entry[- ]level|apprentice|campus)\b/i.test(job.title ?? "");
const ENTRY_WORDS = '("Intern" OR "Internship" OR "Trainee" OR "Student" OR "Fresher" OR "Aspiring" OR "Graduate")';
const ENTRY_NOT = "-senior -lead -manager -director -head -principal -architect";
/** The job's role words without the level word ("Data Science Intern" -> "Data Science"). */
const roleWords = (title: string) => title.replace(/\(.*?\)/g, " ").replace(/\b(intern(?:ship)?s?|trainee|fresher|freshers|graduate|entry[- ]level|apprentice|campus|senior|junior|lead|sr\.?|jr\.?)\b/gi, " ").replace(/\s+/g, " ").trim();

/** "Product 360" "Master Data Management" Riyadh: the job's own words, as a LinkedIn people-search. */
export function linkedinSearchUrl(job: ActiveJob): string {
  const entry = isEntryLevelJob(job);
  const skills = (job.mustHaveSkills?.length ? job.mustHaveSkills : job.coreKeywords ?? []).slice(0, entry ? 2 : 3).map((s) => `"${s.replace(/\s*\(.*?\)\s*/g, " ").trim()}"`);
  const where = job.locations?.[0] ?? "";
  // An intern search needs the level in it: the role words, then intern OR student OR fresher ..., and no senior people.
  const role = entry ? roleWords(job.title ?? "") : "";
  const keywords = entry
    ? [role ? `"${role}"` : "", ...skills, '(Intern OR Student OR Trainee OR Fresher OR Aspiring OR Graduate)', where, "NOT senior NOT manager NOT lead NOT director"].filter(Boolean).join(" ")
    : [...skills, where].filter(Boolean).join(" ");
  return `https://www.linkedin.com/search/results/people/?${new URLSearchParams({ keywords, origin: "GLOBAL_SEARCH_HEADER" })}`;
}

const plainSkill = (s: string) => s.replace(/\s*\(.*?\)\s*/g, " ").replace(/\s+/g, " ").trim();

/** Free X-ray searches for the job: one skill, then pairs of skills, each limited to the job's places. Run in the recruiter's own browser. */
export function xrayQueries(job: ActiveJob): string[] {
  const skills = (job.mustHaveSkills?.length ? job.mustHaveSkills : job.coreKeywords ?? []).map(plainSkill).filter(Boolean).slice(0, 5);
  const place = job.locations?.[0] ?? "";
  const n = normalizeLocation(place);
  const names = n.kind === "remote" ? [] : n.terms.length ? n.terms : place ? [place] : [];
  const where = names.length ? ` (${names.map((n) => `"${n}"`).join(" OR ")})` : "";
  const entry = isEntryLevelJob(job);
  const q = (...terms: string[]) => `site:linkedin.com/in ${terms.map((t) => `"${t}"`).join(" ")}${entry ? ` ${ENTRY_WORDS}` : ""}${where}${entry ? ` ${ENTRY_NOT}` : ""}`;
  const out: string[] = [];
  for (let i = 0; i < Math.min(skills.length, 3); i++) for (let j = i + 1; j < Math.min(skills.length, 4); j++) out.push(q(skills[i]!, skills[j]!));
  skills.forEach((sk) => out.push(q(sk)));
  if (job.title) out.push(q(plainSkill(entry ? roleWords(job.title) || job.title : job.title)));
  return [...new Set(out)].slice(0, 8);
}
const googleUrl = (q: string) => `https://www.google.com/search?${new URLSearchParams({ q, num: "50" })}`;
const bingUrl = (q: string) => `https://www.bing.com/search?${new URLSearchParams({ q, count: "50" })}`;

type PageKind = "search" | "profile" | "serp" | "other" | "none";
const pageKindOf = (url: string): PageKind =>
  /^https:\/\/(www\.)?(google\.[a-z.]+\/search|bing\.com\/search|duckduckgo\.com\/)/.test(url) ? "serp"
  : !/^https:\/\/(www\.)?linkedin\.com\//.test(url) ? "none" : /\/search\/results\/people/.test(url) ? "search" : /\/in\/[^/]+/.test(url) ? "profile" : "other";

/** The LinkedIn side of the panel: pick the job, open the search, send what you see, capture the best profiles in full. */
export default function LinkedInMode({ activeJob, tabId, url }: { activeJob?: ActiveJob; tabId: number | null; url: string }) {
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const kind = pageKindOf(url);
  const progress = useStorage<{ done: number; total: number; active: boolean; at: number }>("local", "linkedin.progress");
  const sending = Boolean(progress?.active && Date.now() - progress.at < 5 * 60_000);

  const load = useCallback(async () => {
    try {
      const list = await call<JobSummary[]>({ type: "GET_JOBS" });
      setJobs(list);
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const pick = (id: string) => {
    const j = jobs.find((x) => x.id === id);
    if (j) void chrome.storage.local.set({ [K.activeJob]: toActive(j) });
  };

  async function ask(type: "XS_LI_SEND_CARDS" | "XS_LI_CAPTURE_PROFILE" | "XS_SERP_SEND") {
    if (tabId === null) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = (await chrome.tabs.sendMessage(tabId, { type })) as { ok: boolean; error?: string; count?: number; saved?: number } | undefined;
      if (!r) throw new Error("no answer");
      setMsg(r.ok ? { ok: true, text: type === "XS_SERP_SEND" ? `Sent ${r.saved ?? r.count} of ${r.count} LinkedIn profiles from this page to your job. Check the job page in XS-Hunt.` : type === "XS_LI_SEND_CARDS" ? `Sent ${r.count} people to your job. Check the job page in XS-Hunt.` : "Profile captured. It is scored again with the full detail." } : { ok: false, text: r.error ?? "Failed" });
    } catch {
      setMsg({ ok: false, text: "This tab has not loaded the extension yet. Reload the page (F5) and try again." });
    } finally {
      setBusy(false);
    }
  }

  const step = "flex gap-2";
  const num = "mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-sky-700 text-[11px] font-bold text-white";
  return (
    <div className="space-y-3">
      <section className="space-y-2 rounded-xl border border-sky-200 bg-white p-3 text-[12px]">
        <div className={step}><span className={num}>1</span><div className="min-w-0 flex-1"><b>Choose the job</b>
          <select className="mt-1 w-full rounded-md border border-slate-300 bg-white p-1.5" value={activeJob?.id ?? ""} onChange={(e) => pick(e.target.value)}>
            <option value="" disabled>Select a job…</option>
            {jobs.map((j) => <option key={j.id} value={j.id}>{j.title}</option>)}
          </select>
          {error && <p className="mt-1 text-rose-700">{error}</p>}
          {!error && jobs.length === 0 && <p className="mt-1 text-slate-600">No jobs yet. Create one in XS-Hunt first.</p>}
        </div></div>

        <div className={step}><span className={num}>2</span><div className="min-w-0 flex-1"><b>Search LinkedIn</b>
          <p className="text-slate-600">Opens a people search built from the job&apos;s skills and location. Adjust it on LinkedIn if you like.</p>
          <button disabled={!activeJob} className="mt-1 w-full rounded-lg bg-sky-700 py-1.5 font-semibold text-white disabled:opacity-40" onClick={() => activeJob && void chrome.tabs.create({ url: linkedinSearchUrl(activeJob), active: true })}>
            Open LinkedIn search
          </button>
        </div></div>

        <div className={step}><span className={num}>3</span><div className="min-w-0 flex-1"><b>Send what you see</b>
          {kind === "search" ? (
            <button disabled={busy || sending || !activeJob} className="mt-1 w-full rounded-lg bg-indigo-600 py-1.5 font-semibold text-white disabled:opacity-40" onClick={() => void ask("XS_LI_SEND_CARDS")}>
              Send the people on this page to the job
            </button>
          ) : kind === "profile" ? (
            <button disabled={busy || sending || !activeJob} className="mt-1 w-full rounded-lg bg-indigo-600 py-1.5 font-semibold text-white disabled:opacity-40" onClick={() => void ask("XS_LI_CAPTURE_PROFILE")}>
              Capture this profile in full
            </button>
          ) : kind === "serp" ? (
            <button disabled={busy || sending || !activeJob} className="mt-1 w-full rounded-lg bg-indigo-600 py-1.5 font-semibold text-white disabled:opacity-40" onClick={() => void ask("XS_SERP_SEND")}>
              Send the LinkedIn profiles on this search page
            </button>
          ) : (
            <p className="text-slate-600">{kind === "none" ? "Switch to the LinkedIn or search-results tab" : "Open a people search or a profile on LinkedIn"} and the button appears here.</p>
          )}
          {sending && progress && (
            <div className="mt-1" role="status" aria-live="polite">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200"><div className="h-full rounded-full bg-indigo-600 transition-[width]" style={{ width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }} /></div>
              <p className="mt-0.5 text-slate-600">Saving and scoring… {progress.done} of {progress.total}</p>
            </div>
          )}
          {msg && <p className={`mt-1 ${msg.ok ? "text-emerald-700" : "text-rose-700"}`}>{msg.text}</p>}
          <p className="mt-1 text-slate-500">You scroll and open pages yourself; the extension only reads the page you have open. Send each results page, then open the best profiles to capture them in full.</p>
        </div></div>
      </section>
      <section className="space-y-1.5 rounded-xl border border-violet-200 bg-violet-50 p-3 text-[12px] text-violet-950">
        <b>More candidates: free X-ray searches</b>
        <p>Google and Bing list public LinkedIn profiles for any country. Open a search, press <i>Send the LinkedIn profiles on this search page</i> (step 3), then go to the next results page and repeat. Different searches find different people.</p>
        {!activeJob && <p className="opacity-80">Pick a job to see its searches.</p>}
        <ul className="space-y-1">
          {(activeJob ? xrayQueries(activeJob) : []).map((q) => (
            <li key={q} className="rounded-lg bg-white/70 p-1.5">
              <code className="block break-words text-[11px]">{q.replace("site:linkedin.com/in ", "")}</code>
              <span className="mt-1 flex gap-1">
                <button className="rounded-md bg-violet-700 px-2 py-0.5 text-white" onClick={() => void chrome.tabs.create({ url: googleUrl(q), active: true })}>Google</button>
                <button className="rounded-md bg-violet-700 px-2 py-0.5 text-white" onClick={() => void chrome.tabs.create({ url: bingUrl(q), active: true })}>Bing</button>
              </span>
            </li>
          ))}
        </ul>
      </section>
      <LinkedInCard />
    </div>
  );
}
