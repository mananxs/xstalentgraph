/** What the recruiter sees for one "Get profile & resume" request. Pure, so the wording and the stuck-request rule are tested. */
export interface RetrievalReq {
  id: string;
  candidateId: string;
  status: string;
  reason: string | null;
  updatedAt: string;
}

export type RetrievalTone = "indigo" | "green" | "amber" | "red";
export interface RetrievalView {
  tone: RetrievalTone;
  label: string;
  detail: string | null;
  inProgress: boolean;
}

/** A request the extension never answered is shown as such after this long (the extension answers within a minute or two). */
export const STUCK_AFTER_MS = 3 * 60_000;

export function describeRetrieval(req: RetrievalReq, now: number = Date.now()): RetrievalView {
  switch (req.status) {
    case "pending": {
      const waited = now - new Date(req.updatedAt).getTime();
      return waited > STUCK_AFTER_MS
        ? { tone: "amber", label: "No answer from the extension yet", detail: "Check that the XS-Hunt extension is connected and a signed-in Resdex tab is open, then request it again.", inProgress: false }
        : { tone: "indigo", label: "Retrieval in progress", detail: "Your extension is opening the profile. This tab may switch for a moment.", inProgress: true };
    }
    case "done":
      return { tone: "green", label: "Profile and resume saved", detail: null, inProgress: false };
    case "partial":
      return { tone: "amber", label: "Partly retrieved", detail: req.reason, inProgress: false };
    case "unavailable":
      return { tone: "amber", label: "Not retrieved", detail: req.reason, inProgress: false };
    default:
      return { tone: "red", label: "Retrieval failed", detail: req.reason, inProgress: false };
  }
}

/** Latest request per candidate (the API lists newest first). */
export function latestByCandidate(requests: RetrievalReq[]): Record<string, RetrievalReq> {
  const out: Record<string, RetrievalReq> = {};
  for (const r of requests) if (!out[r.candidateId]) out[r.candidateId] = r;
  return out;
}
