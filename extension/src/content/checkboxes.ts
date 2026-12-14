/**
 * The two "include ..." checkboxes of the search forms that decide WHO is returned, whatever the keywords are:
 *   relocate  "Include candidates who prefer to relocate to the above locations": people living elsewhere. Resdex and Shine both tick it by default.
 *   noSalary  "Include candidates who did not mention their current salary" (Resdex) / "Also include candidates with zero salary" (Shine).
 * A salary limit or a location is only meaningful when these are off, so the search sets them explicitly and the read-back checks them.
 */
const txt = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

export type BoxKind = "relocate" | "noSalary";
const IDS: Record<BoxKind, string[]> = {
  relocate: ["prefLocCheckbox", "checkbox-id_prefered_location"],
  noSalary: ["include-candidate-ctc", "checkbox-01"],
};
const LABEL: Record<BoxKind, RegExp> = {
  relocate: /relocate|prefer(?:red)? (?:to )?(?:the )?above location/i,
  noSalary: /did not mention (?:their )?(?:current )?salary|zero salary|not mentioned.*salary/i,
};

export function findBox(kind: BoxKind): HTMLInputElement | null {
  for (const id of IDS[kind]) {
    const el = document.getElementById(id);
    if (el instanceof HTMLInputElement && el.type === "checkbox") return el;
  }
  for (const el of document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) {
    const label = txt(document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.textContent) || txt(el.closest("label")?.textContent) || txt(el.parentElement?.textContent);
    if (LABEL[kind].test(label)) return el;
  }
  return null;
}

export const boxOn = (el: HTMLInputElement): boolean => el.checked || el.getAttribute("aria-checked") === "true";

/** Puts a checkbox in the wanted state (clicks it like a person would). Returns whether it ended up in that state. */
export async function setBox(kind: BoxKind, want: boolean): Promise<{ found: boolean; ok: boolean }> {
  const el = findBox(kind);
  if (!el) return { found: false, ok: false };
  if (boxOn(el) !== want) {
    const label = el.id ? document.querySelector<HTMLElement>(`label[for="${CSS.escape(el.id)}"]`) : null;
    (label ?? el).click();
    await new Promise((r) => setTimeout(r, 250));
    if (boxOn(el) !== want && label) {
      el.click(); // some builds only react to the input itself
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  return { found: true, ok: boxOn(el) === want };
}

export function readBox(kind: BoxKind): boolean | null {
  const el = findBox(kind);
  return el ? boxOn(el) : null;
}
