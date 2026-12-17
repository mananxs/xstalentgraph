/**
 * Blends the standard evaluation with the LinkedIn analysis for a FULL profile. The standard evaluation (rubric + AI) judges the text; the analyzer
 * judges how the career is built (skills proven in roles, relevant years, level, place and work mode per role). Half and half: neither alone is
 * trusted to rank LinkedIn people. A thin profile (no work history) is NOT blended: it keeps its provisional score and is flagged.
 */
import { NEEDS_INFO_BELOW, POTENTIAL_AT, PROVISIONAL_BELOW, STRONG_AT, type EvaluationResult } from "@/server/hunt/evaluate";
import type { LinkedInAnalysis } from "./analyzer";

export const LINKEDIN_SHARE = 0.5;

export function blendLinkedIn(result: EvaluationResult, analysis: LinkedInAnalysis): { result: EvaluationResult; blended: boolean } {
  if (analysis.thin) return { result, blended: false };
  const total = Math.max(0, Math.min(100, Math.round((1 - LINKEDIN_SHARE) * result.total + LINKEDIN_SHARE * analysis.score)));
  const band = total >= STRONG_AT ? "strong" : total >= POTENTIAL_AT ? "potential" : "weak";
  const tier = result.evidenceCoverage < NEEDS_INFO_BELOW ? "needs_info" : result.evidenceCoverage < PROVISIONAL_BELOW ? "provisional" : band;
  const strengths = [...analysis.strengths, ...result.strengths.filter((s) => !analysis.strengths.includes(s))].slice(0, 6);
  const concerns = [...analysis.concerns, ...result.concerns.filter((s) => !analysis.concerns.includes(s))].slice(0, 6);
  return { result: { ...result, total, band, tier, strengths, concerns }, blended: true };
}
