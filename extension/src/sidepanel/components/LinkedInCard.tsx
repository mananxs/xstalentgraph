import { useCallback, useEffect, useState } from "react";
import { K, type ActiveJob } from "../../shared/types";
import { call, useSettings, useStorage } from "../lib";

interface Queue {
  job: { id: string; title: string } | null;
  top: Array<{ linkedinId: string; linkedinUrl: string; name: string | null; headline: string | null; score: number | null; tier: string | null }>;
  enrichedCount: number;
  total: number;
  capturedToday: number;
  cap: number;
}

/**
 * LinkedIn: the job's TOP candidates that still need their full profile. You open them one at a time (the extension never opens or clicks
 * anything by itself); once a profile has loaded, this extension reads the page you have open and sends it to XS-Hunt, which scores the
 * candidate again with the full evidence. A daily safety limit keeps the browser's LinkedIn use human.
 */
export default function LinkedInCard() {
  const job = useStorage<ActiveJob>("local", K.activeJob);
  const captured = useStorage<Record<string, { at: number }>>("local", "linkedin.captured");
  const [settings, setSettings] = useSettings();
  const [q, setQ] = useState<Queue | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(
    (refresh = false) => {
      call<Queue>({ type: "LINKEDIN_QUEUE", refresh })
        .then((r) => {
          setQ(r);
          setError("");
        })
        .catch((e: Error) => setError(e.message));
    },
    [],
  );
  useEffect(() => {
    load(true);
    const t = setInterval(() => load(false), 30_000);
    return () => clearInterval(t);
  }, [load, job?.id, captured]);

  const open = (url: string) => void chrome.tabs.create({ url, active: true });
  const next = q?.top.find((t) => !captured?.[t.linkedinId]);

  return (
    <section className="space-y-1.5 rounded-xl border border-sky-200 bg-sky-50 p-3 text-[12px] text-sky-950" aria-label="LinkedIn capture">
      <div className="flex items-center justify-between">
        <b>LinkedIn · top profiles</b>
        <button className="text-[11px] underline" onClick={() => load(true)}>
          Refresh
        </button>
      </div>
      {!job && <p>Pick a job first (or upload a JD in XS-Hunt). The list is that job&apos;s best LinkedIn candidates.</p>}
      {error && <p className="text-rose-700">{error}</p>}
      {job && q && q.top.length === 0 && (
        <p>{q.total === 0 ? "No LinkedIn candidates for this job yet. Run a LinkedIn search from the job page in XS-Hunt." : `All ${q.total} LinkedIn candidates are already captured or none are waiting.`}</p>
      )}
      {q && q.top.length > 0 && (
        <>
          <p>
            Open the best {q.top.length} one by one. {q.enrichedCount} of {q.total} already have their full profile. Captured today: <b>{q.capturedToday}/{q.cap}</b>.
          </p>
          <ul className="space-y-1">
            {q.top.map((t) => (
              <li key={t.linkedinId} className="flex items-center gap-2 rounded-lg bg-white/70 px-2 py-1">
                <span className="w-7 shrink-0 text-center font-bold tabular-nums">{t.score ?? "–"}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{t.name ?? t.linkedinId}</span>
                  <span className="block truncate text-[11px] text-sky-800">{t.headline ?? ""}</span>
                </span>
                {captured?.[t.linkedinId] ? <span className="text-emerald-700">Captured ✓</span> : <button className="rounded-md bg-sky-700 px-2 py-0.5 text-white" onClick={() => open(t.linkedinUrl)}>Open</button>}
              </li>
            ))}
          </ul>
          {next && (
            <button className="w-full rounded-lg bg-sky-700 py-1.5 font-semibold text-white disabled:opacity-50" disabled={q.capturedToday >= q.cap} onClick={() => open(next.linkedinUrl)}>
              Open next profile
            </button>
          )}
        </>
      )}
      <label className="flex items-start gap-1.5">
        <input type="checkbox" className="mt-0.5" checked={settings.linkedinAuto} onChange={(e) => setSettings({ linkedinAuto: e.target.checked })} />
        <span>Capture a top profile automatically when I open it <span className="opacity-70">(otherwise press the button on the page)</span></span>
      </label>
      <p className="opacity-80">Reads only the profile page you have open, in your own browser. It never navigates, clicks or logs in by itself.</p>
    </section>
  );
}
