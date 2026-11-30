import { useEffect, useState } from "react";
import type { AgentStatus } from "../../background/agent";
import { K, type ActiveJob } from "../../shared/types";
import { call, useSettings, useStorage } from "../lib";

const NAUKRI_TEXT: Record<string, string> = {
  signed_in: "Naukri: signed in",
  signed_out: "Naukri: signed out. Sign in to Resdex.",
  captcha: "Naukri: asking for a security check. Solve it yourself, then resume.",
  expired: "Naukri: session expired. Sign in again.",
  no_tab: "Naukri: no Resdex tab open",
  unknown: "Naukri: not checked yet",
};

/** What the extension is doing for XS-Hunt right now. Only facts: the last heartbeat result, the Naukri state it saw, the run it is executing. */
export default function AgentStatusCard() {
  const status = useStorage<AgentStatus>("local", "agent.status");
  const unlock = useStorage<{ at: number; note?: string; usage?: { used: number; cap: number; remaining: number; minScore: number } }>("local", "agent.unlock");
  const diag = useStorage<Array<{ kind: string; status: number; at: number; note: string }>>("local", "agent.gwDiag");
  const job = useStorage<ActiveJob>("local", K.activeJob);
  const [settings, setSettings] = useSettings();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);
  const fresh = !!status?.lastOkAt && now - status.lastOkAt < 60_000;
  const connected = !!status?.connected && fresh;
  const run = status?.run;
  const tone = connected ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-amber-200 bg-amber-50 text-amber-900";

  return (
    <section className={`space-y-1 rounded-xl border p-3 text-[12px] ${tone}`} aria-label="XS-Hunt connection">
      <div className="flex items-center justify-between">
        <b>{connected ? "Connected to XS-Hunt" : status ? "Not connected to XS-Hunt" : "Connecting…"}</b>
        <button className="text-[11px] underline" onClick={() => void call({ type: "AGENT_TICK" }).catch(() => {})}>
          Check now
        </button>
      </div>
      {!connected && status?.error && <p>{status.error}</p>}
      {!connected && status?.lastOkAt && <p>Last contact {Math.round((now - status.lastOkAt) / 1000)}s ago.</p>}
      <p>{NAUKRI_TEXT[status?.naukri ?? "unknown"] ?? NAUKRI_TEXT.unknown}</p>
      <p>{job ? <>Job: <b>{job.title}</b></> : "No job yet. Upload a JD in XS-Hunt and it appears here by itself."}</p>
      <label className="flex items-start gap-1.5">
        <input type="checkbox" className="mt-0.5" checked={settings.autoSend} onChange={(e) => setSettings({ autoSend: e.target.checked })} />
        <span>Send candidates I view in Resdex to this job in XS-Hunt automatically <span className="opacity-70">(no AI is used for sending)</span></span>
      </label>
      {run && run.state !== "idle" && (
        <p>
          Sourcing <b>{run.state}</b>: {run.pagesDone} page{run.pagesDone === 1 ? "" : "s"} read, {run.captured} candidates sent (limit {run.limits.maxPages} pages / {run.limits.maxCandidates} candidates).
        </p>
      )}
      <label className="flex items-start gap-1.5">
        <input type="checkbox" className="mt-0.5" checked={settings.autoOpen} onChange={(e) => setSettings({ autoOpen: e.target.checked })} />
        <span>
          Open the profile and download the CV of top matches <span className="opacity-70">(score above {unlock?.usage?.minScore ?? 63}%, once per candidate per job; each may use a Naukri view credit)</span>
        </span>
      </label>
      {settings.autoOpen && (
        <p className="opacity-90">
          {unlock?.usage ? <>Opened today: <b>{unlock.usage.used}/{unlock.usage.cap}</b>. </> : null}
          {unlock?.note ?? "Waiting for a signed-in Resdex session and a job."}
        </p>
      )}
      <label className="flex items-start gap-1.5">
        <input type="checkbox" className="mt-0.5" checked={settings.similarExpand} onChange={(e) => setSettings({ similarExpand: e.target.checked })} />
        <span>Also add profiles similar to the best candidates <span className="opacity-70">(experimental; uses Naukri&apos;s own similar-profiles call, at most every 30 minutes)</span></span>
      </label>
      {status?.note && <p className="opacity-80">Last action: {status.note}</p>}
      {diag && diag.length > 0 && (
        <details className="opacity-80">
          <summary className="cursor-pointer">Direct Naukri calls (diagnostics)</summary>
          <ul className="mt-1 space-y-0.5 font-mono text-[10px]">
            {diag.slice(0, 6).map((d, i) => <li key={i}>{new Date(d.at).toLocaleTimeString()} {d.kind} → {d.status || "no answer"} {d.note}</li>)}
          </ul>
        </details>
      )}
      <p className="opacity-80">Start, pause and stop sourcing from the job page in XS-Hunt. Opening profiles is capped per day by the platform (AUTO_OPEN_DAILY_CAP).</p>
    </section>
  );
}
