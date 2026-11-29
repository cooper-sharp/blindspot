import type {
  BlindspotItem,
  CoreSeries,
  Domain,
  Edge,
  EdgesFile,
  Field,
  GapItem,
  Meta,
  SeriesFile,
  Subfield,
  Taxonomy,
  Topic,
  TopicItem,
} from "./types";
import { pairKey } from "./ids";

const DATA_URL = "./data/";

async function getJSON<T>(name: string): Promise<T> {
  const res = await fetch(DATA_URL + name);
  if (!res.ok) throw new Error(`Could not load ${name} (HTTP ${res.status})`);
  return (await res.json()) as T;
}

export interface Store {
  meta: Meta;
  domains: Domain[];
  fields: Field[];
  subfields: Subfield[];
  topics: Topic[];
  edges: Edge[];
  core: CoreSeries;
  items: BlindspotItem[];
  domainById: Map<number, Domain>;
  fieldById: Map<number, Field>;
  subById: Map<number, Subfield>;
  topicById: Map<string, Topic>;
  edgesBySub: Map<number, Edge[]>;
  edgeByPair: Map<string, Edge>;
  gapByPair: Map<string, GapItem>;
  topicItemById: Map<string, TopicItem>;
  topicSeries: () => Promise<SeriesFile>;
  pairSeries: () => Promise<SeriesFile>;
}

export function edgesFromFile(f: EdgesFile): Edge[] {
  return f.rows.map(([a, b, O, E, npmi, sim, gap, exp]) => ({ a, b, O, E, npmi, sim, gap, exp }));
}

function lazy<T>(name: string): () => Promise<T> {
  let p: Promise<T> | null = null;
  return () => (p ??= getJSON<T>(name));
}

export function buildStore(parts: {
  meta: Meta;
  taxonomy: Taxonomy;
  topics: Topic[];
  edges: EdgesFile;
  core: CoreSeries;
  blindspots: { items: BlindspotItem[] };
}): Store {
  const { meta, taxonomy, topics, core } = parts;
  const edges = edgesFromFile(parts.edges);
  const edgesBySub = new Map<number, Edge[]>();
  const edgeByPair = new Map<string, Edge>();
  for (const e of edges) {
    edgeByPair.set(pairKey(e.a, e.b), e);
    for (const s of [e.a, e.b]) {
      let list = edgesBySub.get(s);
      if (!list) edgesBySub.set(s, (list = []));
      list.push(e);
    }
  }
  const items = parts.blindspots.items;
  const gapByPair = new Map<string, GapItem>();
  const topicItemById = new Map<string, TopicItem>();
  for (const it of items) {
    if (it.type === "gap") gapByPair.set(pairKey(it.a, it.b), it);
    else topicItemById.set(it.topic, it);
  }
  return {
    meta,
    domains: taxonomy.domains,
    fields: taxonomy.fields,
    subfields: taxonomy.subfields,
    topics,
    edges,
    core,
    items,
    domainById: new Map(taxonomy.domains.map((d) => [d.id, d])),
    fieldById: new Map(taxonomy.fields.map((f) => [f.id, f])),
    subById: new Map(taxonomy.subfields.map((s) => [s.id, s])),
    topicById: new Map(topics.map((t) => [t.id, t])),
    edgesBySub,
    edgeByPair,
    gapByPair,
    topicItemById,
    topicSeries: lazy<SeriesFile>("ts_topics.json"),
    pairSeries: lazy<SeriesFile>("ts_pairs.json"),
  };
}

export async function loadStore(): Promise<Store> {
  const [meta, taxonomy, topics, edges, core, blindspots] = await Promise.all([
    getJSON<Meta>("meta.json"),
    getJSON<Taxonomy>("taxonomy.json"),
    getJSON<Topic[]>("topics.json"),
    getJSON<EdgesFile>("edges.json"),
    getJSON<CoreSeries>("ts_core.json"),
    getJSON<{ items: BlindspotItem[] }>("blindspots.json"),
  ]);
  return buildStore({ meta, taxonomy, topics, edges, core, blindspots });
}

/** The other end of an edge. */
export const other = (e: Edge, id: number) => (e.a === id ? e.b : e.a);

/** A subfield's strongest positive links, by npmi. */
export function strongestLinks(store: Store, id: number, k: number): Edge[] {
  return (store.edgesBySub.get(id) ?? [])
    .filter((e) => e.O > 0 && e.npmi > 0)
    .sort((x, y) => y.npmi - x.npmi)
    .slice(0, k);
}

/** A subfield's pairs whose link is weaker than similar pairs' (scored gaps), most blind first. */
export function missingLinks(store: Store, id: number, k: number): Edge[] {
  return (store.edgesBySub.get(id) ?? [])
    .filter((e) => e.gap !== null && e.exp !== null && e.exp > e.npmi)
    .sort((x, y) => (y.gap ?? 0) - (x.gap ?? 0))
    .slice(0, k);
}

export interface Point {
  year: number;
  value: number;
  provisional: boolean;
}

/** Turn a yearly array into points, optionally as a share of all works that year. */
export function toPoints(
  years: number[],
  values: number[],
  totals: Map<number, number> | null,
  provisional: number[],
): Point[] {
  const prov = new Set(provisional);
  return years.map((year, i) => {
    const raw = values[i] ?? 0;
    const total = totals?.get(year) ?? 0;
    return {
      year,
      value: totals ? (total > 0 ? raw / total : 0) : raw,
      provisional: prov.has(year),
    };
  });
}

export function totalsByYear(core: CoreSeries): Map<number, number> {
  return new Map(core.years.map((y, i) => [y, core.totals[i]]));
}
