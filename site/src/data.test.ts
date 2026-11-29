import { describe, expect, it } from "vitest";
import meta from "../fixtures/meta.json";
import taxonomy from "../fixtures/taxonomy.json";
import topics from "../fixtures/topics.json";
import edges from "../fixtures/edges.json";
import core from "../fixtures/ts_core.json";
import blindspots from "../fixtures/blindspots.json";
import type { BlindspotItem, CoreSeries, EdgesFile, Meta, Taxonomy, Topic } from "./types";
import { buildStore, missingLinks, strongestLinks, toPoints, totalsByYear } from "./data";
import { filterRows, toRows } from "./views/leaderboard";
import { wrapLabel } from "./views/network";
import { fmtGrowth, fmtRatio } from "./format";

// The committed sample bundle, written by the real pipeline.
const store = buildStore({
  meta: meta as unknown as Meta,
  taxonomy: taxonomy as unknown as Taxonomy,
  topics: topics as unknown as Topic[],
  edges: edges as unknown as EdgesFile,
  core: core as unknown as CoreSeries,
  blindspots: blindspots as unknown as { items: BlindspotItem[] },
});

describe("time series helpers", () => {
  it("converts to share of all works and flags provisional years", () => {
    const totals = new Map([
      [2024, 200],
      [2025, 400],
    ]);
    const pts = toPoints([2024, 2025], [50, 100], totals, [2025]);
    expect(pts).toEqual([
      { year: 2024, value: 0.25, provisional: false },
      { year: 2025, value: 0.25, provisional: true },
    ]);
  });

  it("guards against zero totals", () => {
    expect(toPoints([2024], [5], new Map([[2024, 0]]), [])[0].value).toBe(0);
  });

  it("indexes totals by year", () => {
    const t = totalsByYear(store.core);
    expect(t.get(store.core.years[0])).toBe(store.core.totals[0]);
  });
});

describe("sample data bundle", () => {
  it("has a node for every subfield in every file", () => {
    expect(store.subfields.length).toBeGreaterThan(200);
    for (const s of store.subfields) {
      expect(store.core.subfields[String(s.id)]).toHaveLength(store.core.years.length);
      expect(s.x).toBeGreaterThanOrEqual(0);
      expect(s.x).toBeLessThanOrEqual(1000);
    }
    for (const e of store.edges) {
      expect(store.subById.has(e.a) && store.subById.has(e.b)).toBe(true);
    }
  });

  it("does not flag Cognitive Neuroscience and Experimental Psychology as a blindspot", () => {
    // Spot check from the plan: a famously well-connected pair.
    const e = store.edgeByPair.get("2805-3205")!;
    expect(e.npmi).toBeGreaterThan(0.3);
    expect(missingLinks(store, 2805, 20).some((m) => m.a === 3205 || m.b === 3205)).toBe(false);
    expect(store.gapByPair.has("2805-3205")).toBe(false);
  });

  it("orders strongest links by npmi and missing links by gap score", () => {
    const strong = strongestLinks(store, 2805, 5);
    expect(strong.map((e) => e.npmi)).toEqual([...strong.map((e) => e.npmi)].sort((a, b) => b - a));
    const miss = missingLinks(store, 2805, 5);
    for (const m of miss) expect(m.exp!).toBeGreaterThan(m.npmi);
  });
});

describe("leaderboard rows", () => {
  const rows = toRows(store);

  it("covers every item and filters by type, field and text", () => {
    expect(rows).toHaveLength(store.items.length);
    const gaps = filterRows(rows, "gap", null, "");
    expect(gaps.every((r) => r.item.type === "gap")).toBe(true);
    const psych = filterRows(rows, "all", 32, "");
    expect(psych.every((r) => r.fields.includes(32))).toBe(true);
    const q = filterRows(rows, "all", null, "neurology");
    expect(q.length).toBeGreaterThan(0);
    expect(q.every((r) => (r.name + r.context).toLowerCase().includes("neurology"))).toBe(true);
  });
});

describe("formatting", () => {
  it("formats growth and ratios", () => {
    expect(fmtGrowth(0.034)).toBe("+3.4%/yr");
    expect(fmtGrowth(-0.098)).toBe("−9.8%/yr");
    expect(fmtGrowth(null)).toBe("n/a");
    expect(fmtRatio(376, 960)).toBe("0.39×");
    expect(fmtRatio(0, 10)).toBe("none");
  });

  it("wraps long labels into two balanced lines", () => {
    expect(wrapLabel("Computer Science", 20)).toEqual(["Computer Science"]);
    expect(wrapLabel("Biochemistry, Genetics and Molecular Biology", 20)).toEqual([
      "Biochemistry, Genetics",
      "and Molecular Biology",
    ]);
  });
});
