import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { isErrorPageUrl, isNaukriUrl, isShineUrl, linkState, refsFromUrl, sameReferences, type LinkState, type Refs } from "@/server/naukri/profileRefs";

/** The Naukri source record of a candidate (the one that holds the profile references), or null when the person was never sourced from Naukri. */
export async function naukriRecord(organizationId: string, candidateId: string) {
  // The site record that holds the references: Resdex (Naukri) or Shine Recruiter, whichever saw the person most recently.
  return prisma.candidateSource.findFirst({ where: { organizationId, candidateId, source: { in: ["naukri", "shine"] } }, orderBy: { lastSeenAt: "desc" } });
}

export interface LinkCheck {
  /** naukri | shine: the site the saved link belongs to. */
  source: string;
  state: LinkState;
  url: string | null;
  originalUrl: string | null;
  refs: Refs;
  checkedAt: string | null;
}

export async function checkLink(organizationId: string, candidateId: string, now: number = Date.now()): Promise<LinkCheck | null> {
  const rec = await naukriRecord(organizationId, candidateId);
  if (!rec) return null;
  // Older candidates were saved before the references were stored: they are read from the saved links, so every candidate has a recovery path.
  const refs: Refs = { ...refsFromUrl(rec.originalUrl), ...refsFromUrl(rec.profileUrl), ...((rec.refs ?? {}) as Refs) };
  return { source: rec.source, state: linkState({ url: rec.profileUrl, urlStatus: rec.urlStatus, urlCheckedAt: rec.urlCheckedAt }, now), url: rec.profileUrl, originalUrl: rec.originalUrl ?? rec.profileUrl, refs, checkedAt: rec.urlCheckedAt?.toISOString() ?? null };
}

/** Resdex answered "link unavailable" for the stored link: it is never opened again until a verified replacement arrives. */
export async function markExpired(organizationId: string, candidateId: string): Promise<void> {
  await prisma.candidateSource.updateMany({ where: { organizationId, candidateId, source: { in: ["naukri", "shine"] } }, data: { urlStatus: "expired", urlCheckedAt: new Date() } });
}

export class LinkError extends Error {}

/**
 * Accepts a replacement link for a candidate. It is refused when it is not a Naukri profile link, when it is an error page, or when its identity references
 * (resId / uname) differ from the ones saved for this candidate: a link is NEVER pointed at a different person.
 */
export async function applyLink(organizationId: string, candidateId: string, url: string, tx: Prisma.TransactionClient | typeof prisma = prisma): Promise<{ refs: Refs; compared: boolean }> {
  const rec = await tx.candidateSource.findFirst({ where: { organizationId, candidateId, source: { in: ["naukri", "shine"] } }, orderBy: { lastSeenAt: "desc" } });
  if (!rec) throw new LinkError("This candidate was not sourced from Naukri or Shine.");
  const site = rec.source === "shine" ? "Shine" : "Naukri";
  if (!(rec.source === "shine" ? isShineUrl(url) : isNaukriUrl(url)) || isErrorPageUrl(url)) throw new LinkError(`That is not a ${site} profile link (or it is an error page).`);
  const saved: Refs = { ...refsFromUrl(rec.originalUrl), ...refsFromUrl(rec.profileUrl), ...((rec.refs ?? {}) as Refs) };
  const incoming = refsFromUrl(url);
  const same = sameReferences(saved, incoming);
  if (same === false) throw new LinkError("That link belongs to a different candidate (its id does not match the saved one). It was not saved.");
  await tx.candidateSource.update({
    where: { id: rec.id },
    data: { profileUrl: url, originalUrl: rec.originalUrl ?? rec.profileUrl ?? url, refs: { ...saved, ...incoming } as Prisma.InputJsonValue, urlStatus: "ok", urlCheckedAt: new Date() },
  });
  await tx.candidate.update({ where: { id: candidateId }, data: { profileUrl: url } });
  return { refs: { ...saved, ...incoming }, compared: same === true };
}
