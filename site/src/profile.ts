// A researcher's profile: themes (what they study) and methods (how they study it), each a
// facet of one or more synonymous phrases. Everything here is pure: it builds OpenAlex
// queries and turns counts into the grid, the rarest combinations and the topic fingerprint.
//
// Searches use `title_and_abstract.search`, which matches what a paper is about. Plain
// `search=` also matches full text, so "survey" would count papers that merely mention one.

import type { Store } from "./data";

export type FacetKind = "theme" | "method";

/** terms[0] is the label shown on the chip; the rest are synonyms, OR'd together. */
export type Facet = string[];

export interface Profile {
  themes: Facet[];
  methods: Facet[];
  /** Restrict to the scoring window (e.g. 2016–2025) instead of all years. */
  windowOnly: boolean;
}

export const MAX_THEMES = 4;
export const MAX_METHODS = 5;
export const MAX_TERMS = 6;
export const MAX_TERM_LEN = 60;
export const MIN_SIDE = 200; // both sides of a "least explored" combination need this many works
export const PAGE_SIZE = 20;

export const EMPTY_PROFILE: Profile = { themes: [], methods: [], windowOnly: false };

/** The user's own example: a decision neuroscientist studying reward with fMRI and surveys. */
export const EXAMPLE_PROFILE: Profile = {
  themes: [
    // Not "decision making": it matches 1.4M papers and drowns the theme.
    ["decision neuroscience", "neuroeconomics", "value-based decision"],
    ["reward processing", "reward anticipation", "reward sensitivity", "reward prediction error"],
  ],
  methods: [
    ["monetary incentive", "monetary reward", "monetary incentive delay", "gambling task"],
    ["fMRI", "functional MRI", "functional magnetic resonance imaging"],
    ["survey", "questionnaire", "self-report"],
  ],
  windowOnly: false,
};

// ------------------------------------------------------------------ terms

/**
 * Make a phrase safe inside an OpenAlex filter value: commas would end the filter, quotes,
 * brackets and pipes would change the query, and bare AND/OR/NOT would become operators.
 */
export function sanitizeTerm(raw: string): string {
  return raw
    .replace(/[,"()|:\\]/g, " ")
    .replace(/\p{Cc}/gu, " ")
    .replace(/\b(AND|OR|NOT)\b/g, (m) => m.toLowerCase())
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TERM_LEN)
    .trim();
}

export function cleanFacet(terms: string[]): Facet {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of terms) {
    const s = sanitizeTerm(t);
    if (s && !seen.has(s.toLowerCase())) {
      seen.add(s.toLowerCase());
      out.push(s);
    }
    if (out.length >= MAX_TERMS) break;
  }
  return out;
}

export function cleanProfile(p: Profile): Profile {
  const clean = (fs: Facet[], max: number) => fs.map(cleanFacet).filter((f) => f.length).slice(0, max);
  return { themes: clean(p.themes, MAX_THEMES), methods: clean(p.methods, MAX_METHODS), windowOnly: p.windowOnly };
}

export const facetLabel = (f: Facet) => f[0] ?? "";

/** `("a" OR "b")`, or `"a"` for a single term. */
export function facetExpr(f: Facet): string {
  const quoted = f.map((t) => `"${t}"`);
  return quoted.length === 1 ? quoted[0] : `(${quoted.join(" OR ")})`;
}

export const andExpr = (fs: Facet[]) => fs.map(facetExpr).join(" AND ");
export const orExpr = (fs: Facet[]) => (fs.length === 1 ? facetExpr(fs[0]) : `(${fs.flatMap((f) => f.map((t) => `"${t}"`)).join(" OR ")})`);

// ---------------------------------------------------------------- queries

export interface QueryContext {
  workTypes: string[];
  window: [number, number];
  lastYear: number; // last full year in the data build
}

export type Params = Record<string, string>;

function filters(p: Profile, ctx: QueryContext, expr: string, extra: string[] = []): string {
  const parts = [`title_and_abstract.search:${expr}`, `type:${ctx.workTypes.join("|")}`, ...extra];
  if (p.windowOnly) parts.push(`publication_year:${ctx.window[0]}-${ctx.window[1]}`);
  return parts.join(",");
}

/** Count plus topic breakdown in one query (same price as a bare count). */
export const topicsQuery = (p: Profile, ctx: QueryContext, expr: string): Params => ({
  filter: filters(p, ctx, expr),
  group_by: "topics.id",
  per_page: "200",
});

/** Just the number of matching works. */
export const countQuery = (p: Profile, ctx: QueryContext, expr: string): Params => ({
  filter: filters(p, ctx, expr),
  per_page: "1",
  select: "id",
});

export const yearsQuery = (p: Profile, ctx: QueryContext, expr: string): Params => ({
  filter: filters(p, ctx, expr),
  group_by: "publication_year",
});

export type PaperTab = "best" | "cited" | "recent" | "reviews";
export const PAPER_TABS: [PaperTab, string][] = [
  ["best", "Best match"],
  ["cited", "Most cited"],
  ["recent", "Recent"],
  ["reviews", "Reviews"],
];

const PAPER_FIELDS = "id,display_name,publication_year,doi,cited_by_count,primary_location,open_access,authorships";

export function papersQuery(p: Profile, ctx: QueryContext, expr: string, tab: PaperTab, page: number): Params {
  const extra: string[] = [];
  if (tab === "recent") extra.push(`publication_year:${ctx.lastYear - 1}-${ctx.lastYear + 1}`);
  const params: Params = {
    filter: filters(p, ctx, expr, extra),
    sort: tab === "cited" ? "cited_by_count:desc" : "relevance_score:desc",
    per_page: String(PAGE_SIZE),
    page: String(page),
    select: PAPER_FIELDS,
  };
  if (tab === "reviews") params.filter = params.filter.replace(/type:[^,]+/, "type:review");
  return params;
}

// ------------------------------------------------------------------- grid

export interface GridAxis {
  id: string; // "t0", "t1", "all", "m0"...
  label: string;
  expr: string;
}

export interface GridPlan {
  rows: GridAxis[];
  cols: GridAxis[];
  /** Cells to count. For theme × theme only the upper triangle is asked. */
  cells: { row: string; col: string; expr: string }[];
  mode: "theme-method" | "theme-theme";
}

export function planGrid(p: Profile): GridPlan {
  const themes = p.themes.map((f, i) => ({ id: `t${i}`, label: facetLabel(f), expr: facetExpr(f), facet: f }));
  if (p.methods.length) {
    const rows: GridAxis[] = themes.map(({ id, label, expr }) => ({ id, label, expr }));
    if (p.themes.length > 1) rows.push({ id: "all", label: "All themes together", expr: andExpr(p.themes) });
    const cols = p.methods.map((f, i) => ({ id: `m${i}`, label: facetLabel(f), expr: facetExpr(f) }));
    const cells = rows.flatMap((r) => cols.map((c) => ({ row: r.id, col: c.id, expr: `${r.expr} AND ${c.expr}` })));
    return { rows, cols, cells, mode: "theme-method" };
  }
  const axes = themes.map(({ id, label, expr }) => ({ id, label, expr }));
  const cells = [];
  for (let i = 0; i < axes.length; i++) {
    for (let j = i + 1; j < axes.length; j++) {
      cells.push({ row: axes[i].id, col: axes[j].id, expr: `${axes[i].expr} AND ${axes[j].expr}` });
    }
  }
  return { rows: axes, cols: axes, cells, mode: "theme-theme" };
}

/** Searches a full run makes: one per facet, the themes together, every grid cell, first page of papers. */
export function estimateSearches(p: Profile): number {
  const grid = planGrid(p);
  const core = p.themes.length > 1 ? 1 : 0;
  return p.themes.length + p.methods.length + core + grid.cells.length + (p.themes.length ? 1 : 0);
}

export interface Cell {
  row: string;
  col: string;
  n: number | null;
  rowN: number | null;
  colN: number | null;
  /** share of the row's works that also match the column */
  share: number | null;
  /** n / min(rowN, colN): how much the smaller literature overlaps the other */
  overlap: number | null;
}

export function computeCells(plan: GridPlan, counts: Map<string, number>, cellCounts: Map<string, number>): Cell[] {
  return plan.cells.map(({ row, col }) => {
    const n = cellCounts.get(`${row}|${col}`) ?? null;
    const rowN = counts.get(row) ?? null;
    const colN = counts.get(col) ?? null;
    const share = n !== null && rowN ? n / rowN : null;
    const overlap = n !== null && rowN && colN ? n / Math.min(rowN, colN) : null;
    return { row, col, n, rowN, colN, share, overlap };
  });
}

export interface Lead {
  cell: Cell;
  /** The same method's typical share in the comparison rows. */
  peerShare: number;
  peers: string[];
  ratio: number;
}

const median = (xs: number[]) => {
  const v = [...xs].sort((a, b) => a - b);
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

/**
 * The least explored combinations, judged within the profile itself: a theme uses a method
 * much less often than the visitor's other themes do (or, for "All themes together", than
 * each theme does alone). Comparing shares within one row keeps big, broad facets from
 * looking like gaps just because they're big. A chance baseline would call every pair here
 * over-connected, since all facets come from one neighbourhood.
 */
export function leastExplored(plan: GridPlan, cells: Cell[], k = 3, minSide = MIN_SIDE, threshold = 0.5): Lead[] {
  if (plan.mode !== "theme-method") return [];
  const themeRows = plan.rows.map((r) => r.id).filter((id) => id !== "all");
  if (themeRows.length < 2) return [];
  const byKey = new Map(cells.map((c) => [`${c.row}|${c.col}`, c]));
  const leads: Lead[] = [];
  for (const cell of cells) {
    if (cell.share === null || (cell.rowN ?? 0) < minSide || (cell.colN ?? 0) < minSide) continue;
    const peers = cell.row === "all" ? themeRows : themeRows.filter((t) => t !== cell.row);
    const peerShares = peers
      .map((p) => byKey.get(`${p}|${cell.col}`))
      .filter((c): c is Cell => !!c && c.share !== null && (c.rowN ?? 0) >= minSide)
      .map((c) => c.share!);
    if (!peerShares.length) continue;
    const peerShare = median(peerShares);
    if (peerShare <= 0) continue;
    const ratio = cell.share / peerShare;
    if (ratio <= threshold) leads.push({ cell, peerShare, peers, ratio });
  }
  return leads.sort((a, b) => a.ratio - b.ratio).slice(0, k);
}

/** A theme matching vastly more papers than the others usually has an over-broad synonym. */
export function broadTheme(plan: GridPlan, counts: Map<string, number>, factor = 20): string | null {
  const rows = plan.rows.filter((r) => r.id !== "all" && r.id.startsWith("t"));
  const ns = rows.map((r) => ({ r, n: counts.get(r.id) })).filter((x): x is { r: GridAxis; n: number } => x.n !== undefined && x.n > 0);
  if (ns.length < 2) return null;
  const max = ns.reduce((a, b) => (b.n > a.n ? b : a));
  const min = Math.min(...ns.map((x) => x.n));
  return max.n >= factor * min ? max.r.label : null;
}

// ------------------------------------------------------------ fingerprint

export interface GroupRow {
  key: string;
  key_display_name?: string;
  count: number;
}

export interface Fingerprint {
  total: number;
  topics: { id: string; name: string; count: number; share: number; subfield: number | null }[];
  /** subfield id -> share of topic assignments */
  subfields: Map<number, number>;
  fields: { id: number; share: number }[];
}

/**
 * Where a literature sits: its topics, rolled up to subfields and fields with the data
 * build's taxonomy. Works can carry up to three topics, so shares are of topic assignments.
 */
export function fingerprint(groups: GroupRow[], store: Pick<Store, "topicById" | "subById">): Fingerprint {
  const rows = groups
    .map((g) => ({ id: String(g.key).split("/").pop() ?? "", name: g.key_display_name ?? "", count: g.count }))
    .filter((g) => /^T\d+$/.test(g.id));
  const total = rows.reduce((s, r) => s + r.count, 0) || 1;
  const subfields = new Map<number, number>();
  const fields = new Map<number, number>();
  const topics = rows.map((r) => {
    const t = store.topicById.get(r.id);
    const sf = t ? t.sf : null;
    const share = r.count / total;
    if (sf !== null) {
      subfields.set(sf, (subfields.get(sf) ?? 0) + share);
      const f = store.subById.get(sf)?.field;
      if (f !== undefined) fields.set(f, (fields.get(f) ?? 0) + share);
    }
    return { id: r.id, name: t?.name ?? r.name, count: r.count, share, subfield: sf };
  });
  return {
    total,
    topics: topics.sort((a, b) => b.count - a.count),
    subfields,
    fields: [...fields].map(([id, share]) => ({ id, share })).sort((a, b) => b.share - a.share),
  };
}

/** The fields covering most of a fingerprint (at most `max`), for "See your neighbourhood on the map". */
export function mainFields(fp: Fingerprint, cover = 0.8, max = 4): number[] {
  const out: number[] = [];
  let acc = 0;
  for (const f of fp.fields) {
    if (out.length >= max || (acc >= cover && out.length)) break;
    out.push(f.id);
    acc += f.share;
  }
  return out.sort((a, b) => a - b);
}

// -------------------------------------------------------------- URL form

/** `theme=fMRI|functional MRI` style params; terms can't contain `|` after sanitising. */
export function facetsToParams(p: Profile, params: URLSearchParams): void {
  for (const f of p.themes) params.append("theme", f.join("|"));
  for (const f of p.methods) params.append("method", f.join("|"));
  if (p.windowOnly) params.set("window", "1");
}

export function facetsFromParams(params: URLSearchParams): Profile {
  return cleanProfile({
    themes: params.getAll("theme").map((v) => v.split("|")),
    methods: params.getAll("method").map((v) => v.split("|")),
    windowOnly: params.get("window") === "1",
  });
}

export const isEmptyProfile = (p: Profile) => !p.themes.length && !p.methods.length;
