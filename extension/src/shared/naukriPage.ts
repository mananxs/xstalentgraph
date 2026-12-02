/** Pure helpers about Naukri's own pages and links (no chrome, no DOM). */

/**
 * Naukri answers an expired / invalid candidate link with `/v3/error?errcode=linkUnavailable`. Returns the error code when the
 * URL is such an error page, else null.
 */
export function linkProblem(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (!/(^|\.)naukri\.com$/i.test(u.hostname) || !/\/error\/?$/i.test(u.pathname)) return null;
    return u.searchParams.get("errcode") ?? "error";
  } catch {
    return null;
  }
}

export const LINK_EXPIRED_REASON = "Naukri says this candidate link has expired (it was captured from an earlier search). Nothing was opened and XS-Hunt spent no credit. Open the candidate again from a fresh Resdex search with this candidate on screen, then retry.";

/** An error / login page that came back where a profile or CV was expected (a redirect answers 200 with HTML). */
export function looksLikeNaukriError(text: string): boolean {
  return /link (is|has) (no longer valid|expired)|linkUnavailable|this link has expired|session (has )?expired|<title>[^<]*(log ?in|sign ?in)/i.test(text.slice(0, 1500));
}

/** Where to send the Resdex tab afterwards: never back onto an error page. */
export function safeReturnUrl(url: string | null | undefined, home: string): string {
  return url && !linkProblem(url) ? url : home;
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, " ").replace(/\s+/g, " ").trim();

/**
 * The link a candidate's card on the page shows RIGHT NOW (read-only, the link the recruiter would click). Used instead of the stored
 * link, which carries search-scoped parameters that expire. Only an unambiguous match counts: the name must be one of the card's
 * first lines and exactly one card may match.
 */
export function freshLinkFor(name: string | null, cards: ReadonlyArray<{ rawText: string; profileUrl: string | null }>): string | null {
  const want = norm(name ?? "");
  if (want.length < 3) return null;
  const hits = cards.filter((c) => c.profileUrl && c.rawText.split("\n").map(norm).filter(Boolean).slice(0, 3).includes(want));
  return hits.length === 1 ? hits[0]!.profileUrl : null;
}

/**
 * Is this Resdex page path one that shows ONE candidate's profile? Same words as the card-link pattern plus Resdex's `/v3/preview`
 * page, which is where a stored candidate link lands (seen in a real failure: path /v3/preview, 6149 chars of text, no profile-like path).
 */
export function isProfilePagePath(pathAndHash: string): boolean {
  return /(profile|viewcv|cvview|candidate|resume|\bcv\b|\/preview\b)/i.test(pathAndHash);
}

/** A button (not a link) that Resdex uses for the CV, e.g. "Download Resume" / "Attached CV" (seen on /v3/preview). */
export function isCvButtonLabel(label: string): boolean {
  return /^(download|view|attached|get)[^a-z]{0,6}(cv|resume|r\u00e9sum\u00e9)\b/i.test(label.trim());
}
