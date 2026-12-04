/** Words that are headings on a CV, never a person's name. */
const NOT_A_NAME = /\b(resume|curriculum|vitae|cv|profile|summary|objective|contact|email|phone|mobile|address|experience|education|skills|projects?|linkedin|github|page)\b/i;

/**
 * Best guess of the person's name from the first lines of a CV: 2-4 words, letters only, not a heading.
 * Returns null when nothing looks like a name (the candidate is then saved as "Unknown candidate", the HR can rename).
 */
export function guessNameFromResume(text: string): string | null {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 12);
  for (const line of lines) {
    if (line.length > 50 || /[@\d:/]/.test(line) || NOT_A_NAME.test(line)) continue;
    const words = line.replace(/[|,•·]+/g, " ").split(/\s+/).filter(Boolean);
    if (words.length < 2 || words.length > 4) continue;
    if (!words.every((w) => /^[A-Za-z][A-Za-z.'-]*$/.test(w))) continue;
    // "JOHN DOE" -> "John Doe"
    return words.map((w) => (w === w.toUpperCase() ? w[0] + w.slice(1).toLowerCase() : w)).join(" ");
  }
  return null;
}
