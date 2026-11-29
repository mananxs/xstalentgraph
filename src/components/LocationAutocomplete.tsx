"use client";

import { MapPin, X } from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";
import { locationValue, normalizeLocation, searchLocations, type NormalizedLocation } from "@/shared/locations";

interface Props {
  label: string;
  values: string[];
  onChange: (values: string[]) => void;
  placeholder?: string;
  hint?: string;
}

type Option = { key: string; text: string; sub: string; value: string; custom?: boolean };

/**
 * Location chips with a type-ahead list. Suggestions appear from the first letter, in any case ("b", "BANG", "bangalore").
 * A chosen or typed place is stored in its canonical short form ("Bengaluru", "Saudi Arabia", "Remote"); text that is not a known place is kept as typed.
 * Keyboard: ArrowUp / ArrowDown move, Enter picks (or adds what was typed), Escape closes, Backspace on an empty field removes the last chip.
 */
export function LocationAutocomplete({ label, values, onChange, placeholder, hint }: Props) {
  const id = useId();
  const listId = `${id}-list`;
  const [draft, setDraft] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const has = (v: string) => values.some((x) => x.toLowerCase() === v.toLowerCase());
  const options: Option[] = useMemo(() => {
    const q = draft.trim();
    if (!q) return [];
    const list: Option[] = searchLocations(q, 7).map((n: NormalizedLocation) => ({ key: n.label, text: n.label, sub: n.kind === "remote" ? "Work from anywhere" : n.kind === "country" ? "Country" : "City", value: locationValue(n) }));
    const typedKnown = normalizeLocation(q);
    const covered = list.some((o) => o.value.toLowerCase() === (typedKnown.known ? locationValue(typedKnown) : q).toLowerCase());
    if (!covered) list.push({ key: `custom:${q}`, text: `Use “${q}”`, sub: "Custom location", value: q, custom: true });
    return list.filter((o) => !has(o.value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, values]);

  const add = (raw: string) => {
    const n = normalizeLocation(raw);
    const value = n.known ? locationValue(n) : raw.trim();
    if (value && !has(value)) onChange([...values, value]);
    setDraft("");
    setActive(0);
    setOpen(false);
  };

  const showList = open && options.length > 0;
  const activeId = showList ? `${id}-opt-${Math.min(active, options.length - 1)}` : undefined;

  return (
    <div className="relative">
      <label htmlFor={id} className="mb-1.5 block text-xs font-medium text-zinc-600">
        {label}
      </label>
      <div className="flex min-h-10 flex-wrap items-center gap-1.5 rounded-lg border border-zinc-200 bg-zinc-50 px-2 py-1.5 focus-within:border-accent/60 focus-within:ring-2 focus-within:ring-accent/20">
        {values.map((value) => (
          <span key={value} className="flex items-center gap-1 rounded-full bg-accent/10 px-2.5 py-0.5 text-xs text-accent">
            <MapPin className="size-3" aria-hidden="true" />
            {value}
            <button type="button" aria-label={`Remove ${value}`} onClick={() => onChange(values.filter((v) => v !== value))} className="rounded-full hover:text-zinc-950">
              <X className="size-3" aria-hidden="true" />
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          id={id}
          role="combobox"
          aria-expanded={showList}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={activeId}
          autoComplete="off"
          value={draft}
          onChange={(e) => {
            const v = e.target.value;
            if (v.includes(",")) {
              // "Pune, Mumbai": every finished piece is added; the unfinished tail stays in the box.
              const parts = v.split(",");
              const tail = parts.pop() ?? "";
              for (const part of parts) if (part.trim()) add(part);
              setDraft(tail.trimStart());
            } else {
              setDraft(v);
            }
            setActive(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => {
            // Delay so a click on an option is processed before the list closes.
            setTimeout(() => setOpen(false), 120);
            if (draft.trim()) add(draft);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setOpen(true);
              setActive((a) => (options.length ? (a + 1) % options.length : 0));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => (options.length ? (a - 1 + options.length) % options.length : 0));
            } else if (e.key === "Enter") {
              e.preventDefault();
              if (showList) add(options[Math.min(active, options.length - 1)]!.value);
              else if (draft.trim()) add(draft);
            } else if (e.key === "Escape") {
              if (showList) {
                e.preventDefault();
                e.stopPropagation(); // do not also close the dialog
                setOpen(false);
              }
            } else if (e.key === "Backspace" && !draft && values.length > 0) {
              onChange(values.slice(0, -1));
            }
          }}
          placeholder={values.length === 0 ? placeholder ?? "Start typing a city or country" : ""}
          className="min-w-24 flex-1 bg-transparent px-1 text-sm text-zinc-950 outline-none placeholder:text-zinc-400"
        />
      </div>
      {showList && (
        <ul id={listId} role="listbox" aria-label={`${label} suggestions`} className="absolute left-0 right-0 z-30 mt-1 max-h-60 overflow-auto rounded-lg border border-zinc-200 bg-white py-1 shadow-lg">
          {options.map((o, i) => (
            <li
              key={o.key}
              id={`${id}-opt-${i}`}
              role="option"
              aria-selected={i === Math.min(active, options.length - 1)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => add(o.value)}
              onMouseEnter={() => setActive(i)}
              className={`flex cursor-pointer items-center justify-between gap-3 px-3 py-1.5 text-sm ${i === Math.min(active, options.length - 1) ? "bg-accent/10 text-accent" : "text-zinc-800"}`}
            >
              <span className="truncate">{o.text}</span>
              <span className="shrink-0 text-[11px] text-zinc-500">{o.sub}</span>
            </li>
          ))}
        </ul>
      )}
      {hint && <p className="mt-1 text-[11px] text-zinc-500">{hint}</p>}
    </div>
  );
}
