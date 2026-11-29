// Which fields a viewer has chosen to focus on, and what that means for each view.
//
//   chosen    the viewer's fields (null = everything)
//   visiting  fields outside the choice that the current selection touches; they're shown
//             so a search result or leaderboard row never opens onto an empty map
//   visible   chosen + visiting (or every field when nothing is chosen)

import * as d3 from "d3";
import type { Store } from "./data";
import { parseRef } from "./ids";
import type { AppState } from "./state";
import type { BlindspotItem } from "./types";

export interface Scope {
  chosen: Set<number> | null;
  visiting: Set<number>;
  visible: Set<number>;
}

/** Fields that a selection id ("sf2805", "p1-2", "T10077", "f28") belongs to. */
export function fieldsOfSel(store: Store, sel: string | null): number[] {
  const ref = parseRef(sel);
  if (!ref) return [];
  const ofSub = (id: number) => store.subById.get(id)?.field;
  const out: (number | undefined)[] = [];
  if (ref.kind === "field") out.push(ref.id);
  if (ref.kind === "subfield") out.push(ofSub(ref.id));
  if (ref.kind === "pair") out.push(ofSub(ref.a), ofSub(ref.b));
  if (ref.kind === "topic") {
    const t = store.topicById.get(ref.id);
    if (t) out.push(ofSub(t.sf));
  }
  return [...new Set(out.filter((f): f is number => f !== undefined))];
}

export function makeScope(store: Store, s: Pick<AppState, "fields" | "sel">): Scope {
  const all = store.fields.map((f) => f.id);
  if (!s.fields) return { chosen: null, visiting: new Set(), visible: new Set(all) };
  const chosen = new Set(s.fields);
  const visiting = new Set(fieldsOfSel(store, s.sel).filter((f) => !chosen.has(f)));
  return { chosen, visiting, visible: new Set([...chosen, ...visiting]) };
}

/** Does a leaderboard item touch the chosen fields? (A gap only needs one end inside.) */
export function itemInFields(store: Store, item: BlindspotItem, chosen: Set<number> | null): boolean {
  if (!chosen) return true;
  const field = (sf: number) => store.subById.get(sf)?.field ?? -1;
  if (item.type === "gap") return chosen.has(field(item.a)) || chosen.has(field(item.b));
  return chosen.has(field(item.subfield));
}

export interface Circle {
  id: number;
  x: number;
  y: number;
  r: number;
}

/**
 * Pull a subset of field nuclei together so a few chosen fields fill the map instead of
 * sitting far apart. Starts from the global positions (so the arrangement is familiar),
 * then lets the circles drift toward their centroid without overlapping.
 * Deterministic for the same input.
 */
export function packFields(circles: Circle[], pad = 18, ticks = 300): Map<number, { x: number; y: number }> {
  if (circles.length <= 1) {
    return new Map(circles.map((c) => [c.id, { x: 500, y: 500 }]));
  }
  const nodes = circles.map((c) => ({ ...c }));
  const cx = d3.mean(nodes, (n) => n.x)!;
  const cy = d3.mean(nodes, (n) => n.y)!;
  const sim = d3
    .forceSimulation(nodes)
    .force("x", d3.forceX(cx).strength(0.06))
    .force("y", d3.forceY(cy).strength(0.06))
    .force("collide", d3.forceCollide<(typeof nodes)[number]>((n) => n.r + pad).iterations(3))
    .stop();
  for (let i = 0; i < ticks; i++) sim.tick();
  // Centre the packed group in the 1000 x 1000 box.
  const x0 = d3.min(nodes, (n) => n.x - n.r)!;
  const x1 = d3.max(nodes, (n) => n.x + n.r)!;
  const y0 = d3.min(nodes, (n) => n.y - n.r)!;
  const y1 = d3.max(nodes, (n) => n.y + n.r)!;
  const dx = 500 - (x0 + x1) / 2;
  const dy = 500 - (y0 + y1) / 2;
  return new Map(nodes.map((n) => [n.id, { x: n.x + dx, y: n.y + dy }]));
}
