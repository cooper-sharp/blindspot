import * as d3 from "d3";
import type { Store } from "../data";
import { missingLinks, other, strongestLinks } from "../data";
import { domainVar } from "../colors";
import { el, fmtCount, fmtGrowth, fmtRatio } from "../format";
import { parseRef, pairKey, pairRef, sfRef } from "../ids";
import { makeScope, packFields, type Scope } from "../scope";
import type { AppState, StateStore } from "../state";
import type { Edge, Field, GapItem, Subfield } from "../types";

const BOX = 1000;
const BASE_EDGES_PER_NODE = 3;
const HIGHLIGHT_EDGES = 8;
const OVERLAY_GAPS = 40;
const LABEL_ZOOM = 2.2;

interface GapLink {
  a: number;
  b: number;
  score: number;
  O: number;
  E: number;
}

interface Pt {
  x: number;
  y: number;
}

/** Split a label into at most two lines near the middle word boundary. */
export function wrapLabel(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const words = text.split(" ");
  let best = [text];
  let bestScore = Infinity;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(" ");
    const b = words.slice(i).join(" ");
    const score = Math.max(a.length, b.length);
    if (score < bestScore) {
      bestScore = score;
      best = [a, b];
    }
  }
  return best;
}

/**
 * Greedy label placement: keep labels in priority order, skipping any whose estimated box
 * would overlap one already kept. Boxes are in map units; text width is estimated from length.
 */
export function placeLabels(
  items: { id: number; x: number; y: number; text: string; priority: number }[],
  fontSize: number,
): Set<number> {
  const kept: [number, number, number, number][] = [];
  const out = new Set<number>();
  for (const it of [...items].sort((a, b) => b.priority - a.priority)) {
    const w = it.text.length * fontSize * 0.56;
    const h = fontSize * 1.25;
    const box: [number, number, number, number] = [it.x, it.y - h / 2, it.x + w, it.y + h / 2];
    if (kept.some((k) => box[0] < k[2] && box[2] > k[0] && box[1] < k[3] && box[3] > k[1])) continue;
    kept.push(box);
    out.add(it.id);
  }
  return out;
}

/** A gently curved path between two points, so dashed gaps don't sit on top of straight links. */
function curve(s: Pt, t: Pt): string {
  const mx = (s.x + t.x) / 2;
  const my = (s.y + t.y) / 2;
  const dx = t.x - s.x;
  const dy = t.y - s.y;
  const bend = 0.12;
  return `M${s.x},${s.y} Q${mx - dy * bend},${my + dx * bend} ${t.x},${t.y}`;
}

export class NetworkView {
  private svg: d3.Selection<SVGSVGElement, unknown, null, undefined>;
  private zoomLayer: d3.Selection<SVGGElement, unknown, null, undefined>;
  private layers: Record<string, d3.Selection<SVGGElement, unknown, null, undefined>> = {};
  private zoom: d3.ZoomBehavior<SVGSVGElement, unknown>;
  private k = 1;
  private tooltip: HTMLDivElement;
  private hovered: number | null = null;
  private showEdges = true;
  private showOthers = false;
  private selFromMap: string | null = null;
  private rScale: d3.ScalePower<number, number>;
  private baseEdges: Edge[];
  private gapItems: GapItem[];
  private bsButton: HTMLButtonElement;
  private othersButton: HTMLButtonElement;
  private scope: Scope;
  private layoutKey = "";
  private profile: Map<number, number> | null = null;
  private showProfile = true;
  private profileButton: HTMLButtonElement;
  private profileLegend: HTMLElement;
  private fpos = new Map<number, Pt & { r: number }>();
  private spos = new Map<number, Pt>();

  constructor(
    private root: HTMLElement,
    private store: Store,
    private state: StateStore,
  ) {
    const maxWorks = d3.max(store.subfields, (s) => s.works) ?? 1;
    this.rScale = d3.scaleSqrt().domain([0, maxWorks]).range([2.2, 13]);

    // Each subfield's strongest few links make the always-on web of connections.
    const seen = new Set<string>();
    this.baseEdges = [];
    for (const s of store.subfields) {
      for (const e of strongestLinks(store, s.id, BASE_EDGES_PER_NODE)) {
        const key = pairKey(e.a, e.b);
        if (!seen.has(key)) {
          seen.add(key);
          this.baseEdges.push(e);
        }
      }
    }
    this.gapItems = store.items.filter((i): i is GapItem => i.type === "gap");

    root.classList.add("map-card", "card");
    this.svg = d3
      .select(root)
      .append("svg")
      .attr("class", "map-svg")
      .attr("viewBox", `0 0 ${BOX} ${BOX}`)
      .attr("preserveAspectRatio", "xMidYMid meet")
      .attr("role", "img")
      .attr(
        "aria-label",
        "Network map of research fields and subfields. Use search or the Blindspots tab for a keyboard-friendly list.",
      );
    this.svg
      .append("rect")
      .attr("width", BOX)
      .attr("height", BOX)
      .attr("fill", "transparent")
      .on("click", () => this.state.set({ sel: null }));
    this.zoomLayer = this.svg.append("g");
    for (const name of ["nuclei", "halos", "edges", "gaps", "nodes", "rings", "labels", "fieldLabels"]) {
      this.layers[name] = this.zoomLayer.append("g").attr("class", `layer-${name}`);
    }

    this.zoom = d3
      .zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.7, 10])
      .on("zoom", (ev: d3.D3ZoomEvent<SVGSVGElement, unknown>) => {
        this.zoomLayer.attr("transform", ev.transform.toString());
        const zoomed = Math.abs(ev.transform.k - this.k) > 1e-3;
        this.k = ev.transform.k;
        if (zoomed) this.restyle();
      });
    this.svg.call(this.zoom).on("dblclick.zoom", null);

    this.tooltip = el("div", { class: "tooltip", role: "status" });
    this.tooltip.hidden = true;
    root.append(this.tooltip);

    this.bsButton = el("button", { class: "chip", type: "button" }, "Blindspot links");
    this.bsButton.addEventListener("click", () => this.state.set({ bs: !this.state.get().bs }));
    const edgesButton = el("button", { class: "chip", type: "button", "aria-pressed": "true" }, "Strongest links");
    edgesButton.addEventListener("click", () => {
      this.showEdges = !this.showEdges;
      edgesButton.setAttribute("aria-pressed", String(this.showEdges));
      this.render();
    });
    this.othersButton = el(
      "button",
      { class: "chip", type: "button", "aria-pressed": "false", title: "Show the fields you didn't choose, faded" },
      "Other fields",
    );
    this.othersButton.addEventListener("click", () => {
      this.showOthers = !this.showOthers;
      this.relayout(true);
      this.fitVisible();
    });
    this.profileButton = el(
      "button",
      { class: "chip", type: "button", "aria-pressed": "true", title: "Highlight the subfields your research profile touches" },
      "My profile",
    );
    this.profileButton.hidden = true;
    this.profileButton.addEventListener("click", () => {
      this.showProfile = !this.showProfile;
      this.profileButton.setAttribute("aria-pressed", String(this.showProfile));
      this.render();
    });
    root.append(el("div", { class: "map-controls" }, this.profileButton, this.bsButton, edgesButton, this.othersButton));
    this.profileLegend = el("div", { class: "legend-row" }, el("span", { class: "halo-key" }), "Your research profile");
    this.profileLegend.hidden = true;

    const zoomBtn = (label: string, text: string, fn: () => void) => {
      const b = el("button", { class: "btn square", type: "button", "aria-label": label, title: label }, text);
      b.addEventListener("click", fn);
      return b;
    };
    root.append(
      el(
        "div",
        { class: "map-zoom" },
        zoomBtn("Zoom in", "+", () => this.svg.transition().duration(250).call(this.zoom.scaleBy, 1.6)),
        zoomBtn("Zoom out", "−", () => this.svg.transition().duration(250).call(this.zoom.scaleBy, 1 / 1.6)),
        zoomBtn("Fit to view", "⤢", () => this.fitVisible()),
      ),
    );
    const legend = this.legend();
    legend.prepend(this.profileLegend);
    root.append(legend);
    new ResizeObserver(() => this.restyle()).observe(root);

    this.scope = makeScope(store, state.get());
    this.drawStatic();
    this.relayout(false);
  }

  // ------------------------------------------------------------------ layout

  /** Positions for the current scope: the global layout, or the visible fields packed together. */
  private computeLayout(): boolean {
    const { store, scope } = this;
    const packed = scope.chosen !== null && !this.showOthers;
    const key = packed ? [...scope.visible].sort((a, b) => a - b).join(",") : "all";
    if (key === this.layoutKey) return false;
    this.layoutKey = key;

    store.fields.forEach((f) => this.fpos.set(f.id, { x: f.x, y: f.y, r: f.r }));
    if (packed) {
      const circles = store.fields.filter((f) => scope.visible.has(f.id));
      for (const [id, p] of packFields(circles)) this.fpos.set(id, { ...p, r: store.fieldById.get(id)!.r });
    }
    for (const s of store.subfields) {
      const f = store.fieldById.get(s.field);
      const c = this.fpos.get(s.field);
      // Subfields keep their place inside their nucleus wherever the nucleus moves.
      this.spos.set(s.id, f && c ? { x: c.x + (s.x - f.x), y: c.y + (s.y - f.y) } : { x: s.x, y: s.y });
    }
    return true;
  }

  private relayout(animate: boolean): void {
    this.computeLayout();
    const dur = animate ? 550 : 0;
    const t = <E extends d3.BaseType, D>(sel: d3.Selection<E, D, SVGGElement, unknown>) =>
      sel.transition().duration(dur).ease(d3.easeCubicInOut);
    t(this.layers.nuclei.selectAll<SVGCircleElement, Field>("circle"))
      .attr("cx", (f) => this.fpos.get(f.id)!.x)
      .attr("cy", (f) => this.fpos.get(f.id)!.y);
    t(this.layers.nodes.selectAll<SVGCircleElement, Subfield>("circle"))
      .attr("cx", (s) => this.spos.get(s.id)!.x)
      .attr("cy", (s) => this.spos.get(s.id)!.y);
    this.layers.labels
      .selectAll<SVGTextElement, Subfield>("text")
      .attr("x", (s) => this.spos.get(s.id)!.x)
      .attr("y", (s) => this.spos.get(s.id)!.y);
    this.othersButton.setAttribute("aria-pressed", String(this.showOthers));
    this.restyle();
  }

  /** Is a field drawn at all, and is it a faded "other" field? */
  private fieldShown(id: number): boolean {
    return this.showOthers || this.scope.visible.has(id);
  }

  private fieldGhost(id: number): boolean {
    return this.scope.chosen !== null && !this.scope.visible.has(id);
  }

  private subShown(id: number): boolean {
    const s = this.store.subById.get(id);
    return !!s && this.fieldShown(s.field);
  }

  fitVisible(animate = true): void {
    const ids = [...this.scope.visible];
    const circles = ids.map((id) => this.fpos.get(id)!).filter(Boolean);
    if (!circles.length || this.scope.chosen === null) {
      this.svg.transition().duration(animate ? 450 : 0).call(this.zoom.transform, d3.zoomIdentity);
      return;
    }
    const x0 = d3.min(circles, (c) => c.x - c.r)!;
    const x1 = d3.max(circles, (c) => c.x + c.r)!;
    const y0 = d3.min(circles, (c) => c.y - c.r)! - 30; // room for the labels above nuclei
    const y1 = d3.max(circles, (c) => c.y + c.r)!;
    this.zoomToBox(x0, x1, y0, y1, 0.86, animate ? 550 : 0);
  }

  private zoomToBox(x0: number, x1: number, y0: number, y1: number, fill: number, dur: number): void {
    const node = this.svg.node();
    const w = node?.clientWidth || BOX;
    const h = node?.clientHeight || BOX;
    // The viewBox is "meet"-fitted, so the visible area in map units depends on the aspect ratio.
    const visW = (BOX * w) / Math.min(w, h);
    const visH = (BOX * h) / Math.min(w, h);
    const k = Math.max(0.7, Math.min(4, fill * Math.min(visW / Math.max(x1 - x0, 1), visH / Math.max(y1 - y0, 1))));
    const t = d3.zoomIdentity
      .translate(BOX / 2, BOX / 2)
      .scale(k)
      .translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
    this.svg.transition().duration(dur).call(this.zoom.transform, t);
  }

  // ------------------------------------------------------------------ static

  private legend(): HTMLElement {
    const box = el("div", { class: "legend", "aria-label": "Legend" });
    for (const d of this.store.domains) {
      const sw = el("span", { class: "swatch" });
      sw.style.background = domainVar(d.id);
      box.append(el("div", { class: "legend-row" }, sw, d.name));
    }
    box.append(el("div", { class: "legend-row" }, el("span", { class: "dash-key" }), "Missing link (blindspot)"));
    const [w0, w1] = this.store.meta.window;
    box.append(el("div", { class: "legend-row faint" }, `Dot size: works ${w0}–${w1}`));
    return box;
  }

  private drawStatic(): void {
    const { store } = this;
    const fieldsBySize = [...store.fields].sort((a, b) => b.r - a.r);
    this.layers.nuclei
      .selectAll<SVGCircleElement, Field>("circle")
      .data(fieldsBySize, (f) => String(f.id))
      .join("circle")
      .attr("class", "nucleus")
      .attr("r", (f) => f.r)
      .style("fill", (f) => domainVar(f.domain))
      .style("stroke", (f) => domainVar(f.domain))
      .on("click", (ev: MouseEvent, f) => {
        ev.stopPropagation();
        this.selectFromMap(`f${f.id}`);
      })
      .on("pointermove", (ev: PointerEvent, f) => {
        if (this.hovered !== null) return;
        this.showTip(ev, f.name, [
          store.domainById.get(f.domain)?.name ?? "",
          `${fmtCount(f.works)} works ${store.meta.window[0]}–${store.meta.window[1]}`,
          this.fieldGhost(f.id) ? "Not in your fields" : "",
        ]);
      })
      .on("pointerleave", () => this.hideTip());

    this.layers.fieldLabels
      .selectAll<SVGTextElement, Field>("text")
      .data(store.fields, (f) => String(f.id))
      .join("text")
      .attr("class", "field-label")
      .attr("text-anchor", "middle")
      .each(function (f) {
        // Long names wrap onto two lines so neighbouring nuclei labels don't collide.
        const lines = wrapLabel(f.name, 20);
        d3.select(this)
          .selectAll("tspan")
          .data(lines)
          .join("tspan")
          .attr("dy", (_l, i) => (i === 0 ? `${-(lines.length - 1) * 1.1}em` : "1.1em"))
          .text((l) => l);
      });

    this.layers.nodes
      .selectAll<SVGCircleElement, Subfield>("circle")
      .data(store.subfields, (s) => String(s.id))
      .join("circle")
      .attr("class", (s) => (s.works > 0 ? "node" : "node empty"))
      .style("fill", (s) => domainVar(s.domain))
      .on("click", (ev: MouseEvent, s) => {
        ev.stopPropagation();
        this.selectFromMap(sfRef(s.id));
      })
      .on("pointerenter", (_ev, s) => {
        this.hovered = s.id;
        this.render();
      })
      .on("pointermove", (ev: PointerEvent, s) => {
        const f = store.fieldById.get(s.field);
        this.showTip(ev, s.name, [
          f?.name ?? "",
          s.works > 0 ? `${fmtCount(s.works)} works · ${fmtGrowth(s.growth)}` : "No data in this build",
        ]);
      })
      .on("pointerleave", () => {
        this.hovered = null;
        this.hideTip();
        this.render();
      });

    this.layers.labels
      .selectAll<SVGTextElement, Subfield>("text")
      .data(store.subfields, (s) => String(s.id))
      .join("text")
      .attr("class", "sf-label")
      .text((s) => s.name);
  }

  private selectFromMap(id: string): void {
    this.selFromMap = id;
    this.state.set({ sel: id, tab: "map" });
  }

  // ---------------------------------------------------------------- dynamic

  /** Font sizes and stroke widths in screen pixels, independent of zoom. */
  private px(n: number): number {
    const node = this.svg.node();
    const w = node?.clientWidth || BOX;
    const h = node?.clientHeight || BOX;
    const unitsPerPx = BOX / Math.min(w, h);
    return (n * unitsPerPx) / this.k;
  }

  private restyle(): void {
    const k = this.k;
    const rDiv = Math.sqrt(k);
    this.layers.nodes.selectAll<SVGCircleElement, Subfield>("circle").attr("r", (s) => this.rScale(s.works) / rDiv);
    // On a narrow map, label only the biggest visible nuclei until the reader zooms in.
    const narrow = (this.svg.node()?.clientWidth ?? BOX) < 520 && k < 1.6;
    const bigFields = new Set(
      this.store.fields
        .filter((f) => this.scope.visible.has(f.id))
        .sort((a, b) => b.r - a.r)
        .slice(0, 8)
        .map((f) => f.id),
    );
    const fpos = this.fpos;
    this.layers.fieldLabels
      .selectAll<SVGTextElement, Field>("text")
      .attr("display", (f) => (!this.fieldShown(f.id) || (narrow && !bigFields.has(f.id)) ? "none" : null))
      .classed("ghost", (f) => this.fieldGhost(f.id))
      .attr("y", (f) => fpos.get(f.id)!.y - f.r - this.px(5))
      .call((t) =>
        t.selectAll("tspan").attr("x", function () {
          const f = d3.select((this as SVGTSpanElement).parentNode as SVGTextElement).datum() as Field;
          return fpos.get(f.id)!.x;
        }),
      )
      .style("font-size", `${this.px(12.5)}px`)
      .style("stroke-width", `${this.px(3)}px`);
    this.render();
  }

  private focusSets(s: AppState) {
    const ref = parseRef(s.sel);
    let focusSub: number | null = this.hovered;
    const pair: [number, number] | null = ref?.kind === "pair" ? [ref.a, ref.b] : null;
    let focusField: number | null = null;
    if (focusSub === null) {
      if (ref?.kind === "subfield") focusSub = ref.id;
      if (ref?.kind === "topic") focusSub = this.store.topicById.get(ref.id)?.sf ?? null;
      if (ref?.kind === "field") focusField = ref.id;
    }
    return { ref, focusSub, pair, focusField };
  }

  render(): void {
    const s = this.state.get();
    const { store, scope } = this;
    const { ref, focusSub, pair, focusField } = this.focusSets(s);
    this.bsButton.setAttribute("aria-pressed", String(s.bs));
    this.othersButton.hidden = scope.chosen === null;
    const P = (id: number) => this.spos.get(id)!;
    const shown = (e: { a: number; b: number }) => this.subShown(e.a) && this.subShown(e.b);

    // Links highlighted for the focused subfield, and its likely blindspots (only where both ends are drawn).
    const hlEdges = focusSub !== null ? strongestLinks(store, focusSub, HIGHLIGHT_EDGES).filter(shown) : [];
    const neighbors = new Set<number>(hlEdges.map((e) => other(e, focusSub!)));
    const missing = focusSub !== null ? missingLinks(store, focusSub, 5).filter(shown) : [];

    const edges = new Map<string, Edge>();
    if (this.showEdges) this.baseEdges.filter(shown).forEach((e) => edges.set(pairKey(e.a, e.b), e));
    hlEdges.forEach((e) => edges.set(pairKey(e.a, e.b), e));
    const hlKeys = new Set(hlEdges.map((e) => pairKey(e.a, e.b)));
    const k = this.k;
    const ghostEdge = (e: { a: number; b: number }) =>
      this.fieldGhost(store.subById.get(e.a)!.field) || this.fieldGhost(store.subById.get(e.b)!.field);

    this.layers.edges
      .selectAll<SVGLineElement, Edge>("line")
      .data([...edges.values()], (e) => pairKey(e.a, e.b))
      .join("line")
      .attr("x1", (e) => P(e.a).x)
      .attr("y1", (e) => P(e.a).y)
      .attr("x2", (e) => P(e.b).x)
      .attr("y2", (e) => P(e.b).y)
      .attr("class", (e) => {
        const key = pairKey(e.a, e.b);
        if (hlKeys.has(key)) return "edge hl";
        return focusSub !== null || ghostEdge(e) ? "edge dim" : "edge";
      })
      .style("stroke-width", (e) => `${this.px(0.6 + 2.2 * Math.max(0, e.npmi))}px`)
      .style("stroke-opacity", (e) => (hlKeys.has(pairKey(e.a, e.b)) ? 0.9 : 0.18 + 0.5 * Math.max(0, e.npmi)));

    // Missing links: the strongest blindspots among drawn subfields, plus the focused subfield's own.
    const gaps = new Map<string, GapLink>();
    if (s.bs) {
      // Fewer lines when only a few subfields are on screen, so the overlay stays readable.
      const onScreen = store.subfields.filter((x) => scope.visible.has(x.field)).length;
      const limit = Math.max(8, Math.min(OVERLAY_GAPS, Math.round(onScreen * 0.8)));
      this.gapItems
        .filter((g) => shown(g) && !ghostEdge(g))
        .slice(0, limit)
        .forEach(({ a, b, score, O, E }) => gaps.set(pairKey(a, b), { a, b, score, O, E }));
    }
    for (const e of missing) {
      gaps.set(pairKey(e.a, e.b), { a: e.a, b: e.b, score: e.gap ?? 0, O: e.O, E: e.E });
    }
    if (pair && shown({ a: pair[0], b: pair[1] })) {
      const e = store.edgeByPair.get(pairKey(pair[0], pair[1]));
      gaps.set(pairKey(pair[0], pair[1]), { a: pair[0], b: pair[1], score: e?.gap ?? 50, O: e?.O ?? 0, E: e?.E ?? 0 });
    }
    const gapData = [...gaps.values()];
    const isFocusGap = (g: GapLink) =>
      (focusSub !== null && (g.a === focusSub || g.b === focusSub)) ||
      (pair !== null && g.a === pair[0] && g.b === pair[1]);
    const dash = `${this.px(5)} ${this.px(3.5)}`;
    const anyFocus = focusSub !== null || pair !== null || focusField !== null;

    this.layers.gaps
      .selectAll<SVGPathElement, GapLink>("path.gap-link")
      .data(gapData, (g) => pairKey(g.a, g.b))
      .join("path")
      .attr("class", (g) => (anyFocus && !isFocusGap(g) ? "gap-link dim" : "gap-link"))
      .attr("d", (g) => curve(P(g.a), P(g.b)))
      .style("stroke-dasharray", dash)
      .style("stroke-width", (g) => `${this.px(isFocusGap(g) ? 2.4 : 1 + g.score / 70)}px`)
      .style("stroke-opacity", (g) => (isFocusGap(g) ? 1 : 0.75));

    this.layers.gaps
      .selectAll<SVGPathElement, GapLink>("path.gap-hit")
      .data(gapData, (g) => pairKey(g.a, g.b))
      .join("path")
      .attr("class", "gap-hit")
      .attr("d", (g) => curve(P(g.a), P(g.b)))
      .style("stroke-width", `${this.px(12)}px`)
      .on("click", (ev: MouseEvent, g) => {
        ev.stopPropagation();
        this.selectFromMap(pairRef(g.a, g.b));
      })
      .on("pointermove", (ev: PointerEvent, g) =>
        this.showTip(ev, `${store.subById.get(g.a)!.name} ↔ ${store.subById.get(g.b)!.name}`, [
          `${fmtCount(g.O)} shared works vs ${fmtCount(Math.round(g.E))} expected by chance (${fmtRatio(g.O, g.E)})`,
          `Blindspot score ${Math.round(g.score)} / 100`,
        ]),
      )
      .on("pointerleave", () => this.hideTip());

    // Nodes and nuclei: hidden outside scope, faded when "other", dimmed when out of focus.
    const inFocus = (sf: Subfield) => {
      if (focusSub !== null)
        return sf.id === focusSub || neighbors.has(sf.id) || missing.some((e) => other(e, focusSub) === sf.id);
      if (pair) return sf.id === pair[0] || sf.id === pair[1];
      if (focusField !== null) return sf.field === focusField;
      return true;
    };
    this.layers.nodes
      .selectAll<SVGCircleElement, Subfield>("circle")
      .attr("display", (sf) => (this.fieldShown(sf.field) ? null : "none"))
      .classed("ghost", (sf) => this.fieldGhost(sf.field))
      .classed("dim", (sf) => !inFocus(sf))
      .style("stroke-width", `${this.px(1.2)}px`);
    this.layers.nuclei
      .selectAll<SVGCircleElement, Field>("circle")
      .attr("display", (f) => (this.fieldShown(f.id) ? null : "none"))
      .classed("ghost", (f) => this.fieldGhost(f.id))
      .classed("visiting", (f) => scope.visiting.has(f.id))
      .classed("selected", (f) => f.id === focusField)
      .style("stroke-width", (f) => `${this.px(f.id === focusField ? 1.8 : 1)}px`)
      .style("stroke-dasharray", (f) => (scope.visiting.has(f.id) ? `${this.px(6)} ${this.px(4)}` : null));

    // Profile halos: soft discs behind the subfields the visitor's research touches.
    const prof = this.showProfile && this.profile ? this.profile : null;
    const maxShare = prof ? Math.max(...prof.values()) : 1;
    const haloData = prof ? [...prof].filter(([id, w]) => w >= 0.01 && this.subShown(id)) : [];
    this.layers.halos
      .selectAll<SVGCircleElement, [number, number]>("circle")
      .data(haloData, (d) => String(d[0]))
      .join("circle")
      .attr("class", "halo")
      .attr("cx", ([id]) => P(id).x)
      .attr("cy", ([id]) => P(id).y)
      .attr("r", ([id, w]) => this.rScale(store.subById.get(id)!.works) / Math.sqrt(k) + this.px(4 + 14 * Math.sqrt(w / maxShare)));

    // Rings around selected things
    const ringIds: number[] = [];
    if (ref?.kind === "subfield") ringIds.push(ref.id);
    if (ref?.kind === "topic" && focusSub !== null) ringIds.push(focusSub);
    if (pair) ringIds.push(...pair);
    const rDiv = Math.sqrt(k);
    const rings = ringIds.filter((id) => this.subShown(id));
    this.layers.rings
      .selectAll<SVGCircleElement, number>("circle")
      .data(rings, (d) => String(d))
      .join("circle")
      .attr("class", "ring")
      .attr("cx", (id) => P(id).x)
      .attr("cy", (id) => P(id).y)
      .attr("r", (id) => this.rScale(store.subById.get(id)!.works) / rDiv + this.px(4))
      .style("stroke-width", `${this.px(1.8)}px`);

    // Subfield labels: all when zoomed in, otherwise only for what's in focus.
    const labelled = new Set<number>(rings);
    if (focusSub !== null) {
      labelled.add(focusSub);
      neighbors.forEach((n) => labelled.add(n));
      missing.forEach((e) => labelled.add(other(e, focusSub)));
    }
    if (focusField !== null) store.subfields.filter((x) => x.field === focusField).forEach((x) => labelled.add(x.id));
    const showAll = k >= LABEL_ZOOM && !anyFocus;
    // Candidates: focused labels always win; when zoomed in, every visible subfield competes by size.
    const font = this.px(11.5);
    const candidates = store.subfields
      .filter((sf) => this.fieldShown(sf.field) && (labelled.has(sf.id) || (showAll && !this.fieldGhost(sf.field))))
      .map((sf) => ({
        id: sf.id,
        x: P(sf.id).x + this.rScale(sf.works) / rDiv + this.px(3),
        y: P(sf.id).y,
        text: sf.name,
        priority: (ringIds.includes(sf.id) ? 2e12 : labelled.has(sf.id) ? 1e12 : 0) + sf.works,
      }));
    const placed = placeLabels(candidates, font);
    this.layers.labels
      .selectAll<SVGTextElement, Subfield>("text")
      .attr("display", (sf) => (placed.has(sf.id) ? null : "none"))
      .attr("x", (sf) => P(sf.id).x)
      .attr("y", (sf) => P(sf.id).y)
      .attr("dx", (sf) => this.rScale(sf.works) / rDiv + this.px(3))
      .attr("dy", this.px(4))
      .style("font-size", `${this.px(11.5)}px`)
      .style("font-weight", (sf) => (ringIds.includes(sf.id) ? "600" : "400"))
      .style("stroke-width", `${this.px(3)}px`);
  }

  /** Halo the subfields a research profile touches (share of its topic assignments), or clear it. */
  setProfile(weights: Map<number, number> | null): void {
    this.profile = weights && weights.size ? weights : null;
    this.profileButton.hidden = !this.profile;
    this.profileLegend.hidden = !this.profile;
    this.render();
  }

  /** First paint: show the selection if there is one, otherwise fit the chosen fields. */
  initialView(): void {
    const sel = this.state.get().sel;
    if (sel) this.zoomTo(sel, false);
    else this.fitVisible(false);
  }

  /** React to state changes: re-pack when the visible fields change, zoom to new selections. */
  update(s: AppState, prev: AppState): void {
    this.scope = makeScope(this.store, s);
    const fieldsChanged = (s.fields ?? []).join() !== (prev.fields ?? []).join();
    if (fieldsChanged && !s.fields) this.showOthers = false;
    const moved = this.computeLayoutChanged();
    if (moved) this.relayout(true);
    if (s.sel !== prev.sel && s.sel && s.sel !== this.selFromMap) this.zoomTo(s.sel);
    else if (fieldsChanged || (moved && !s.sel)) this.fitVisible();
    this.selFromMap = null;
    this.restyle();
  }

  private computeLayoutChanged(): boolean {
    const packed = this.scope.chosen !== null && !this.showOthers;
    const key = packed ? [...this.scope.visible].sort((a, b) => a - b).join(",") : "all";
    return key !== this.layoutKey;
  }

  zoomTo(id: string, animate = true): void {
    const ref = parseRef(id);
    if (!ref) return;
    const pts: [number, number, number][] = [];
    const add = (sid: number) => {
      const p = this.spos.get(sid);
      if (p) pts.push([p.x, p.y, 30]);
    };
    if (ref.kind === "subfield") add(ref.id);
    if (ref.kind === "topic") {
      const t = this.store.topicById.get(ref.id);
      if (t) add(t.sf);
    }
    if (ref.kind === "pair") {
      add(ref.a);
      add(ref.b);
    }
    if (ref.kind === "field") {
      const f = this.fpos.get(ref.id);
      if (f) pts.push([f.x, f.y, f.r + 20]);
    }
    if (!pts.length) return;
    const x0 = d3.min(pts, (p) => p[0] - p[2])!;
    const x1 = d3.max(pts, (p) => p[0] + p[2])!;
    const y0 = d3.min(pts, (p) => p[1] - p[2])!;
    const y1 = d3.max(pts, (p) => p[1] + p[2])!;
    const pad = Math.max(0, 120 - Math.max(x1 - x0, y1 - y0)) / 2;
    this.zoomToBox(x0 - pad, x1 + pad, y0 - pad, y1 + pad, 0.8, animate ? 600 : 0);
  }

  // ---------------------------------------------------------------- tooltip

  private showTip(ev: PointerEvent, title: string, lines: string[]): void {
    const tip = this.tooltip;
    tip.replaceChildren(
      el("div", { class: "t-title" }, title),
      ...lines.filter(Boolean).map((l) => el("div", { class: "muted" }, l)),
    );
    tip.hidden = false;
    const box = this.root.getBoundingClientRect();
    const x = ev.clientX - box.left;
    const y = ev.clientY - box.top;
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    tip.style.left = `${Math.min(Math.max(8, x + 14), box.width - w - 8)}px`;
    tip.style.top = `${y + h + 20 > box.height ? y - h - 12 : y + 16}px`;
  }

  private hideTip(): void {
    this.tooltip.hidden = true;
  }
}
