"use client";

import { useState, type ReactNode } from "react";
import { useRole } from "@/hooks/useRole";
import { CandidateDrawer } from "./CandidateDrawer";

/** Makes any candidate name / icon open that candidate's card (the same overlay as on the job page), wherever the candidate is listed. */
export function OpenCandidate({ matchId, candidateId, tab = "overview", className, title, ariaLabel, children, onChanged }: { matchId: string; candidateId: string; tab?: "overview" | "resume" | "notes" | "activity"; className?: string; title?: string; ariaLabel?: string; children: ReactNode; onChanged?: () => void }) {
  const [open, setOpen] = useState(false);
  const { canEdit } = useRole();
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={className} title={title ?? "Open the candidate's card"} aria-label={ariaLabel}>{children}</button>
      {open && <CandidateDrawer matchId={matchId} candidateId={candidateId} initialTab={tab} canEdit={canEdit} onClose={() => setOpen(false)} onChanged={() => onChanged?.()} />}
    </>
  );
}
