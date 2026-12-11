/**
 * The candidate status list, in order. Shortlisted -> Screening round -> Profile shared to client -> L1 -> L2 -> Client round, then the exits.
 * "new" and "sourced" are where a candidate starts. Older statuses (contacted, interview_scheduled, interviewed, assessment) were remapped by a
 * migration and are still READ (labels, history) but can no longer be chosen.
 */
export const STAGES = ["new", "sourced", "shortlisted", "screening", "shared_with_client", "l1", "l2", "client_round", "offer", "hired", "rejected"] as const;
export type Stage = (typeof STAGES)[number];
export const LEGACY_STAGES = ["contacted", "interview_scheduled", "interviewed", "assessment"] as const;

export const STAGE_LABEL: Record<Stage | (typeof LEGACY_STAGES)[number], string> = {
  new: "New",
  sourced: "Sourced",
  shortlisted: "Shortlisted",
  screening: "Screening round",
  shared_with_client: "Profile shared to client",
  l1: "L1",
  l2: "L2",
  client_round: "Client round",
  offer: "Offer",
  hired: "Hired",
  rejected: "Rejected",
  contacted: "Contacted",
  interview_scheduled: "Interview Scheduled",
  interviewed: "Interviewed",
  assessment: "Assessment",
};

export const isStage = (value: unknown): value is Stage => typeof value === "string" && (STAGES as readonly string[]).includes(value);

/** A candidate counts as shortlisted from the Shortlisted status up to Hired (not when rejected or still early). Older statuses still count. */
export const SHORTLIST_STAGES: readonly string[] = ["shortlisted", "screening", "shared_with_client", "l1", "l2", "client_round", "offer", "hired", ...LEGACY_STAGES];
export const isShortlistedStage = (stage: string): boolean => SHORTLIST_STAGES.includes(stage);

/** Clearing the L1 round = being moved on to L2 or any later status. Such a candidate goes into the internal database. */
export const CLEARED_L1_STAGES: readonly string[] = ["l2", "client_round", "offer", "hired"];
export const clearedL1 = (stage: string): boolean => CLEARED_L1_STAGES.includes(stage);

export type Tier = "strong" | "potential" | "weak" | "provisional" | "needs_info";
export const TIER_LABEL: Record<Tier, string> = {
  strong: "Strong Match",
  potential: "Potential Match",
  weak: "Weak Match",
  provisional: "Provisional",
  needs_info: "Needs More Info",
};
