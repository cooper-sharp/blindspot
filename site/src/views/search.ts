import MiniSearch from "minisearch";
import type { Store } from "../data";
import { domainVar } from "../colors";
import { el } from "../format";
import type { StateStore } from "../state";

interface Doc {
  id: string;
  kind: "field" | "subfield" | "topic";
  name: string;
  kw: string;
  desc: string;
  context: string;
  domain: number;
  field: number;
}

const GROUPS: { kind: Doc["kind"]; label: string; max: number }[] = [
  { kind: "field", label: "Fields", max: 3 },
  { kind: "subfield", label: "Subfields", max: 6 },
  { kind: "topic", label: "Topics", max: 8 },
];

export function buildIndex(store: Store): MiniSearch<Doc> {
  const docs: Doc[] = [
    ...store.fields.map((f) => ({
      id: `f${f.id}`,
      kind: "field" as const,
      name: f.name,
      kw: "",
      desc: "",
      context: store.domainById.get(f.domain)?.name ?? "",
      domain: f.domain,
      field: f.id,
    })),
    ...store.subfields.map((s) => ({
      id: `sf${s.id}`,
      kind: "subfield" as const,
      name: s.name,
      kw: "",
      desc: s.desc,
      context: store.fieldById.get(s.field)?.name ?? "",
      domain: s.domain,
      field: s.field,
    })),
    ...store.topics.map((t) => {
      const sf = store.subById.get(t.sf);
      return {
        id: t.id,
        kind: "topic" as const,
        name: t.name,
        kw: t.kw.join(" "),
        desc: "",
        context: sf?.name ?? "",
        domain: sf?.domain ?? 0,
        field: sf?.field ?? 0,
      };
    }),
  ];
  const index = new MiniSearch<Doc>({
    fields: ["name", "kw", "desc"],
    storeFields: ["kind", "name", "context", "domain", "field"],
    searchOptions: { boost: { name: 3, kw: 1.5 }, prefix: true, fuzzy: 0.2, combineWith: "AND" },
  });
  index.addAll(docs);
  return index;
}

export interface SearchHit {
  id: string;
  kind: Doc["kind"];
  name: string;
  context: string;
  domain: number;
  field: number;
}

export function search(index: MiniSearch<Doc>, query: string): SearchHit[] {
  const q = query.trim();
  if (q.length < 2) return [];
  let results = index.search(q);
  if (!results.length) results = index.search(q, { combineWith: "OR" });
  return results.map((r) => ({
    id: r.id as string,
    kind: r.kind as Doc["kind"],
    name: r.name as string,
    context: r.context as string,
    domain: r.domain as number,
    field: r.field as number,
  }));
}

/** Header search box with grouped autocomplete and keyboard navigation. */
export class SearchView {
  private input: HTMLInputElement;
  private list: HTMLElement;
  private items: { hit: SearchHit; node: HTMLButtonElement }[] = [];
  private active = -1;
  private index: MiniSearch<Doc> | null = null;

  constructor(
    root: HTMLElement,
    private store: Store,
    private state: StateStore,
  ) {
    root.classList.add("search");
    this.input = el("input", {
      type: "search",
      placeholder: "Search fields, subfields, topics…",
      "aria-label": "Search fields, subfields and topics",
      role: "combobox",
      "aria-expanded": "false",
      "aria-controls": "search-results",
      autocomplete: "off",
    });
    this.list = el("div", { class: "search-results", id: "search-results", role: "listbox" });
    this.list.hidden = true;
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("width", "15");
    icon.setAttribute("height", "15");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("fill", "none");
    icon.setAttribute("stroke", "currentColor");
    icon.setAttribute("stroke-width", "2.2");
    icon.setAttribute("aria-hidden", "true");
    icon.innerHTML = '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>';
    root.append(icon, this.input, this.list);

    this.input.addEventListener("input", () => this.run());
    this.input.addEventListener("focus", () => this.run());
    this.input.addEventListener("keydown", (ev) => this.onKey(ev));
    document.addEventListener("click", (ev) => {
      if (!root.contains(ev.target as Node)) this.close();
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "/" && document.activeElement?.tagName !== "INPUT") {
        ev.preventDefault();
        this.input.focus();
      }
    });
  }

  private getIndex(): MiniSearch<Doc> {
    return (this.index ??= buildIndex(this.store));
  }

  private run(): void {
    const q = this.input.value;
    if (q.trim().length < 2) return this.close();
    const chosen = this.state.get().fields;
    // Results in the viewer's fields come first; the rest stay findable, marked as outside.
    const hits = search(this.getIndex(), q).sort(
      (a, b) => Number(chosen !== null && !chosen.includes(a.field)) - Number(chosen !== null && !chosen.includes(b.field)),
    );
    this.items = [];
    this.active = -1;
    const frag: Node[] = [];
    for (const g of GROUPS) {
      const group = hits.filter((h) => h.kind === g.kind).slice(0, g.max);
      if (!group.length) continue;
      frag.push(el("div", { class: "search-group" }, g.label));
      for (const hit of group) {
        const sw = el("span", { class: "swatch" });
        sw.style.background = domainVar(hit.domain);
        const node = el(
          "button",
          { class: "search-item", type: "button", role: "option", "aria-selected": "false", id: `opt-${hit.id}` },
          sw,
          el("span", {}, hit.name),
          el(
            "span",
            { class: "sub" },
            chosen !== null && !chosen.includes(hit.field) ? `${hit.context} · other field` : hit.context,
          ),
        );
        node.addEventListener("click", () => this.choose(hit));
        this.items.push({ hit, node });
        frag.push(node);
      }
    }
    if (!frag.length) frag.push(el("div", { class: "search-empty" }, "No matches."));
    this.list.replaceChildren(...frag);
    this.list.hidden = false;
    this.input.setAttribute("aria-expanded", "true");
  }

  private onKey(ev: KeyboardEvent): void {
    if (ev.key === "Escape") {
      this.close();
      this.input.blur();
      return;
    }
    if (!this.items.length) return;
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      const n = this.items.length;
      this.active = ev.key === "ArrowDown" ? (this.active + 1) % n : (this.active - 1 + n) % n;
      this.items.forEach((it, i) => it.node.setAttribute("aria-selected", String(i === this.active)));
      const cur = this.items[this.active].node;
      cur.scrollIntoView({ block: "nearest" });
      this.input.setAttribute("aria-activedescendant", cur.id);
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      this.choose(this.items[Math.max(0, this.active)].hit);
    }
  }

  private choose(hit: SearchHit): void {
    this.state.set({ sel: hit.id, tab: "map" });
    this.input.value = hit.name;
    this.close();
    this.input.blur();
  }

  private close(): void {
    this.list.hidden = true;
    this.input.setAttribute("aria-expanded", "false");
    this.input.removeAttribute("aria-activedescendant");
  }
}
