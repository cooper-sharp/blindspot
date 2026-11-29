// Shapes of the JSON bundle written by pipeline/blindspot/__main__.py.

export interface Meta {
  schema: number;
  built: string;
  years: [number, number];
  topic_years: [number, number];
  window: [number, number];
  provisional: number[];
  work_types: string[];
  growth: { span: number; smooth: number };
  scoring: Record<string, number>;
  works_in_window: number;
  limited_to_fields: number[] | null;
  partial: boolean;
  truncated_queries: number;
  api: { calls: number; cache_hits: number; cost_usd: number };
}

export interface Domain {
  id: number;
  name: string;
}

export interface Field {
  id: number;
  name: string;
  domain: number;
  x: number;
  y: number;
  r: number;
  works: number;
}

export interface Subfield {
  id: number;
  name: string;
  field: number;
  domain: number;
  desc: string;
  x: number;
  y: number;
  works: number;
  growth: number | null;
  complete: boolean;
}

export interface Taxonomy {
  domains: Domain[];
  fields: Field[];
  subfields: Subfield[];
}

export interface Topic {
  id: string;
  name: string;
  sf: number;
  kw: string[];
}

/** [a, b, O, E, npmi, sim, gapScore|null, expectedNpmi|null] */
export type EdgeRow = [number, number, number, number, number, number, number | null, number | null];

export interface EdgesFile {
  columns: string[];
  rows: EdgeRow[];
}

export interface Edge {
  a: number;
  b: number;
  O: number;
  E: number;
  npmi: number;
  sim: number;
  gap: number | null;
  exp: number | null;
}

export interface CoreSeries {
  years: number[];
  totals: number[];
  subfields: Record<string, number[]>;
  fields: Record<string, number[]>;
}

export interface SeriesFile {
  years: number[];
  series: Record<string, number[]>;
}

export interface BridgePaper {
  id: string;
  title: string;
  year: number | null;
  doi: string | null;
  cites: number;
}

export interface GapItem {
  type: "gap";
  a: number;
  b: number;
  score: number;
  O: number;
  E: number;
  npmi: number;
  sim: number;
  exp: number;
  trend: "closing" | "widening" | "stable";
  slope: number;
  bridges: BridgePaper[];
}

export interface TopicItem {
  type: "topic";
  topic: string;
  subfield: number;
  score: number;
  works: number;
  growth: number;
  neighbor_growth: number;
}

export type BlindspotItem = GapItem | TopicItem;
