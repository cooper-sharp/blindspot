import type { Store } from "../data";
import { domainVar } from "../colors";
import { el, fmtCount, fmtGrowth, fmtRatio } from "../format";
import { pairRef } from "../ids";
import type { AppState, ItemType, StateStore } from "../state";
import type { BlindspotItem } from "../types";
import { itemInFields } from "../scope";

type SortKey = "score" | "name" | "type";

export interface Row {
  item: BlindspotItem;
  sel: string;
  name: string;
  context: string;
  fields: number[];
  domains: number[];
  evidence: string;
  trend: string;
}

export function toRows(store: Store): Row[] {
  return store.items.map((item) => {
    if (item.type === "gap") {
      const a = store.subById.get(item.a)!;
      const b = store.subById.get(item.b)!;
      const fa = store.fieldById.get(a.field)?.name ?? "";
      const fb = store.fieldById.get(b.field)?.name ?? "";
      return {
        item,
        sel: pairRef(item.a, item.b),
        name: `${a.name} ↔ ${b.name}`,
        context: fa === fb ? fa : `${fa} · ${fb}`,
        fields: [a.field, b.field],
        domains: [a.domain, b.domain],
        evidence: `${fmtCount(item.O)} shared works vs ${fmtCount(Math.round(item.E))} expected (${fmtRatio(item.O, item.E)})`,
        trend: { closing: "↗ closing", widening: "↘ widening", stable: "→ stable" }[item.trend],
      };
    }
    const t = store.topicById.get(item.topic);
    const sf = store.subById.get(item.subfield);
    return {
      item,
      sel: item.topic,
      name: t?.name ?? item.topic,
      context: sf?.name ?? "",
      fields: sf ? [sf.field] : [],
      domains: sf ? [sf.domain] : [],
      evidence: `${fmtGrowth(item.growth)} vs neighbourhood ${fmtGrowth(item.neighbor_growth)}`,
      trend: "",
    };
  });
}

export function filterRows(
  rows: Row[],
  type: ItemType,
  field: number | null,
  q: string,
  inScope: (r: Row) => boolean = () => true,
): Row[] {
  const needle = q.trim().toLowerCase();
  return rows.filter(
    (r) =>
      inScope(r) &&
      (type === "all" || r.item.type === type) &&
      (field === null || r.fields.includes(field)) &&
      (!needle || r.name.toLowerCase().includes(needle) || r.context.toLowerCase().includes(needle)),
  );
}

export class LeaderboardView {
  private rows: Row[];
  private sort: { key: SortKey; dir: 1 | -1 } = { key: "score", dir: -1 };
  private body: HTMLTableSectionElement;
  private count: HTMLElement;
  private typeSel: HTMLSelectElement;
  private fieldSel: HTMLSelectElement;
  private qInput: HTMLInputElement;
  private headButtons = new Map<SortKey, HTMLButtonElement>();

  private scopeNote: HTMLElement;
  private fieldOptions: HTMLOptionElement[] = [];

  constructor(
    root: HTMLElement,
    private store: Store,
    private state: StateStore,
  ) {
    this.rows = toRows(store);
    this.scopeNote = el("p", { class: "faint scope-line" });
    root.classList.add("board");
    const nGap = store.items.filter((i) => i.type === "gap").length;
    const nTopic = store.items.length - nGap;

    this.typeSel = el(
      "select",
      { "aria-label": "Blindspot type" },
      el("option", { value: "all" }, `All types (${store.items.length})`),
      el("option", { value: "gap" }, `Gaps between subfields (${nGap})`),
      el("option", { value: "topic" }, `Under-studied topics (${nTopic})`),
    );
    this.fieldSel = el("select", { "aria-label": "Field" }, el("option", { value: "" }, "All fields"));
    for (const f of [...store.fields].sort((a, b) => a.name.localeCompare(b.name))) {
      const opt = el("option", { value: String(f.id) }, f.name);
      this.fieldOptions.push(opt);
      this.fieldSel.append(opt);
    }
    this.qInput = el("input", { type: "search", placeholder: "Filter by name…", "aria-label": "Filter by name" });
    this.count = el("span", { class: "count" });
    this.typeSel.addEventListener("change", () => this.state.set({ type: this.typeSel.value as ItemType }, { replace: true }));
    this.fieldSel.addEventListener("change", () =>
      this.state.set({ field: this.fieldSel.value ? Number(this.fieldSel.value) : null }, { replace: true }),
    );
    this.qInput.addEventListener("input", () => this.state.set({ q: this.qInput.value }, { replace: true }));

    const th = (label: string, key?: SortKey) => {
      if (!key) return el("th", { scope: "col" }, label);
      const b = el("button", { type: "button" }, label);
      b.addEventListener("click", () => {
        this.sort = { key, dir: this.sort.key === key ? (-this.sort.dir as 1 | -1) : key === "score" ? -1 : 1 };
        this.renderBody(this.state.get());
      });
      this.headButtons.set(key, b);
      return el("th", { scope: "col" }, b);
    };
    this.body = el("tbody");
    const table = el(
      "table",
      { class: "lb" },
      el("thead", {}, el("tr", {}, th("Score", "score"), th("Type", "type"), th("Blindspot", "name"), th("Evidence"), th("Trend"))),
      this.body,
    );
    root.append(
      el(
        "div",
        { class: "board-head" },
        el("h2", {}, "Blindspot leaderboard"),
        el(
          "p",
          { class: "muted" },
          "Two kinds of candidate, each scored 0–100 against its own kind: gaps between subfields that share neighbours but rarely publish together, ",
          "and topics growing more slowly than the research around them. These are leads to investigate, not proof. See Methods for how they're scored.",
        ),
      ),
      this.scopeNote,
      el("div", { class: "filters" }, this.typeSel, this.fieldSel, this.qInput, this.count),
      el("div", { class: "table-wrap card" }, table),
    );
  }

  update(s: AppState): void {
    // Only the viewer's fields are offered in the field filter.
    const chosen = s.fields;
    for (const opt of this.fieldOptions) opt.hidden = chosen !== null && !chosen.includes(Number(opt.value));
    (this.fieldSel.options[0] as HTMLOptionElement).textContent = chosen ? "All my fields" : "All fields";
    if (chosen) {
      const names = chosen.map((f) => this.store.fieldById.get(f)?.name).filter(Boolean);
      this.scopeNote.textContent = `Showing blindspots that touch your ${names.length === 1 ? "field" : `${names.length} fields`}: ${names.join(", ")}. A gap counts if either side is in your fields.`;
      this.scopeNote.hidden = false;
    } else {
      this.scopeNote.hidden = true;
    }
    this.typeSel.value = s.type;
    this.fieldSel.value = s.field ? String(s.field) : "";
    if (document.activeElement !== this.qInput) this.qInput.value = s.q;
    this.renderBody(s);
  }

  private renderBody(s: AppState): void {
    const { key, dir } = this.sort;
    const chosen = s.fields ? new Set(s.fields) : null;
    const rows = filterRows(this.rows, s.type, s.field, s.q, (r) => itemInFields(this.store, r.item, chosen)).sort((x, y) => {
      if (key === "score") return dir * (x.item.score - y.item.score);
      if (key === "type") return dir * x.item.type.localeCompare(y.item.type) || y.item.score - x.item.score;
      return dir * x.name.localeCompare(y.name);
    });
    for (const [k, b] of this.headButtons) {
      b.textContent = b.textContent!.replace(/ [▲▼]$/, "") + (k === key ? (dir === 1 ? " ▲" : " ▼") : "");
      b.parentElement?.setAttribute("aria-sort", k === key ? (dir === 1 ? "ascending" : "descending") : "none");
    }
    this.count.textContent = `${rows.length} shown`;
    const frag = document.createDocumentFragment();
    for (const r of rows.slice(0, 600)) {
      const bar = el("span");
      bar.style.width = `${Math.max(2, r.item.score)}%`;
      const dots = el("span", {});
      for (const d of r.domains) {
        const sw = el("span", { class: "swatch" });
        sw.style.background = domainVar(d);
        sw.style.display = "inline-block";
        sw.style.marginRight = "3px";
        dots.append(sw);
      }
      const tr = el(
        "tr",
        { tabindex: "0" },
        el("td", {}, el("div", { class: "score-cell" }, el("span", { class: "num" }, String(Math.round(r.item.score))), el("div", { class: "score-bar" }, bar))),
        el("td", {}, el("span", { class: "type-tag" }, r.item.type === "gap" ? "Gap" : "Under-studied")),
        el("td", {}, el("div", { class: "what" }, r.name), el("div", { class: "sub" }, dots, r.context)),
        el("td", { class: "muted" }, r.evidence),
        el("td", { class: "muted" }, r.trend),
      );
      const open = () => this.state.set({ sel: r.sel, tab: "map" });
      tr.addEventListener("click", open);
      tr.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") open();
      });
      frag.append(tr);
    }
    if (!rows.length) frag.append(el("tr", {}, el("td", { colspan: "5", class: "faint" }, "No blindspots match these filters.")));
    this.body.replaceChildren(frag);
  }
}
