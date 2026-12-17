/** Does this results page say the search found nobody? (Used so a zero-result search is noticed in seconds, not after a long wait.) */
const EMPTY = /\b(?:no\s+(?:matching\s+)?(?:candidates?|profiles?|results?)\s+(?:found|match|available|to show)|0\s+(?:matching\s+)?(?:candidates?|profiles?|results?)\b|(?:could\s?n[o']t|did\s?n[o']t)\s+(?:find|match)|no\s+matches\s+found)/i;

export function looksEmpty(): boolean {
  const text = (document.body?.innerText ?? "").slice(0, 6000);
  return EMPTY.test(text);
}
