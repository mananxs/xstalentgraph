import { linkState, type LinkState } from "@/server/naukri/profileRefs";
import { jobWhere as jobScope, type Viewer } from "@/server/access";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { SHORTLIST_STAGES, STAGES, TIER_LABEL, type Tier } from "./stages";

/** "Naukri AI" (and any naukri-* label) is an evaluation engine, never a source: it is always shown as plain "naukri". */
export const normalizeSource = (value: string): string => (/^naukri/i.test(value) ? "naukri" : value.toLowerCase());

export interface CandidateRow {
  matchId: string;
  candidateId: string;
  name: string | null;
  headline: string | null;
  experienceYears: number | null;
  location: string | null;
  ctc: string | null;
  noticePeriod: string | null;
  primarySource: string;
  sources: string[];
  avatarUrl: string | null;
  /** The score shown everywhere: the recruiter's override when there is one, otherwise the evaluation. */
  score: number | null;
  /** Resume Match Score: the uploaded resume against the job. Independent of `score` (the profile score); null until a resume was scored. */
  resumeScore: number | null;
  /** What the list is ranked by: a recruiter override, else the resume match, else the profile match. */
  rankScore: number | null;
  rankBasis: "override" | "resume" | "profile" | null;
  rankTier: Tier | null;
  rankTierLabel: string | null;
  resumeTier: string | null;
  aiScore: number | null;
  tier: Tier | null;
  tierLabel: string | null;
  overridden: boolean;
  overrideReason: string | null;
  stage: string;
  shortlisted: boolean;
  rubricVersion: number | null;
  evidenceCoverage: number | null;
  strengths: string[];
  concerns: string[];
  missingInfo: string[];
  matchedSkills: string[];
  missingSkills: string[];
  hasResume: boolean;
  fullProfile: boolean;
  status: string;
  updatedAt: string;
}

export interface CandidateQuery {
  /** Who is asking (see access.ts). */
  viewer: Viewer;
  jobId?: string;
  source?: string;
  stage?: string;
  tier?: string;
  q?: string;
  /** score (default) = RANKED: resume match when a resume is attached, else the profile match (a recruiter override wins); profile = profile match only. */
  sort?: "score" | "profile" | "resume" | "recent" | "name";
  limit?: number;
  offset?: number;
}

/**
 * Every usable profile address of a person, one per source (LinkedIn, Naukri, GitHub, ...), http(s) only. `state` says whether it can be opened
 * directly: a Resdex session link that was last seen long ago is "stale" and one that Resdex rejected is "expired"; those are never opened blindly
 * (the UI offers recovery instead of a "link unavailable" page). Other platforms' links are always "ok".
 */
export function profileLinks(
  c: { primarySource: string; profileUrl: string | null; sourceRecords?: Array<{ source: string; profileUrl: string | null; urlStatus?: string | null; urlCheckedAt?: Date | string | null }> },
  now: number = Date.now(),
): Array<{ source: string; url: string; state: LinkState }> {
  const out: Array<{ source: string; url: string; state: LinkState }> = [];
  const seenSources = new Set<string>();
  const add = (source: string, url: string | null | undefined, rec?: { urlStatus?: string | null; urlCheckedAt?: Date | string | null }) => {
    const u = (url ?? "").trim();
    const src = normalizeSource(source);
    // ONE link per site: the freshest. Older links of the same person on the same site are history, not extra buttons.
    if (!/^https?:\/\//i.test(u) || out.some((x) => x.url === u) || seenSources.has(src)) return;
    out.push({ source: src, url: u, state: linkState({ url: u, urlStatus: rec?.urlStatus ?? null, urlCheckedAt: rec?.urlCheckedAt ?? null }, now) });
    seenSources.add(src);
  };
  // The source record holds the CURRENT link and its check time; the candidate's own link is the older fallback for the same source.
  const recs = c.sourceRecords ?? [];
  const primary = recs.find((r) => normalizeSource(r.source) === normalizeSource(c.primarySource));
  if (primary) add(primary.source, primary.profileUrl, primary);
  add(c.primarySource, c.profileUrl, primary && primary.profileUrl === c.profileUrl ? primary : undefined);
  const fresh = (r: { urlCheckedAt?: Date | string | null }) => (r.urlCheckedAt ? new Date(r.urlCheckedAt).getTime() : 0);
  for (const r of [...recs].sort((a, b) => fresh(b) - fresh(a))) add(r.source, r.profileUrl, r);
  return out;
}

export async function listCandidateRows(query: CandidateQuery): Promise<{ rows: CandidateRow[]; total: number }> {
  const where: Prisma.MatchScoreWhereInput = {
    job: { ...jobScope(query.viewer), ...(query.jobId ? { id: query.jobId } : {}) },
    ...(query.stage ? { stage: query.stage } : {}),
    // the tier shown beside the ranking: override, else the resume's tier, else the profile's
    ...(query.tier ? { OR: [{ overrideTier: query.tier }, { overrideTier: null, resumeTier: query.tier }, { overrideTier: null, resumeTier: null, tier: query.tier }] } : {}),
    candidate: {
      ...(query.source ? { sources: { has: query.source } } : {}),
      ...(query.q ? { OR: [{ name: { contains: query.q, mode: "insensitive" } }, { headline: { contains: query.q, mode: "insensitive" } }, { skills: { has: query.q } }, { location: { contains: query.q, mode: "insensitive" } }] } : {}),
    },
  };
  const orderBy: Prisma.MatchScoreOrderByWithRelationInput[] = query.sort === "recent" ? [{ updatedAt: "desc" }] : query.sort === "name" ? [{ candidate: { name: "asc" } }] : [{ overrideScore: { sort: "desc", nulls: "last" } }, { score: { sort: "desc", nulls: "last" } }, { createdAt: "asc" }];
  const include = { job: { select: { title: true, clientName: true, domain: true, createdBy: { select: { name: true } } } }, candidate: { select: { profileUrl: true, sourceRecords: { select: { source: true, profileUrl: true, urlStatus: true, urlCheckedAt: true }, take: 6 }, id: true, name: true, login: true, headline: true, experienceYears: true, location: true, ctc: true, noticePeriod: true, primarySource: true, sources: true, avatarUrl: true, internalDbAt: true, fullProfile: true, resumeFileName: true, resumeText: true, _count: { select: { resumes: true } } } } } satisfies Prisma.MatchScoreInclude;
  const take = Math.min(query.limit ?? 100, 300);
  const skip = query.offset ?? 0;
  let total: number;
  let rows: Array<Prisma.MatchScoreGetPayload<{ include: typeof include }>>;
  if (!query.sort || query.sort === "score") {
    // RANKED: the resume's score stands in for the profile's wherever a resume was scored (a recruiter's override beats both). The database cannot order by
    // "first of three columns", so the small fields are ordered here and only the requested page is loaded in full.
    const light = await prisma.matchScore.findMany({ where, select: { id: true, score: true, resumeScore: true, overrideScore: true, createdAt: true } });
    const rankOf = (m: { score: number | null; resumeScore: number | null; overrideScore: number | null }) => m.overrideScore ?? m.resumeScore ?? m.score ?? -1;
    light.sort((a, b) => rankOf(b) - rankOf(a) || (b.score ?? -1) - (a.score ?? -1) || a.createdAt.getTime() - b.createdAt.getTime());
    total = light.length;
    const ids = light.slice(skip, skip + take).map((m) => m.id);
    const found = await prisma.matchScore.findMany({ where: { id: { in: ids } }, include });
    const at = new Map(ids.map((id, n) => [id, n]));
    rows = found.sort((a, b) => (at.get(a.id) ?? 0) - (at.get(b.id) ?? 0));
  } else {
    total = await prisma.matchScore.count({ where });
    rows = await prisma.matchScore.findMany({
      where,
      orderBy: query.sort === "resume" ? [{ resumeScore: { sort: "desc", nulls: "last" } }, { score: { sort: "desc", nulls: "last" } }] : query.sort === "profile" ? [{ score: { sort: "desc", nulls: "last" } }, { createdAt: "asc" }] : orderBy,
      take,
      skip,
      include,
    });
  }
  const evalIds = rows.map((r) => r.latestEvaluationId).filter((id): id is string => Boolean(id));
  const evals = evalIds.length ? await prisma.candidateEvaluation.findMany({ where: { id: { in: evalIds } }, select: { id: true, evidenceCoverage: true, strengths: true, concerns: true, missingInfo: true } }) : [];
  const byId = new Map(evals.map((e) => [e.id, e]));
  const mapped: CandidateRow[] = rows.map((m) => {
    const e = m.latestEvaluationId ? byId.get(m.latestEvaluationId) : undefined;
    const tier = ((m.overrideTier ?? m.tier) as Tier | null) ?? null;
    const rankTier = ((m.overrideTier ?? m.resumeTier ?? m.tier) as Tier | null) ?? null;
    return {
      matchId: m.id,
      candidateId: m.candidateId,
      jobTitle: m.job.title,
      hrName: m.job.createdBy.name,
      clientName: m.job.clientName,
      domain: m.job.domain,
      internalDbAt: m.candidate.internalDbAt?.toISOString() ?? null,
      name: m.candidate.name ?? m.candidate.login,
      headline: m.candidate.headline,
      experienceYears: m.candidate.experienceYears,
      location: m.candidate.location,
      ctc: m.candidate.ctc,
      noticePeriod: m.candidate.noticePeriod,
      primarySource: normalizeSource(m.candidate.primarySource),
      sources: [...new Set((m.candidate.sources.length ? m.candidate.sources : [m.candidate.primarySource]).map(normalizeSource))],
      avatarUrl: m.candidate.avatarUrl,
      links: profileLinks(m.candidate),
      score: m.overrideScore ?? m.score,
      // The score the list is RANKED by, and which of the three it is: the resume match when a resume was scored, else the profile match.
      rankScore: m.overrideScore ?? m.resumeScore ?? m.score,
      rankBasis: m.overrideScore !== null ? "override" : m.resumeScore !== null ? "resume" : m.score !== null ? "profile" : null,
      rankTier,
      rankTierLabel: rankTier ? TIER_LABEL[rankTier] ?? rankTier : null,
      aiScore: m.score,
      resumeScore: m.resumeScore,
      resumeTier: m.resumeTier,
      tier,
      tierLabel: tier ? TIER_LABEL[tier] ?? tier : null,
      overridden: m.overrideScore !== null || m.overrideTier !== null,
      overrideReason: m.overrideReason,
      stage: m.stage,
      shortlisted: m.shortlisted,
      rubricVersion: m.rubricVersion,
      evidenceCoverage: e?.evidenceCoverage ?? null,
      strengths: e?.strengths ?? [],
      concerns: e?.concerns ?? [],
      missingInfo: e?.missingInfo ?? [],
      matchedSkills: m.matchedSkills,
      missingSkills: m.missingSkills,
      hasResume: m.candidate._count.resumes > 0 || Boolean(m.candidate.resumeFileName || m.candidate.resumeText),
      fullProfile: m.candidate.fullProfile,
      status: m.status,
      updatedAt: m.updatedAt.toISOString(),
    };
  });
  return { rows: mapped, total };
}

export async function dashboardMetrics(viewer: Viewer) {
  const jobWhere = { job: jobScope(viewer) };
  const [totalCandidates, shortlisted, pending, strong] = await Promise.all([
    prisma.matchScore.groupBy({ by: ["candidateId"], where: jobWhere }).then((g) => g.length),
    prisma.matchScore.count({ where: { ...jobWhere, stage: { in: [...SHORTLIST_STAGES] } } }),
    prisma.matchScore.count({ where: { ...jobWhere, stage: { in: ["new", "sourced"] } } }),
    prisma.matchScore.count({ where: { ...jobWhere, OR: [{ overrideTier: "strong" }, { overrideTier: null, tier: "strong" }] } }),
  ]);
  return { totalCandidates, shortlisted, pendingReview: pending, strongMatches: strong };
}

export interface AnalyticsQuery {
  /** Who is asking: an HR sees only their own jobs, admins and managers see everyone's. */
  viewer: Viewer;
  from?: Date;
  to?: Date;
  jobId?: string;
  source?: string;
}

/** Real analytics straight from the pipeline tables. Nothing here is estimated: an empty database gives zeros. */
export async function analytics(q: AnalyticsQuery) {
  const createdAt = { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) };
  const where: Prisma.MatchScoreWhereInput = { job: { ...jobScope(q.viewer), ...(q.jobId ? { id: q.jobId } : {}) }, ...(Object.keys(createdAt).length ? { createdAt } : {}), ...(q.source ? { candidate: { sources: { has: q.source } } } : {}) };
  const matches = await prisma.matchScore.findMany({ where, take: 20000, select: { id: true, stage: true, tier: true, overrideTier: true, createdAt: true, stageChangedAt: true, candidate: { select: { primarySource: true } } } });
  const ids = matches.map((m) => m.id);
  const events = ids.length
    ? await prisma.pipelineEvent.findMany({ where: { matchId: { in: ids }, kind: "stage" }, orderBy: { createdAt: "asc" }, select: { matchId: true, fromStage: true, toStage: true, createdAt: true } })
    : [];

  const byPlatform: Record<string, number> = {};
  const stageCounts: Record<string, number> = Object.fromEntries(STAGES.map((s) => [s, 0]));
  const quality: Record<string, number> = { strong: 0, potential: 0, weak: 0, provisional: 0, needs_info: 0, unscored: 0 };
  for (const m of matches) {
    byPlatform[m.candidate.primarySource] = (byPlatform[m.candidate.primarySource] ?? 0) + 1;
    stageCounts[m.stage] = (stageCounts[m.stage] ?? 0) + 1;
    const tier = m.overrideTier ?? m.tier;
    quality[tier ?? "unscored"] = (quality[tier ?? "unscored"] ?? 0) + 1;
  }

  // Highest stage each candidate has reached (events + current stage). "rejected" is an exit, not a step forward.
  const order = STAGES.filter((s) => s !== "rejected");
  const rank = (s: string) => order.indexOf(s as (typeof order)[number]);
  const reached = new Map<string, number>();
  for (const m of matches) reached.set(m.id, Math.max(rank(m.stage), 0));
  for (const e of events) if (e.matchId) reached.set(e.matchId, Math.max(reached.get(e.matchId) ?? 0, rank(e.toStage ?? "")));
  const funnel = order.map((stage, i) => ({ stage, count: [...reached.values()].filter((r) => r >= i).length }));

  // Average time in stage: each stage lasts until the next stage event (or now, for the current one).
  const durations: Record<string, number[]> = {};
  const lastByMatch = new Map<string, { stage: string; at: Date }>();
  for (const m of matches) lastByMatch.set(m.id, { stage: "new", at: m.createdAt });
  for (const e of events) {
    if (!e.matchId) continue;
    const prev = lastByMatch.get(e.matchId);
    if (prev) (durations[prev.stage] ??= []).push((e.createdAt.getTime() - prev.at.getTime()) / 86_400_000);
    lastByMatch.set(e.matchId, { stage: e.toStage ?? "new", at: e.createdAt });
  }
  const avgDaysInStage = Object.fromEntries(Object.entries(durations).map(([stage, list]) => [stage, Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 10) / 10]));

  // Source-wise conversion: share of each source's candidates that reached shortlist / interview / offer / hired.
  const sources = [...new Set(matches.map((m) => m.candidate.primarySource))];
  const conversion = sources.map((source) => {
    const mine = matches.filter((m) => m.candidate.primarySource === source);
    const atLeast = (stage: string) => mine.filter((m) => (reached.get(m.id) ?? 0) >= rank(stage)).length;
    return { source, sourced: mine.length, shortlisted: atLeast("shortlisted"), interviewed: atLeast("l1"), offer: atLeast("offer"), hired: atLeast("hired"), shortlistRate: mine.length ? Math.round((atLeast("shortlisted") / mine.length) * 100) : 0, hireRate: mine.length ? Math.round((atLeast("hired") / mine.length) * 100) : 0 };
  });

  return {
    totalSourced: matches.length,
    byPlatform,
    shortlisted: matches.filter((m) => (SHORTLIST_STAGES as readonly string[]).includes(m.stage)).length,
    awaitingReview: matches.filter((m) => ["new", "sourced"].includes(m.stage)).length,
    stageCounts,
    avgDaysInStage,
    conversion,
    quality,
    funnel,
  };
}
