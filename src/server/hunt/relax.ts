/**
 * Zero-result relaxation. It is used ONLY when a Shine or Naukri search returned no candidates at all: the search is then retried with a simpler
 * version of itself, step by step, until something comes back. A search that returns people is never touched.
 *
 * What gets dropped, in this order: (1) generic / soft-skill words ("communication", "teamwork") that nobody lists as a searchable skill, (2) the
 * soft filters (designation, education, notice period, exclude words), (3) the weakest remaining keywords, keeping the job's strongest ones, and
 * (4) at the very end only the job title. Location, experience, salary / budget and who is returned (relocation) are NEVER relaxed: they are the
 * conditions of the job, not wording.
 */

/** Words that describe a person, not a searchable skill. A search ANDing them together is the usual reason for an empty result. */
export const GENERIC_TERMS = [
  "communication", "communications", "communication skills", "interpersonal", "interpersonal skills", "persuasion", "persuasive", "teamwork", "team player",
  "team work", "leadership", "problem solving", "problem-solving", "time management", "work ethic", "self motivated", "self-motivated", "motivated", "hard working",
  "hardworking", "adaptable", "adaptability", "flexible", "flexibility", "attention to detail", "detail oriented", "detail-oriented", "organized", "organised",
  "enthusiastic", "passionate", "proactive", "collaboration", "collaborative", "analytical skills", "analytical", "presentation skills", "multitasking",
  "quick learner", "fast learner", "positive attitude", "willingness to learn", "english", "good communication", "excellent communication",
];

const fold = (t: string) => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9+#. ]/g, " ").replace(/\s+/g, " ").trim();
const GENERIC = new Set(GENERIC_TERMS.map(fold));
export const isGenericTerm = (t: string): boolean => GENERIC.has(fold(t));
const quote = (t: string) => (/\s/.test(t.trim()) ? `"${t.trim().replace(/"/g, "")}"` : t.trim());

/* ───────────────────────── a small Boolean reader ───────────────────────── */

type Tok = { t: "term" | "and" | "or" | "not" | "(" | ")"; v: string };

function tokenize(q: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < q.length) {
    const ch = q[i]!;
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === "(" || ch === ")") { out.push({ t: ch, v: ch }); i += 1; continue; }
    if (ch === '"') {
      const end = q.indexOf('"', i + 1);
      const stop = end < 0 ? q.length : end;
      out.push({ t: "term", v: q.slice(i + 1, stop).trim() });
      i = stop + 1;
      continue;
    }
    let j = i;
    while (j < q.length && !/[\s()"]/.test(q[j]!)) j += 1;
    const w = q.slice(i, j);
    const up = w.toUpperCase();
    out.push(up === "AND" ? { t: "and", v: w } : up === "OR" ? { t: "or", v: w } : up === "NOT" ? { t: "not", v: w } : { t: "term", v: w });
    i = j;
  }
  return out.filter((x) => x.t !== "term" || x.v !== "");
}

type Node = { k: "term"; v: string } | { k: "and" | "or"; c: Node[] } | { k: "not"; c: Node };

function parse(tokens: Tok[]): Node | null {
  let pos = 0;
  const peek = () => tokens[pos];
  const primary = (): Node | null => {
    const tk = peek();
    if (!tk) return null;
    if (tk.t === "(") {
      pos += 1;
      const inner = orExpr();
      if (peek()?.t === ")") pos += 1;
      return inner;
    }
    if (tk.t === "term") { pos += 1; return { k: "term", v: tk.v }; }
    return null;
  };
  const notExpr = (): Node | null => {
    if (peek()?.t === "not") {
      pos += 1;
      const n = primary();
      return n ? { k: "not", c: n } : null;
    }
    return primary();
  };
  const andExpr = (): Node | null => {
    const parts: Node[] = [];
    for (;;) {
      const n = notExpr();
      if (!n) break;
      parts.push(n);
      if (peek()?.t === "and") { pos += 1; continue; }
      const nx = peek();
      if (nx && (nx.t === "term" || nx.t === "(" || nx.t === "not")) continue; // adjacent terms mean AND
      break;
    }
    return parts.length === 0 ? null : parts.length === 1 ? parts[0]! : { k: "and", c: parts };
  };
  function orExpr(): Node | null {
    const parts: Node[] = [];
    for (;;) {
      const n = andExpr();
      if (!n) break;
      parts.push(n);
      if (peek()?.t === "or") { pos += 1; continue; }
      break;
    }
    return parts.length === 0 ? null : parts.length === 1 ? parts[0]! : { k: "or", c: parts };
  }
  const root = orExpr();
  return pos >= tokens.length ? root : null; // anything left over means the query was not understood: leave it alone
}

/* ───────────────────────── clauses ───────────────────────── */

/** The top level of a search: terms that ALL must match, groups of which ANY may match, and exclusions. */
export interface Clauses {
  all: string[];
  any: string[][];
  not: string[];
}

const orTerms = (n: Node): string[] | null => (n.k === "or" && n.c.every((x) => x.k === "term") ? n.c.map((x) => (x as { v: string }).v) : n.k === "term" ? [n.v] : null);

/** Reads a Naukri Boolean query into clauses. Returns null when its shape is not a plain "A AND B AND (C OR D)" (then it is left as it is). */
export function readBoolean(query: string): Clauses | null {
  const root = parse(tokenize(query));
  if (!root) return null;
  const top = root.k === "and" ? root.c : [root];
  const out: Clauses = { all: [], any: [], not: [] };
  for (const n of top) {
    if (n.k === "term") out.all.push(n.v);
    else if (n.k === "not" && n.c.k === "term") out.not.push(n.c.v);
    else {
      const group = orTerms(n);
      if (!group) return null;
      out.any.push(group);
    }
  }
  return out.all.length + out.any.length === 0 ? null : out;
}

export function writeBoolean(c: Clauses): string {
  const parts = [...c.all.map(quote), ...c.any.filter((g) => g.length).map((g) => (g.length === 1 ? quote(g[0]!) : `(${g.map(quote).join(" OR ")})`))];
  return parts.join(" AND ") + c.not.map((t) => ` NOT ${quote(t)}`).join("");
}

/* ───────────────────────── the ladder ───────────────────────── */

/** The fields a relaxation may change (the same shape the extension's fill routine takes). Everything else is copied untouched. */
export interface RelaxableFill {
  booleanQuery?: string;
  allKeywords?: string[];
  anyKeywords?: string[];
  excludeKeywords?: string[];
  designations?: string[];
  education?: string;
  maxNoticeDays?: number | null;
  [more: string]: unknown;
}

export interface RelaxStep<F extends RelaxableFill = RelaxableFill> {
  level: number;
  /** One plain sentence for the activity log. */
  label: string;
  /** What this step removed compared with the search before it (keywords, filters). */
  dropped: string[];
  filters: F;
}

export interface RelaxOptions {
  /** "naukri" searches with one Boolean box, "shine" with separate all / any / exclude boxes. */
  site: "naukri" | "shine";
  /** The job's skills, strongest first (required, then preferred): decides which keywords survive a trim. */
  priority: readonly string[];
  /** The job title, the last-resort search. */
  title: string;
}

function rankOf(term: string, priority: readonly string[]): number {
  const f = fold(term);
  if (isGenericTerm(term)) return 5000;
  const at = priority.findIndex((p) => fold(p) === f);
  if (at >= 0) return at;
  const part = priority.findIndex((p) => fold(p).includes(f) || f.includes(fold(p)));
  return part >= 0 ? 500 + part : 1000;
}

/** The `n` strongest of a list, in their original order. */
function strongest(list: string[], n: number, priority: readonly string[]): string[] {
  const keep = new Set([...list.keys()].sort((a, b) => rankOf(list[a]!, priority) - rankOf(list[b]!, priority) || a - b).slice(0, n));
  return list.filter((_, i) => keep.has(i));
}

export function relaxLadder<F extends RelaxableFill>(base: F, opts: RelaxOptions): Array<RelaxStep<F>> {
  // Start from the keyword structure the site really uses.
  let cl: Clauses;
  if (opts.site === "naukri") {
    const read = readBoolean(base.booleanQuery ?? "");
    if (!read) return softOnly(base, opts); // an unusual query is not guessed at: only the soft filters are relaxed
    cl = read;
  } else {
    cl = { all: [...(base.allKeywords ?? [])], any: base.anyKeywords?.length ? [[...base.anyKeywords]] : [], not: [...(base.excludeKeywords ?? [])] };
  }
  if (cl.all.length + cl.any.flat().length === 0) return softOnly(base, opts);

  const steps: Array<RelaxStep<F>> = [];
  let cur = cl;
  let soft = { designations: base.designations ?? [], education: base.education ?? "", maxNoticeDays: base.maxNoticeDays ?? null };
  const render = (c: Clauses, s: typeof soft): F => {
    const anyFlat = c.any.flat();
    return {
      ...base,
      booleanQuery: opts.site === "naukri" ? writeBoolean(c) : writeBoolean({ ...c, not: [] }),
      allKeywords: opts.site === "shine" ? c.all : base.allKeywords,
      anyKeywords: opts.site === "shine" ? anyFlat : base.anyKeywords,
      excludeKeywords: opts.site === "shine" ? c.not : base.excludeKeywords,
      designations: s.designations,
      education: s.education,
      maxNoticeDays: s.maxNoticeDays,
    };
  };
  const same = (a: F, b: F) => JSON.stringify(a) === JSON.stringify(b);
  let last: F = render(cl, soft);
  const push = (label: string, dropped: string[], c: Clauses, s: typeof soft) => {
    const filters = render(c, s);
    if (same(filters, last)) { cur = c; soft = s; return; } // nothing changed: not worth a search
    steps.push({ level: steps.length + 1, label, dropped, filters });
    last = filters;
    cur = c;
    soft = s;
  };
  const without = (c: Clauses, keep: (t: string) => boolean): Clauses => ({ all: c.all.filter(keep), any: c.any.map((g) => g.filter(keep)).filter((g) => g.length), not: c.not });
  const diff = (a: Clauses, b: Clauses): string[] => {
    const left = new Set([...b.all, ...b.any.flat()].map(fold));
    return [...a.all, ...a.any.flat()].filter((t) => !left.has(fold(t)));
  };

  // 1. generic words
  const noGeneric = without(cur, (t) => !isGenericTerm(t));
  if (noGeneric.all.length + noGeneric.any.flat().length > 0) push("dropped generic words", diff(cur, noGeneric), noGeneric, soft);

  // 2. soft filters and exclusions
  const droppedFilters = [soft.designations.length ? "designation" : "", soft.education ? "education" : "", soft.maxNoticeDays !== null ? "notice period" : "", cur.not.length ? "exclude words" : ""].filter(Boolean);
  if (droppedFilters.length) push(`dropped the soft filters (${droppedFilters.join(", ")})`, droppedFilters, { ...cur, not: [] }, { designations: [], education: "", maxNoticeDays: null });

  // 3. keep only the job's strongest keywords, with fewer each time
  for (const [nAll, nAny] of [[3, 6], [2, 4], [1, 3]] as const) {
    const allKeep = strongest(cur.all, nAll, opts.priority);
    const anyKeep = cur.any.map((g) => strongest(g, nAny, opts.priority));
    const trimmed: Clauses = { all: allKeep, any: anyKeep, not: [] };
    push(`kept only the strongest keywords (${nAll} required, ${nAny} alternatives)`, diff(cur, trimmed), trimmed, soft);
  }

  // 4. the job title alone
  if (opts.title.trim()) push("searched the job title alone", diff(cur, { all: [opts.title], any: [], not: [] }), { all: [opts.title.trim()], any: [], not: [] }, soft);
  return steps;
}

function softOnly<F extends RelaxableFill>(base: F, opts: RelaxOptions): Array<RelaxStep<F>> {
  const dropped = [(base.designations ?? []).length ? "designation" : "", base.education ? "education" : "", (base.maxNoticeDays ?? null) !== null ? "notice period" : ""].filter(Boolean);
  const steps: Array<RelaxStep<F>> = [];
  if (dropped.length) steps.push({ level: 1, label: `dropped the soft filters (${dropped.join(", ")})`, dropped, filters: { ...base, designations: [], education: "", maxNoticeDays: null } });
  if (opts.title.trim()) {
    const prev = steps[0]?.filters ?? base;
    steps.push({ level: steps.length + 1, label: "searched the job title alone", dropped: ["all keywords"], filters: { ...prev, booleanQuery: quote(opts.title), allKeywords: [opts.title.trim()], anyKeywords: [], excludeKeywords: [] } });
  }
  return steps;
}
