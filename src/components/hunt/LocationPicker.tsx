"use client";

import { ChevronDown, ChevronUp } from "lucide-react";
import { useMemo, useState } from "react";
import { METRO_CITIES, nearbyKey, nearbyOf, RADII_KM, REGION_OPTIONS } from "@/shared/nearbyLocations";
import { LocationAutocomplete } from "../LocationAutocomplete";

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Current-location picker laid out like Naukri's: type a place, or open the list: region options, the top metropolitan cities, and the places near a
 * chosen city within a radius ("Include all" adds every one). Every chosen place becomes a chip here and is selected in Naukri one by one; the extension
 * then reads Naukri's chips back, so a place Naukri did not take shows as not applied.
 */
export function LocationPicker({ values, onChange, disabled }: { values: string[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [radius, setRadius] = useState<number>(50);
  const [anchor, setAnchor] = useState<string | null>(null);
  const has = (v: string) => values.some((x) => same(x, v));
  const toggle = (v: string) => onChange(has(v) ? values.filter((x) => !same(x, v)) : [...values, v]);

  const cities = useMemo(() => [...new Set(values.map((v) => nearbyKey(v)).filter((x): x is string => x !== null))], [values]);
  const city = anchor && cities.includes(anchor) ? anchor : (cities[0] ?? null);
  const near = city ? nearbyOf(city, radius) : [];
  const addAll = () => onChange([...values, ...near.map((n) => n.name).filter((n) => !has(n))]);

  return (
    <div className={disabled ? "pointer-events-none opacity-60" : ""}>
      <LocationAutocomplete label="" values={values} onChange={onChange} placeholder="Add location, e.g. New Delhi" />
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">
        {open ? <ChevronUp className="size-3.5" aria-hidden="true" /> : <ChevronDown className="size-3.5" aria-hidden="true" />} Choose from the list (regions, metro cities, nearby places)
      </button>
      {open && (
        <div className="mt-2 grid gap-3 rounded-xl border border-zinc-200 bg-white p-3 text-sm">
          <div>
            <ul className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
              {REGION_OPTIONS.map((r) => (
                <li key={r}><label className="flex cursor-pointer items-center gap-2"><input type="checkbox" className="accent-[#4f46e5]" checked={has(r)} onChange={() => toggle(r)} /> {r}</label></li>
              ))}
              <li className="pt-1 text-xs font-semibold uppercase tracking-wide text-zinc-500 sm:col-span-2">Top metropolitan cities</li>
              {METRO_CITIES.map((c) => (
                <li key={c}><label className="flex cursor-pointer items-center gap-2"><input type="checkbox" className="accent-[#4f46e5]" checked={has(c)} onChange={() => toggle(c)} /> {c}</label></li>
              ))}
            </ul>
          </div>
          <div className="rounded-lg bg-zinc-50 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-600">
              <label className="flex items-center gap-1.5">Other locations within
                <select value={radius} onChange={(e) => setRadius(Number(e.target.value))} className="h-7 rounded-md border border-zinc-200 bg-white px-1.5 text-xs" aria-label="Radius in kilometres">
                  {RADII_KM.map((k) => <option key={k} value={k}>{k} KM</option>)}
                </select>
              </label>
              {near.length > 0 && <button type="button" className="font-semibold text-accent hover:underline" onClick={addAll}>Include all</button>}
            </div>
            {cities.length > 1 && (
              <div className="mt-2 flex flex-wrap gap-1" role="tablist" aria-label="City">
                {cities.map((c) => <button key={c} type="button" role="tab" aria-selected={c === city} onClick={() => setAnchor(c)} className={`rounded-full px-2 py-0.5 text-xs ${c === city ? "bg-accent text-white" : "bg-white text-zinc-700 ring-1 ring-zinc-200"}`}>{c}</button>)}
              </div>
            )}
            {city ? (
              near.length > 0 ? (
                <>
                  <p className="mt-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-500">Locations close to {city}</p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {near.map((n) => (
                      <button key={n.name} type="button" onClick={() => toggle(n.name)} title={`about ${n.km} km`} className={`rounded-full border px-2.5 py-1 text-xs ${has(n.name) ? "border-accent bg-accent/10 font-medium text-accent" : "border-zinc-300 bg-white text-zinc-700 hover:border-accent"}`}>{n.name}</button>
                    ))}
                  </div>
                </>
              ) : <p className="mt-2 text-xs text-zinc-500">No listed places within {radius} KM of {city}. Try a larger radius.</p>
            ) : <p className="mt-2 text-xs text-zinc-500">Pick a metro city (or type one) to see the places close to it.</p>}
            <p className="mt-3 text-[11px] text-zinc-500">Distances are approximate. Each place is selected in Naukri one by one; a place Naukri does not list is reported for a manual pick.</p>
          </div>
        </div>
      )}
    </div>
  );
}
