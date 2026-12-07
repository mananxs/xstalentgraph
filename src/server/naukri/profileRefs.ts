/**
 * Permanent references to a Naukri / Resdex profile.
 *
 * A Resdex profile link carries the identity of the person (resId, uname ...) AND the context of the search that showed it (sid, searchParamStr,
 * AT, ...). The second part expires: opening such a link later ends on Resdex's "linkUnavailable" page. So XS-Hunt keeps:
 *   originalUrl  the link as first captured (never overwritten),
 *   refs         the identity references found in it (resId, uname ...; never cookies or tokens),
 *   urlStatus    ok | expired | unknown, and urlCheckedAt = when the link was last seen / verified,
 * and a stored session link is only opened directly while it is fresh. Otherwise the recruiter is offered recovery (never a silent error page).
 */
const ID_KEYS: Array<[string, RegExp]> = [
  ["resId", /^res(dex)?_?id$/i],
  ["uname", /^(uname|user_?name)$/i],
  ["candidateId", /^(candidate|cand|profile|js|jobseeker)_?id$/i],
];
/** Parameters that tie a link to one search session: their presence means the link is temporary. */
const SESSION_KEYS = /^(sid|searchparamstr|at|srchid|search_?id|sessionid|ts|timestamp)$/i;

export type Refs = Record<string, string>;

/** The identity references in a profile link (resId, uname, candidateId). Empty for links that carry none. */
export function refsFromUrl(url: string | null | undefined): Refs {
  const out: Refs = {};
  if (!url) return out;
  let sp: URLSearchParams;
  try {
    sp = new URL(url, "https://resdex.naukri.com/").searchParams;
  } catch {
    return out;
  }
  sp.forEach((value, key) => {
    for (const [name, re] of ID_KEYS) if (re.test(key) && value && value.length <= 200 && !(name in out)) out[name] = value;
  });
  return out;
}

/** True when the link carries search-session parameters, i.e. it will expire. */
export function isTemporaryLink(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    let temporary = false;
    new URL(url, "https://resdex.naukri.com/").searchParams.forEach((_v, k) => {
      if (SESSION_KEYS.test(k)) temporary = true;
    });
    return temporary;
  } catch {
    return false;
  }
}

export const isNaukriUrl = (url: string | null | undefined): boolean => /^https?:\/\/([\w-]+\.)*naukri\.com\//i.test(url ?? "");
export const isShineUrl = (url: string | null | undefined): boolean => /^https?:\/\/([\w-]+\.)*shine\.com\//i.test(url ?? "");
/** The Resdex error page a dead link ends on. */
export const isErrorPageUrl = (url: string | null | undefined): boolean => /\/error\?errcode=/i.test(url ?? "") || /errcode=linkUnavailable/i.test(url ?? "");

/** How long a captured session link is trusted without being seen again. */
export const FRESH_MS = 2 * 3600_000;

export type LinkState = "ok" | "stale" | "expired";

/**
 * Can this stored link be opened directly?
 *   expired  Resdex said so (or it is an error page): never open it.
 *   stale    a temporary Resdex link that was last seen long ago, or never: it very likely ended (linkUnavailable). Recover first.
 *   ok       any other platform's link, a Naukri link without session parameters, or a session link seen recently.
 */
export function linkState(p: { url: string | null | undefined; urlStatus?: string | null; urlCheckedAt?: Date | string | null }, now: number = Date.now()): LinkState {
  if (!p.url) return "expired";
  if (isErrorPageUrl(p.url) || p.urlStatus === "expired") return "expired";
  if (!isNaukriUrl(p.url) && !isShineUrl(p.url)) return "ok";
  if (!isTemporaryLink(p.url)) return "ok";
  const seen = p.urlCheckedAt ? new Date(p.urlCheckedAt).getTime() : 0;
  return seen && now - seen <= FRESH_MS ? "ok" : "stale";
}

/**
 * Do two links / reference sets describe the SAME person? true / false when both carry a resId (or uname) to compare, null when they cannot be compared.
 * A replacement link is only accepted when this is not false.
 */
export function sameReferences(a: Refs, b: Refs): boolean | null {
  let compared = false;
  for (const key of ["resId", "uname", "candidateId"]) {
    if (a[key] && b[key]) {
      compared = true;
      if (a[key] !== b[key]) return false;
    }
  }
  return compared ? true : null;
}
