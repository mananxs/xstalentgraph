import { K, type ActiveJob } from "../../shared/types";
import type { AgentStatus } from "../../background/agent";
import { call, useStorage } from "../lib";
import AgentStatusCard from "./AgentStatusCard";

const SHINE_HOME = "https://recruiter.shine.com/";
const SHINE_FORM = "https://recruiter.shine.com/advancedsearch/";

/** The Shine side of the panel: its own session state, the job, and the live run. Shine is driven from the job page in XS-Hunt; nothing here touches Resdex. */
export default function ShineMode({ activeJob }: { activeJob: ActiveJob | null | undefined }) {
  const status = useStorage<AgentStatus>("local", "agent.status");
  const run = status?.run && status.run.site === "shine" ? status.run : null;
  const open = async () => {
    const tabs = await chrome.tabs.query({ url: `${SHINE_HOME}*` }).catch(() => []);
    const t = tabs[0];
    if (t?.id) {
      await chrome.tabs.update(t.id, { active: true }).catch(() => {});
      if (t.windowId) await chrome.windows.update(t.windowId, { focused: true }).catch(() => {});
    } else await chrome.tabs.create({ url: SHINE_FORM });
  };
  return (
    <>
      <AgentStatusCard site="shine" />
      <section className="space-y-2 rounded-xl border border-orange-200 bg-white p-3 text-[12px]">
        <b className="block text-sm text-orange-800">Shine Recruiter</b>
        <p>{activeJob ? <>Job: <b>{activeJob.title}</b></> : "No job yet. Open a job in XS-Hunt and it appears here by itself."}</p>
        <ol className="list-decimal space-y-1 pl-4 text-slate-700">
          <li>Be signed in to Shine Recruiter in this browser.</li>
          <li>In XS-Hunt, open the job, choose <b>Shine</b> and press <b>Start automatic sourcing</b>.</li>
          <li>XS-Hunt fills Shine&apos;s search from the job, reads the cards page by page and ranks them live. It pauses by itself if you are signed out.</li>
        </ol>
        {run && (
          <p className="rounded-md bg-orange-50 p-2">
            Shine run <b>{run.state}</b>: page {run.page}, {run.pagesDone} read, {run.captured} candidates sent (limit {run.limits.maxPages} pages / {run.limits.maxCandidates}).
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button className="rounded-md bg-orange-600 px-2.5 py-1 font-medium text-white hover:bg-orange-700" onClick={() => void open()}>Open Shine Recruiter</button>
          <button className="rounded-md bg-slate-200 px-2.5 py-1 font-medium text-slate-800" onClick={() => void call({ type: "AGENT_TICK" }).catch(() => {})}>Check session</button>
        </div>
        <p className="text-slate-500">Only career details are read. Phone numbers are never read or stored, profiles are not opened and resumes are not downloaded, so this uses your Shine searches and not your profile views.</p>
      </section>
    </>
  );
}
