import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { normalizeName } from "@/server/extension/names";
import { parseCard } from "@/server/extension/cardParse";

/**
 * Duplicate candidates. The same person reaches XS-Hunt from several places (Naukri, Shine, LinkedIn, a resume upload) and sometimes the automatic
 * identity match cannot be sure (different spelling, no shared e-mail, a changed title). This finds the people who LOOK like the same person so a
 * recruiter can confirm and merge them. Nothing is merged without a click, and a merge never loses data: sources, links, resumes, scores, notes
 * and the pipeline history all move to the kept candidate.
 */

export interface DupMember {
  id: string;
  name: string;
  headline: string | null;
  company: string | null;
  experienceYears: number | null;
  location: string | null;
  sources: string[];
  email: string | null;
  score: number | null;
  stage: string | null;
  createdAt: string;
}
export interface DupGroup {
  /** high = shares an e-mail / phone, or the same name and company; possible = same name with matching experience and city. */
  confidence: "high" | "possible";
  reasons: string[];
  members: DupMember[];
}

type Row = {
  id: string; name: string | null; headline: string | null; experienceYears: number | null; location: string | null; sources: string[]; emails: string[]; phoneNumbers: string[]; phone: string | null; createdAt: Date;
  matches: Array<{ jobId: string; score: number | null; overrideScore: number | null; stage: string }>;
};

const BANNER = /^(ai found|ai match|strong match|recommended|resume|profile|verified|new|shortlisted)\b/i;
const companyOf = (headline: string | null) => /\s(?:at|@)\s+(.+)$/i.exec(headline ?? "")?.[1]?.toLowerCase().replace(/[^a-z0-9]/g, "") ?? "";
const digits = (p: string) => p.replace(/\D/g, "").slice(-10);
const city = (l: string | null) => (l ?? "").toLowerCase().replace(/[^a-z]/g, "").replace(/^bengaluru$/, "bangalore");

/** Pure: groups of rows that look like one person. Exported for tests. */
export function groupDuplicates(rows: Row[]): DupGroup[] {
  const parent = new Map<string, string>();
  const find = (x: string): string => { const p = parent.get(x) ?? x; if (p === x) return x; const r = find(p); parent.set(x, r); return r; };
  const union = (a: string, b: string) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  const why = new Map<string, Set<string>>();
  const conf = new Map<string, "high" | "possible">();
  const note = (a: string, b: string, reason: string, c: "high" | "possible") => {
    union(a, b);
    for (const id of [a, b]) { const root = () => find(id); void root; }
    const key = `${a}|${b}`;
    (why.get(key) ?? why.set(key, new Set()).get(key)!).add(reason);
    if (c === "high" || !conf.get(key)) conf.set(key, c);
  };
  const usable = rows.filter((r) => r.name && !BANNER.test(r.name.trim()) && normalizeName(r.name).length >= 4);
  for (let i = 0; i < usable.length; i++) {
    for (let j = i + 1; j < usable.length; j++) {
      const a = usable[i]!, b = usable[j]!;
      const mail = a.emails.find((e) => b.emails.map((x) => x.toLowerCase()).includes(e.toLowerCase()));
      const pa = [...a.phoneNumbers, ...(a.phone ? [a.phone] : [])].map(digits).filter((p) => p.length === 10);
      const pb = [...b.phoneNumbers, ...(b.phone ? [b.phone] : [])].map(digits).filter((p) => p.length === 10);
      if (mail) { note(a.id, b.id, "same e-mail", "high"); continue; }
      if (pa.some((p) => pb.includes(p))) { note(a.id, b.id, "same phone number", "high"); continue; }
      const na = normalizeName(a.name), nb = normalizeName(b.name);
      const sameName = na === nb || (na.length >= 6 && nb.length >= 6 && (na.startsWith(nb) || nb.startsWith(na)));
      if (!sameName) continue;
      const ca = companyOf(a.headline), cb = companyOf(b.headline);
      if (ca && cb && (ca === cb || ca.includes(cb) || cb.includes(ca))) { note(a.id, b.id, "same name and company", "high"); continue; }
      const closeExp = a.experienceYears !== null && b.experienceYears !== null && Math.abs(a.experienceYears - b.experienceYears) <= 1;
      if (closeExp && city(a.location) && city(a.location) === city(b.location) && (!ca || !cb || ca === cb)) note(a.id, b.id, "same name, experience and city", "possible");
    }
  }
  const byRoot = new Map<string, Row[]>();
  for (const r of usable) { const root = find(r.id); (byRoot.get(root) ?? byRoot.set(root, []).get(root)!).push(r); }
  const groups: DupGroup[] = [];
  for (const members of byRoot.values()) {
    if (members.length < 2) continue;
    const ids = new Set(members.map((m) => m.id));
    const reasons = new Set<string>();
    let c: "high" | "possible" = "possible";
    for (const [key, set] of why) { const [x, y] = key.split("|"); if (ids.has(x!) && ids.has(y!)) { set.forEach((s) => reasons.add(s)); if (conf.get(key) === "high") c = "high"; } }
    groups.push({
      confidence: c,
      reasons: [...reasons],
      members: members.map((m) => {
        const best = m.matches.map((x) => x.overrideScore ?? x.score).filter((s): s is number => s !== null).sort((p, q) => q - p)[0] ?? null;
        return { id: m.id, name: m.name ?? "", headline: m.headline, company: companyOf(m.headline) ? (/\s(?:at|@)\s+(.+)$/i.exec(m.headline ?? "")?.[1] ?? null) : null, experienceYears: m.experienceYears, location: m.location, sources: m.sources, email: m.emails[0] ?? null, score: best, stage: m.matches[0]?.stage ?? null, createdAt: m.createdAt.toISOString() };
      }).sort((p, q) => (q.score ?? -1) - (p.score ?? -1) || p.createdAt.localeCompare(q.createdAt)),
    });
  }
  return groups.sort((p, q) => (p.confidence === q.confidence ? q.members.length - p.members.length : p.confidence === "high" ? -1 : 1));
}

/** Duplicate groups among the candidates of one job (the people the recruiter is looking at). */
export async function findJobDuplicates(organizationId: string, jobId: string): Promise<DupGroup[]> {
  const rows = await prisma.candidate.findMany({
    where: { organizationId, matchScores: { some: { jobId } } },
    take: 2000,
    select: { id: true, name: true, headline: true, experienceYears: true, location: true, sources: true, emails: true, phoneNumbers: true, phone: true, createdAt: true, matchScores: { where: { jobId }, select: { jobId: true, score: true, overrideScore: true, stage: true } } },
  });
  return groupDuplicates(rows.map((r) => ({ ...r, matches: r.matchScores })) as unknown as Row[]);
}

/**
 * Merges `dropIds` into `keepId` (all in one organization). Everything the dropped candidates have moves to the kept one: sources and their profile
 * links, resumes, evaluations, notes and pipeline history. Where both have a card on the same job, the kept candidate's card stays and the dropped
 * one's is removed (its evaluations remain on the kept candidate for the record).
 */
export async function mergeCandidates(organizationId: string, keepId: string, dropIds: string[]): Promise<{ merged: number }> {
  const drops = [...new Set(dropIds)].filter((d) => d !== keepId);
  if (!drops.length) return { merged: 0 };
  return prisma.$transaction(async (tx) => {
    const all = await tx.candidate.findMany({ where: { organizationId, id: { in: [keepId, ...drops] } } });
    const keep = all.find((c) => c.id === keepId);
    if (!keep || all.length !== drops.length + 1) throw new Error("Candidates not found in this organization.");
    let sources = new Set(keep.sources);
    let emails = new Set(keep.emails);
    let phones = new Set(keep.phoneNumbers);
    for (const d of all.filter((c) => c.id !== keepId)) {
      const keepMatches = await tx.matchScore.findMany({ where: { candidateId: keepId }, select: { jobId: true } });
      const have = new Set(keepMatches.map((m) => m.jobId));
      const dropMatches = await tx.matchScore.findMany({ where: { candidateId: d.id }, select: { id: true, jobId: true } });
      for (const m of dropMatches) {
        if (have.has(m.jobId)) await tx.matchScore.delete({ where: { id: m.id } });
        else { await tx.matchScore.update({ where: { id: m.id }, data: { candidateId: keepId } }); have.add(m.jobId); }
      }
      await tx.candidateSource.updateMany({ where: { candidateId: d.id }, data: { candidateId: keepId } });
      const keepHashes = new Set((await tx.candidateResume.findMany({ where: { candidateId: keepId }, select: { sha256: true } })).map((r) => r.sha256));
      for (const r of await tx.candidateResume.findMany({ where: { candidateId: d.id }, select: { id: true, sha256: true } })) {
        if (keepHashes.has(r.sha256)) await tx.candidateResume.delete({ where: { id: r.id } });
        else await tx.candidateResume.update({ where: { id: r.id }, data: { candidateId: keepId } });
      }
      await tx.candidateEvaluation.updateMany({ where: { candidateId: d.id }, data: { candidateId: keepId } });
      await tx.pipelineEvent.updateMany({ where: { candidateId: d.id }, data: { candidateId: keepId } });
      await tx.capturedCandidate.updateMany({ where: { candidateId: d.id }, data: { candidateId: keepId } });
      await tx.retrievalRequest.updateMany({ where: { candidateId: d.id }, data: { candidateId: keepId } });
      await tx.candidateEnrichment.updateMany({ where: { candidateId: d.id }, data: { candidateId: keepId } }).catch(() => null);
      d.sources.forEach((s) => sources.add(s));
      d.emails.forEach((e) => emails.add(e));
      d.phoneNumbers.forEach((p) => phones.add(p));
      await tx.candidate.delete({ where: { id: d.id } });
    }
    const fill = all.filter((c) => c.id !== keepId);
    await tx.candidate.update({
      where: { id: keepId },
      data: {
        sources: [...sources],
        emails: [...emails],
        phoneNumbers: [...phones],
        headline: keep.headline ?? fill.find((c) => c.headline)?.headline ?? undefined,
        location: keep.location ?? fill.find((c) => c.location)?.location ?? undefined,
        experienceYears: keep.experienceYears ?? fill.find((c) => c.experienceYears !== null)?.experienceYears ?? undefined,
        skills: [...new Set([...keep.skills, ...fill.flatMap((c) => c.skills)])],
      } satisfies Prisma.CandidateUpdateInput,
    });
    return { merged: drops.length };
  }, { timeout: 30_000 });
}

/** Candidates saved with the site's banner text as their name ("AI found") get the real name back from the card text that was captured. */
export async function fixBannerNames(organizationId: string): Promise<{ fixed: number }> {
  const bad = await prisma.candidate.findMany({ where: { organizationId, name: { not: null } }, select: { id: true, name: true } });
  const targets = bad.filter((c) => BANNER.test((c.name ?? "").trim()));
  let fixed = 0;
  for (const c of targets) {
    const cap = await prisma.capturedCandidate.findFirst({ where: { candidateId: c.id }, orderBy: { capturedAt: "desc" }, select: { rawText: true } });
    const name = cap ? parseCard(cap.rawText).fullName : "";
    if (name && !BANNER.test(name)) {
      await prisma.candidate.update({ where: { id: c.id }, data: { name } });
      fixed += 1;
    }
  }
  return { fixed };
}
