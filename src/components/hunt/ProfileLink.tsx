"use client";

import { ExternalLink, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toMessage } from "@/lib/api";
import { hunt, type ProfileLinkReply } from "@/lib/hunt";
import { Modal } from "../Modal";
import { Button, inputClass, Notice } from "./ui";

type Link = { source: string; url: string; state?: "ok" | "stale" | "expired" };

const cls = (primary: boolean) => `inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${primary ? "border-transparent bg-accent text-white hover:bg-accent-strong" : "border-zinc-200 bg-white text-zinc-900 hover:bg-zinc-50"}`;

/**
 * One "View Profile" link. Links of other platforms open directly. A Resdex link carries a search session and expires, so when it is stale or was
 * rejected the recruiter gets a recovery dialog instead of a "link unavailable" page. Saved links are never lost: they are only replaced by a verified one.
 */
export function ProfileLink({ link, matchId, label, primary, canEdit, onChanged }: { link: Link; matchId: string; label: string; primary: boolean; canEdit: boolean; onChanged?: () => void }) {
  const [open, setOpen] = useState(false);
  const [href, setHref] = useState(link.url);
  const [state, setState] = useState(link.state ?? "ok");
  useEffect(() => { setHref(link.url); setState(link.state ?? "ok"); }, [link.url, link.state]);

  if ((link.source !== "naukri" && link.source !== "shine") || state === "ok") {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" title={href} className={cls(primary)} >
        <ExternalLink className="size-3.5" aria-hidden="true" /> {label}
      </a>
    );
  }
  return (
    <>
      <button type="button" className={cls(primary)} onClick={() => setOpen(true)} title={`This ${link.source === "shine" ? "Shine" : "Naukri"} link was only valid for the search that found the candidate. Click to refresh it.`}>
        <RefreshCw className="size-3.5" aria-hidden="true" /> {label}
      </button>
      {open && <RecoveryDialog matchId={matchId} link={{ ...link, url: href }} canEdit={canEdit} onClose={() => setOpen(false)} onRecovered={(url) => { setHref(url); setState("ok"); setOpen(false); window.open(url, "_blank", "noopener,noreferrer"); onChanged?.(); }} />}
    </>
  );
}

function RecoveryDialog({ matchId, link, canEdit, onClose, onRecovered }: { matchId: string; link: Link; canEdit: boolean; onClose: () => void; onRecovered: (url: string) => void }) {
  const [info, setInfo] = useState<ProfileLinkReply | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [pasted, setPasted] = useState("");
  const cmd = useRef<string | null>(null);

  useEffect(() => { hunt.profileLink(matchId, { action: "check" }).then(setInfo).catch((e: unknown) => setError(toMessage(e))); }, [matchId]);

  // While the extension looks the person up, poll; a saved replacement ends the wait.
  useEffect(() => {
    if (!waiting) return;
    const started = Date.now();
    const t = setInterval(async () => {
      try {
        const r = await hunt.profileLink(matchId, { action: "status", commandId: cmd.current ?? undefined });
        if (r.state === "ok" && r.url && r.url !== link.url) return onRecovered(r.url);
        if (r.command?.status === "failed" || (r.command?.status === "done" && r.state !== "ok")) {
          setWaiting(false);
          setError(r.command.result?.error ?? "The extension could not find this candidate in Resdex. Use one of the manual options below.");
        } else if (Date.now() - started > 120_000) {
          setWaiting(false);
          setError("The extension did not answer in time. Is the Resdex tab open and signed in?");
        }
      } catch { /* keep waiting */ }
    }, 2500);
    return () => clearInterval(t);
  }, [waiting, matchId, link.url, onRecovered]);

  async function recover() {
    setBusy(true);
    setError(null);
    try {
      const r = await hunt.profileLink(matchId, { action: "recover" });
      cmd.current = r.commandId ?? null;
      setWaiting(true);
    } catch (e) {
      setError(toMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    setBusy(true);
    setError(null);
    try {
      const r = await hunt.profileLink(matchId, { action: "set", url: pasted.trim() });
      if (r.url) onRecovered(r.url);
    } catch (e) {
      setError(toMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const name = info?.name ?? "this candidate";
  const shine = link.source === "shine";
  const site = shine ? "Shine" : "Naukri";
  const connected = !shine && info?.extension?.connected && info.extension.naukri === "signed_in";

  return (
    <Modal open onClose={onClose} title={`Refresh the ${site} profile link`} description={`The saved ${shine ? "Shine" : "Resdex"} link for ${name} was only valid for the search that found them, so it has most likely expired.`} widthClass="max-w-lg">
      <div className="space-y-4 text-sm">
        <p className="text-zinc-700">Nothing is lost: the original link, the candidate and the job stay saved. A new link is saved only after it is checked to be the same person.</p>

        {!shine && <section className="space-y-2 rounded-lg border border-zinc-200 p-3">
          <h3 className="font-medium text-zinc-950">1. Find them again automatically</h3>
          <p className="text-xs text-zinc-600">Your XS-Hunt extension looks the candidate up in Resdex (a search, which normally does not use a view credit) and saves the fresh link after matching name, company and experience.</p>
          {info && !connected && <Notice tone="amber">{info.extension?.connected ? `Naukri is not ready (${(info.extension.naukri ?? "").replace("_", " ")}). Sign in to Resdex first.` : "The extension is not connected. Open Chrome with the extension, or use the manual options."}</Notice>}
          <Button variant="primary" size="sm" disabled={!canEdit || !connected || waiting} loading={busy || waiting} onClick={() => void recover()}>{waiting ? "Looking in Resdex…" : "Find them in Resdex"}</Button>
        </section>}

        <section className="space-y-2 rounded-lg border border-zinc-200 p-3">
          <h3 className="font-medium text-zinc-950">{shine ? "1" : "2"}. Paste a new {shine ? "Shine" : "Resdex"} link</h3>
          <p className="text-xs text-zinc-600">Open the candidate in {shine ? "Shine Recruiter" : "Resdex"} yourself and paste the address here. A link with a different candidate id is refused.</p>
          <div className="flex gap-2">
            <input className={inputClass} value={pasted} onChange={(e) => setPasted(e.target.value)} placeholder={shine ? "https://recruiter.shine.com/…" : "https://resdex.naukri.com/…"} aria-label={`New ${site} link`} />
            <Button size="sm" disabled={!canEdit || !/^https?:/.test(pasted.trim())} loading={busy} onClick={() => void save()}>Save</Button>
          </div>
        </section>

        <section className="space-y-2 rounded-lg border border-zinc-200 p-3">
          <h3 className="font-medium text-zinc-950">{shine ? "2" : "3"}. Search for them yourself</h3>
          <p className="text-xs text-zinc-600">Open {shine ? "Shine Recruiter" : "Resdex"} and search for <b>{info?.name ?? "the candidate"}</b>. Their saved {site} id{(shine ? info?.refs?.candidateId : info?.refs?.resId) ? <> is <code className="rounded bg-zinc-100 px-1">{shine ? info?.refs?.candidateId : info?.refs?.resId}</code></> : " was not captured"}.</p>
          <a className={cls(false)} href={shine ? "https://recruiter.shine.com/" : "https://resdex.naukri.com/"} target="_blank" rel="noopener noreferrer"><ExternalLink className="size-3.5" aria-hidden="true" /> Open {shine ? "Shine Recruiter" : "Resdex"}</a>
        </section>

        {error && <Notice>{error}</Notice>}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500">
          <span>Want to try the saved link anyway? <a className="font-medium text-accent hover:underline" href={link.url} target="_blank" rel="noopener noreferrer" onClick={() => { void hunt.profileLink(matchId, { action: "check" }).catch(() => null); }}>Open it</a>. If {site} shows an error page come back here.</span>
          <Button size="sm" onClick={onClose}>Close</Button>
        </div>
      </div>
    </Modal>
  );
}
