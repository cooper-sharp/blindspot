import { beforeEach, describe, expect, it, vi } from "vitest";
import meta from "../fixtures/meta.json";
import taxonomy from "../fixtures/taxonomy.json";
import topics from "../fixtures/topics.json";
import edges from "../fixtures/edges.json";
import core from "../fixtures/ts_core.json";
import blindspots from "../fixtures/blindspots.json";
import type { BlindspotItem, CoreSeries, EdgesFile, Meta, Taxonomy, Topic } from "./types";
import { buildStore } from "./data";
import { fieldsOfSel, itemInFields, makeScope, packFields } from "./scope";
import { loadSavedFields, saveFields } from "./prefs";
import { placeLabels } from "./views/network";

const store = buildStore({
  meta: meta as unknown as Meta,
  taxonomy: taxonomy as unknown as Taxonomy,
  topics: topics as unknown as Topic[],
  edges: edges as unknown as EdgesFile,
  core: core as unknown as CoreSeries,
  blindspots: blindspots as unknown as { items: BlindspotItem[] },
});

describe("scope", () => {
  it("finds the fields a selection touches", () => {
    expect(fieldsOfSel(store, "sf2805")).toEqual([28]); // Cognitive Neuroscience
    expect(fieldsOfSel(store, "f32")).toEqual([32]);
    expect(fieldsOfSel(store, "p2805-3205").sort()).toEqual([28, 32]);
    expect(fieldsOfSel(store, null)).toEqual([]);
  });

  it("shows everything when nothing is chosen", () => {
    const s = makeScope(store, { fields: null, sel: null });
    expect(s.chosen).toBeNull();
    expect(s.visible.size).toBe(store.fields.length);
  });

  it("adds a selection's outside fields as visitors", () => {
    const s = makeScope(store, { fields: [28], sel: "p2805-3205" });
    expect([...s.visiting]).toEqual([32]);
    expect([...s.visible].sort()).toEqual([28, 32]);
  });

  it("keeps a gap if either side is in the chosen fields", () => {
    const gap = store.items.find((i) => i.type === "gap" && i.a === 2805) ?? store.items.find((i) => i.type === "gap")!;
    const sides = fieldsOfSel(store, gap.type === "gap" ? `p${gap.a}-${gap.b}` : null);
    expect(itemInFields(store, gap, new Set([sides[0]]))).toBe(true);
    expect(itemInFields(store, gap, new Set([999]))).toBe(false);
    expect(itemInFields(store, gap, null)).toBe(true);
  });
});

describe("packFields", () => {
  const circles = [
    { id: 1, x: 100, y: 100, r: 80 },
    { id: 2, x: 900, y: 900, r: 60 },
    { id: 3, x: 900, y: 100, r: 40 },
  ];

  it("pulls distant nuclei together without overlap and centres them", () => {
    const pos = packFields(circles, 10);
    const pts = circles.map((c) => ({ ...c, ...pos.get(c.id)! }));
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
        expect(d).toBeGreaterThanOrEqual(pts[i].r + pts[j].r);
      }
    }
    const spread = Math.max(...pts.map((p) => p.x + p.r)) - Math.min(...pts.map((p) => p.x - p.r));
    expect(spread).toBeLessThan(600); // was ~1000 before packing
  });

  it("is deterministic and centres a single field", () => {
    expect([...packFields(circles)]).toEqual([...packFields(circles)]);
    expect(packFields([circles[0]]).get(1)).toEqual({ x: 500, y: 500 });
  });
});

describe("label placement", () => {
  it("keeps the highest-priority label when two would overlap", () => {
    const kept = placeLabels(
      [
        { id: 1, x: 0, y: 0, text: "Small subfield", priority: 1 },
        { id: 2, x: 5, y: 2, text: "Big subfield", priority: 10 },
        { id: 3, x: 0, y: 100, text: "Far away", priority: 0 },
      ],
      10,
    );
    expect([...kept].sort()).toEqual([2, 3]);
  });
});

describe("saved field choice", () => {
  // An in-memory Storage, so the test doesn't depend on which localStorage the runtime provides.
  const mem = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, String(v)),
    removeItem: (k: string) => void mem.delete(k),
    clear: () => mem.clear(),
  });
  beforeEach(() => mem.clear());

  it("distinguishes never chosen, everything, and a list", () => {
    expect(loadSavedFields()).toBeUndefined();
    saveFields(null);
    expect(loadSavedFields()).toBeNull();
    saveFields([28, 32]);
    expect(loadSavedFields()).toEqual([28, 32]);
    localStorage.setItem("blindspot.fields.v1", "{bad json");
    expect(loadSavedFields()).toBeUndefined();
  });
});

describe("saved field choice without storage", () => {
  it("falls back to asking again when storage throws", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    expect(() => saveFields([28])).not.toThrow();
    expect(loadSavedFields()).toBeUndefined();
    vi.unstubAllGlobals();
  });
});
