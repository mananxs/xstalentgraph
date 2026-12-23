/**
 * Named FEATURES of a product ("Snowflake Cortex", "Snowflake Document AI", "AWS Lambda", "React Native") are not the product, and a competing product
 * is no evidence for them: Teradata says nothing about Snowflake Cortex. A requirement like that is only met by showing the feature itself.
 */
import { TOOL_GROUPS } from "./equivalents";

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9+#.]+/g, " ").replace(/\s+/g, " ").trim();
const has = (hay: string, term: string) => new RegExp(`(?<![a-z0-9])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`, "i").test(hay);

/** The first word of every known tool / platform. */
const BASE = new Set(TOOL_GROUPS.flatMap((g) => g.map((m) => m.split(" ")[0]!)).filter((w) => w.length >= 3));
/** Words after the product name that do not name a feature ("Snowflake Data Warehouse", "Google Cloud Platform", "Java Developer"). */
const GENERIC = new Set(["data", "warehouse", "warehousing", "cloud", "platform", "services", "service", "database", "databases", "db", "sql", "server", "developer", "engineer", "development", "engineering", "programming", "administration", "admin", "architecture", "architect", "certification", "certified", "tools", "tool", "framework", "stack", "ecosystem", "experience", "knowledge", "basics", "fundamentals", "concepts", "and", "the", "for", "of", "with", "integration", "analytics", "storage", "compute", "environment"]);

/** Is this word the name of a product / platform ("snowflake", "azure")? A duty that names only the platform and a feature is about the FEATURE. */
export const isProductName = (word: string): boolean => BASE.has(word.toLowerCase());

export interface FeatureTerm { base: string; feature: string[] }

/** Splits "Snowflake Cortex" into its product and its feature words; null when the term is a product in its own right or has no feature part. */
export function featureTerm(term: string): FeatureTerm | null {
  const words = norm(term.replace(/\(.*?\)/g, " ")).split(" ").filter(Boolean);
  if (words.length < 2) return null;
  const base = words[0]!;
  if (!BASE.has(base)) return null;
  // "Azure Synapse", "AWS Glue", "Azure DevOps" are products on their own, listed as such
  if (TOOL_GROUPS.some((g) => g.includes(words.join(" ")))) return null;
  const feature = words.slice(1).filter((w) => w.length >= 2 && !GENERIC.has(w));
  return feature.length ? { base, feature } : null;
}

/**
 * How a feature requirement stands once the exact phrase is known to be absent: "missing" (the feature is not shown: no credit, and no competing
 * product can stand in for it), "implicit" (the product AND the feature's words are both in the text: partial credit), or null (not a feature requirement).
 */
export function featureGrade(hay: string, term: string): "missing" | "implicit" | null {
  const f = featureTerm(term);
  if (!f) return null;
  const h = norm(hay);
  return has(h, f.base) && f.feature.every((w) => has(h, w)) ? "implicit" : "missing";
}
