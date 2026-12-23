/**
 * Direct industry equivalents, used by the offline rule engine to give TRANSFERABLE credit (the AI judge decides this on its own from the
 * text). Each line is a group of interchangeable tools / platforms / roles: having ONE of them is real, transferable evidence for another.
 * Deliberately conservative: only well-known substitutes, never "similar sounding".
 */
export const TOOL_GROUPS: readonly (readonly string[])[] = [
  ["snowflake", "bigquery", "redshift", "azure synapse", "synapse", "databricks sql", "teradata"],
  ["aws", "azure", "gcp", "google cloud", "amazon web services", "microsoft azure"],
  ["informatica", "talend", "ssis", "datastage", "azure data factory", "adf", "matillion", "fivetran", "aws glue"],
  ["airflow", "dagster", "prefect", "luigi", "azkaban", "control-m"],
  ["spark", "pyspark", "flink", "beam", "hadoop"],
  ["tableau", "power bi", "looker", "qlik", "qlik sense", "quicksight", "microstrategy", "metabase", "superset"],
  ["informatica mdm", "reltio", "semarchy", "profisee", "stibo", "stibo step", "tibco ebx", "ataccama", "sap mdg"],
  ["informatica product 360", "product 360", "p360", "stibo step", "akeneo", "inriver", "salsify", "pimcore", "syndigo"],
  ["collibra", "alation", "informatica axon", "microsoft purview", "purview", "atlan", "data catalog"],
  ["postgresql", "postgres", "mysql", "sql server", "mssql", "oracle database", "mariadb"],
  ["mongodb", "dynamodb", "cassandra", "couchbase", "cosmos db", "firestore"],
  ["kafka", "kinesis", "pubsub", "pub/sub", "event hubs", "rabbitmq", "pulsar", "activemq"],
  ["jenkins", "github actions", "gitlab ci", "circleci", "azure devops", "teamcity", "bamboo", "travis ci"],
  ["kubernetes", "k8s", "eks", "aks", "gke", "openshift", "ecs", "nomad"],
  ["terraform", "pulumi", "cloudformation", "bicep", "ansible", "arm templates"],
  ["react", "vue", "angular", "svelte", "next.js", "nuxt"],
  ["datadog", "new relic", "dynatrace", "splunk", "grafana", "prometheus", "appdynamics", "elastic apm"],
  ["tensorflow", "pytorch", "keras", "jax", "scikit-learn"],
  ["salesforce", "hubspot", "dynamics 365", "zoho crm", "pipedrive"],
  ["sap", "oracle erp", "oracle fusion", "netsuite", "dynamics 365 finance", "workday financials"],
  ["workday", "successfactors", "oracle hcm", "peoplesoft", "bamboohr"],
  ["jira", "azure boards", "linear", "asana", "clickup"],
  ["selenium", "cypress", "playwright", "webdriver", "testcafe"],
  ["java", "kotlin", "scala"],
  ["c#", ".net", "vb.net"],
  ["node.js", "nodejs", "express", "nestjs"],
  ["django", "flask", "fastapi"],
  ["spring boot", "spring", "quarkus", "micronaut"],
  ["power apps", "outsystems", "mendix", "appian"],
  ["docker", "podman", "containerd"],
  ["okta", "auth0", "azure ad", "entra id", "ping identity", "keycloak"],
];

export const TITLE_GROUPS: readonly (readonly string[])[] = [
  ["data engineer", "analytics engineer", "data architect", "big data engineer", "etl developer", "data platform engineer", "data integration engineer"],
  ["software engineer", "software developer", "programmer", "application developer", "sde"],
  ["devops engineer", "site reliability engineer", "sre", "platform engineer", "infrastructure engineer", "cloud engineer", "reliability engineer"],
  ["product manager", "product owner", "technical product manager", "program manager"],
  ["business analyst", "systems analyst", "functional analyst", "functional consultant", "business systems analyst", "product analyst"],
  ["data scientist", "machine learning engineer", "ml engineer", "applied scientist", "research scientist", "ai engineer"],
  ["data analyst", "bi analyst", "bi developer", "reporting analyst", "analytics analyst", "insights analyst"],
  ["qa engineer", "test engineer", "sdet", "quality engineer", "automation engineer", "quality analyst"],
  ["frontend developer", "frontend engineer", "ui developer", "ui engineer", "web developer"],
  ["backend developer", "backend engineer", "api developer", "server side developer"],
  ["full stack developer", "full stack engineer", "fullstack developer", "fullstack engineer"],
  ["mdm consultant", "master data consultant", "master data manager", "mdm architect", "mdm lead", "data governance lead", "data steward lead", "data management consultant"],
  ["recruiter", "talent acquisition specialist", "talent acquisition partner", "talent partner", "sourcer", "technical recruiter", "hr recruiter"],
  ["accountant", "financial accountant", "accounts executive", "finance executive"],
  ["sales manager", "account executive", "business development manager", "account manager", "sales executive"],
  ["project manager", "delivery manager", "program delivery manager", "scrum master", "engagement manager"],
  ["security engineer", "cybersecurity engineer", "information security engineer", "security analyst"],
  ["solutions architect", "enterprise architect", "technical architect", "cloud architect"],
];

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9+#./ -]/g, " ").replace(/\s+/g, " ").trim();
const has = (hay: string, term: string): boolean => new RegExp(`(?<![a-z0-9])${norm(term).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`, "i").test(hay);

/** The terms that are cloud providers: one is a comparable platform for another, but never the same one. */
export const CLOUD_TERMS: readonly string[] = ["aws", "azure", "gcp", "google cloud", "amazon web services", "microsoft azure"];
export const isCloudTerm = (term: string): boolean => CLOUD_TERMS.includes(norm(term.replace(/\s*\(.*?\)\s*/g, " ")));

/**
 * The other members of every group that contains `term` AS A WHOLE. Never by substring: "Snowflake Cortex" is not "Snowflake" and "Azure" is not
 * "Azure Synapse", so neither inherits another product's competitors (Teradata is no evidence for Snowflake Cortex).
 */
export function equivalentsOf(term: string, groups: readonly (readonly string[])[] = TOOL_GROUPS): string[] {
  const t = norm(term.replace(/\s*\(.*?\)\s*/g, " "));
  const out = new Set<string>();
  for (const g of groups) if (g.includes(t)) for (const m of g) if (m !== t) out.add(m);
  return [...out];
}

/** The first equivalent of `term` that the text shows, or null. */
export function findEquivalent(text: string, term: string, groups: readonly (readonly string[])[] = TOOL_GROUPS): string | null {
  const hay = norm(text);
  for (const e of equivalentsOf(term, groups)) if (has(hay, e)) return e;
  return null;
}
