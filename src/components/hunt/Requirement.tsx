import { Building2, Layers, UserRound } from "lucide-react";

/** Who owns the requirement and who it is for: HR, client, domain. Shown on every candidate card, so a card is never anonymous. */
export function Requirement({ hrName, clientName, domain, compact }: { hrName: string | null | undefined; clientName: string | null | undefined; domain: string | null | undefined; compact?: boolean }) {
  const items = [
    { icon: UserRound, label: "HR", value: hrName },
    { icon: Building2, label: "Client", value: clientName },
    { icon: Layers, label: "Domain", value: domain },
  ].filter((x): x is { icon: typeof UserRound; label: string; value: string } => Boolean(x.value));
  if (items.length === 0) return null;
  return (
    <p className={`flex flex-wrap items-center gap-x-3 gap-y-0.5 text-zinc-600 ${compact ? "text-[11px]" : "text-xs"}`} aria-label="Requirement">
      {items.map(({ icon: Icon, label, value }) => (
        <span key={label} className="inline-flex items-center gap-1" title={`${label}: ${value}`}>
          <Icon className="size-3 shrink-0 text-zinc-400" aria-hidden="true" />
          <span className="text-zinc-400">{label}:</span> <span className="font-medium text-zinc-700">{value}</span>
        </span>
      ))}
    </p>
  );
}
