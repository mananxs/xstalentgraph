/**
 * Pure session-state decision for the Resdex tab (no DOM, no chrome), so it is unit-tested.
 * The content script collects the facts from the page; this file only decides what they mean.
 * CAPTCHA / security checks are only DETECTED here so the recruiter can solve them; nothing solves or bypasses them.
 */
export type SessionState = "signed_in" | "signed_out" | "captcha" | "expired" | "unknown";

const CAPTCHA_TEXT = /captcha|verify (that )?you are (a )?human|unusual traffic|are you a (ro)?bot|i'?m not a robot/i;
const EXPIRED_TEXT = /session (has )?expired|logged out|log ?ged in (from|on) another|please login again|your session/i;

export interface SessionFacts {
  url: string;
  /** The first part of the page's visible text. */
  text: string;
  /** Visible text of open dialogs / modals only (a security check that pops up over a working page shows here). */
  dialogText?: string;
  hasPassword: boolean;
  /** true ONLY for a challenge the recruiter can actually see and must act on (see isChallengeVisible). */
  hasCaptchaFrame: boolean;
  hasSearchUi: boolean;
  cardCount: number;
}

export function decideSession(f: SessionFacts): SessionState {
  const text = f.text.toLowerCase();
  const dialog = (f.dialogText ?? "").toLowerCase();
  // A page that shows the search form or result cards is a working page. Words such as "captcha" or "your session" in
  // candidate-written text, a footer or a hidden widget must not turn it into a security check; only a visible challenge
  // widget or a dialog saying so does.
  const working = f.hasSearchUi || f.cardCount > 0;
  const pageSays = (re: RegExp) => re.test(dialog) || (!working && re.test(text));
  if (f.hasCaptchaFrame || pageSays(CAPTCHA_TEXT)) return "captcha";
  if (pageSays(EXPIRED_TEXT)) return "expired";
  if (/\/(login|sign-?in|authenticate)\b/i.test(new URL(f.url, "https://resdex.naukri.com").pathname) || (f.hasPassword && !f.hasSearchUi && f.cardCount === 0)) return "signed_out";
  if (working) return "signed_in";
  return "unknown";
}

export interface WidgetFacts {
  /** iframe src (or "" for a non-iframe element). */
  src: string;
  /** class + title/aria text of the element. */
  label: string;
  /** Inside Google's always-present reCAPTCHA badge (.grecaptcha-badge). */
  insideBadge: boolean;
  display: string;
  visibility: string;
  opacity: number;
  rect: { top: number; left: number; bottom: number; right: number; width: number; height: number };
  viewport: { width: number; height: number };
}

/**
 * Is this captcha-looking element a challenge the recruiter has to solve right now? Invisible reCAPTCHA (v3 / "size=invisible"), its
 * badge, hidden containers and off-screen frames are present on normal pages and are NOT challenges.
 */
export function isChallengeVisible(w: WidgetFacts): boolean {
  if (!/captcha|challenge/i.test(`${w.src} ${w.label}`)) return false;
  if (w.insideBadge || /grecaptcha-badge/i.test(w.label) || /[?&]size=invisible\b/i.test(w.src)) return false;
  if (w.display === "none" || w.visibility === "hidden" || w.opacity === 0) return false;
  const { rect: r, viewport: v } = w;
  if (r.width < 100 || r.height < 40) return false;
  return r.bottom > 0 && r.right > 0 && r.top < v.height && r.left < v.width;
}
