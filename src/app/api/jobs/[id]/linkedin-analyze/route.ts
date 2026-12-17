import { NextResponse } from "next/server";
import { z } from "zod";
import { ApiError, handleRoute } from "@/server/api/http";
import { requireJobAccess } from "@/server/api/guards";
import { requireWriter } from "@/server/auth";
import { applyEnrichment, EnrichmentError } from "@/server/enrichment/linkedinEnrichment";
import { analyzeLinkedInProfile } from "@/server/linkedin/analyzer";
import { analyzerJobOf } from "@/server/linkedin/analysis";
import { parseLinkedInText } from "@/server/linkedin/parseText";
import { linkedinIdFromUrl, mapEnrichedProfile } from "@/server/linkedin/profileMapper";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
type Ctx = { params: Promise<{ id: string }> };

const body = z.object({
  /** The person's LinkedIn address (https://www.linkedin.com/in/<name>). The text of a page does not contain it. */
  url: z.string().trim().min(10).max(500),
  /** The profile as text: the page copied (Ctrl+A, Ctrl+C) or the text of LinkedIn's "Save to PDF" file. */
  text: z.string().min(80).max(150_000),
  /** false = analyze only (nothing is saved); default true = save the person to this job and rank them. */
  save: z.boolean().default(true),
});

/**
 * POST /api/jobs/:id/linkedin-analyze - analyzes one LinkedIn profile that does NOT come through the extension: the recruiter pastes the profile's
 * text. The text is read into a structured profile (roles with dates, place and work mode, skills, education), analyzed against this job, and
 * (unless save=false) the person is saved as a LinkedIn candidate of the job and ranked like every other candidate. Contact details found in the
 * text are kept for the recruiter only and never sent to an AI.
 */
export async function POST(request: Request, context: Ctx): Promise<Response> {
  return handleRoute(async () => {
    const recruiter = await requireWriter();
    const { job } = await requireJobAccess((await context.params).id);
    const input = body.parse(await request.json().catch(() => ({})));
    if (!linkedinIdFromUrl(input.url)) throw new ApiError(400, "That is not a LinkedIn profile address. It should look like https://www.linkedin.com/in/their-name");
    const parsed = parseLinkedInText(input.text, input.url);
    const workHistory = parsed.experiences.length;
    const warnings: string[] = [];
    if (workHistory === 0) warnings.push("No work history was found in the pasted text (it needs the Experience section with dates). The ranking is provisional. Open the profile, press Ctrl+A then Ctrl+C, and paste again.");
    if (!parsed.skills.length) warnings.push("No skills section was found.");

    const preview = mapEnrichedProfile(parsed);
    if (!preview) throw new ApiError(400, "The profile text could not be read.");
    if (!input.save) return NextResponse.json({ candidateId: null, parsed: { name: parsed.name, headline: parsed.headline, location: parsed.location, roles: workHistory, skills: parsed.skills.length }, analysis: analyzeLinkedInProfile(analyzerJobOf(job), preview), warnings });

    try {
      const r = await applyEnrichment({ payload: parsed, source: "paste", organizationId: recruiter.organizationId, actorId: recruiter.id, jobs: [job] });
      const score = r.scores[0];
      return NextResponse.json({ candidateId: r.candidateId, parsed: { name: parsed.name, headline: parsed.headline, location: parsed.location, roles: workHistory, skills: parsed.skills.length }, score: score ? { total: score.score, tier: score.tier, engine: score.engine, aiError: score.aiError } : null, analysis: score?.analysis ?? analyzeLinkedInProfile(analyzerJobOf(job), preview), possibleDuplicates: r.possibleDuplicates, warnings });
    } catch (error) {
      if (error instanceof EnrichmentError) throw new ApiError(400, error.message);
      throw error;
    }
  });
}
