import { ScoreRing } from "@/components/ScoreRing";

/**
 * The two independent scores of a candidate, side by side and never combined:
 *   Profile Match Score: the sourced card / profile against the job;
 *   Resume Match Score: the uploaded resume against the same job and rubric (a dashed empty circle until a resume was scored).
 */
export function DualScores({ profile, resume, size = 52, compact = false }: { profile: number | null; resume: number | null | undefined; size?: number; compact?: boolean }) {
  const cap = compact ? "text-[9px]" : "text-[10px]";
  return (
    <div className="flex items-start gap-2" role="group" aria-label="Profile and resume match scores">
      <div className="flex flex-col items-center gap-0.5">
        {profile !== null ? <ScoreRing score={profile} size={size} name="Profile match" /> : <Empty size={size} text="n/a" />}
        <span className={`${cap} font-medium uppercase tracking-wide text-zinc-500`}>Profile</span>
      </div>
      <div className="flex flex-col items-center gap-0.5">
        {typeof resume === "number" ? <ScoreRing score={resume} size={size} name="Resume match" /> : <Empty size={size} text="–" title="No resume scored yet: attach this candidate's resume to get a Resume Match Score." />}
        <span className={`${cap} font-medium uppercase tracking-wide text-zinc-500`}>Resume</span>
      </div>
    </div>
  );
}

function Empty({ size, text, title }: { size: number; text: string; title?: string }) {
  return (
    <span title={title} style={{ width: size, height: size }} className="flex items-center justify-center rounded-full border border-dashed border-zinc-300 text-[10px] text-zinc-400">
      {text}
    </span>
  );
}
