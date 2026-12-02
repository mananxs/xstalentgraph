/**
 * What the Resume tab can truthfully show for a candidate. Pure, so it is unit-tested.
 *  file         the original CV file was stored
 *  resume-text  only the text of the CV was stored
 *  profile-text the Naukri profile was retrieved and saved, but no CV file or CV text
 *  none         nothing was retrieved
 * Profile text counts only for a FULL profile (candidate.fullProfile): list-card text is not a retrieved profile.
 */
export type ResumeSource = "file" | "resume-text" | "profile-text" | "none";

export function resumeSource(p: { hasFile: boolean; resumeText: string | null | undefined; profileText: string | null | undefined; fullProfile: boolean | null | undefined }): ResumeSource {
  if (p.hasFile) return "file";
  if (p.resumeText?.trim()) return "resume-text";
  if (p.fullProfile && p.profileText?.trim()) return "profile-text";
  return "none";
}
