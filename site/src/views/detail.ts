import type { Store } from "../data";
import { missingLinks, other, strongestLinks, toPoints, totalsByYear } from "../data";
import { lineChart, sparkline } from "../charts";
import { cssColor, domainVar } from "../colors";
import { el, fmtCount, fmtFull, fmtGrowth, fmtNpmi, fmtRatio, kids, type Child } from "../format";
import { pairKey, pairRef, parseRef, sfRef } from "../ids";
import { addCompare, MAX_COMPARE, type AppState, type StateStore } from "../state";
import { fieldsOfSel, itemInFields } from "../scope";
import { saveFields } from "../prefs";
import type { Edge, GapItem } from "../types";

const OPENALEX = "https://openalex.org";

export class DetailView {
  private token = 0;

  constructor(
    private root: HTMLElement,
    private store: Store,
    private state: StateStore,
  ) {
    root.classList.add("panel", "card");
    root.setAttribute("aria-live", "polite");
  }

  private show(...c: Child[]): void {
    this.root.replaceChildren(...kids(...c));
  }

  private go(sel: string): void {
    this.state.set({ sel, tab: "map" });
  }

  private link(label: string, sel: string): HTMLButtonElement {
    const b = el("button", { type: "button" }, label);
    b.addEventListener("click", () => this.go(sel));
    return b;
  }

  private external(label: string, href: string): HTMLAnchorElement {
    return el("a", { class: "btn", href, target: "_blank", rel: "noopener" }, label, " ↗");
  }

  private compareButton(id: string, s: AppState): HTMLButtonElement {
    const inList = s.cmp.includes(id);
    const full = s.cmp.filter(Boolean).length >= MAX_COMPARE;
    const b = el(
      "button",
      { class: inList ? "btn" : "btn primary", type: "button" },
      inList ? "In comparison" : full ? "Comparison full" : "Compare over time",
    );
    if (inList || full) b.setAttribute("disabled", "");
    b.addEventListener("click", () => this.state.set({ cmp: addCompare(this.state.get().cmp, id) }, { replace: true }));
    return b;
  }

  /** "X isn't one of your fields" with a one-click add, when the selection sits outside the choice. */
  private scopeNote(s: AppState): HTMLElement | null {
    if (!s.fields) return null;
    const chosen = s.fields;
    const outside = fieldsOfSel(this.store, s.sel).filter((f) => !chosen.includes(f));
    if (!outside.length) return null;
    const names = outside.map((f) => this.store.fieldById.get(f)?.name ?? `Field ${f}`);
    const add = el("button", { class: "btn", type: "button" }, outside.length > 1 ? "Add both to my fields" : "Add to my fields");
    add.addEventListener("click", () => {
      const next = [...new Set([...chosen, ...outside])].sort((a, b) => a - b);
      saveFields(next);
      this.state.set({ fields: next }, { replace: true });
    });
    return el(
      "div",
      { class: "explain scope-note" },
      el("span", {}, `${names.join(" and ")} ${outside.length > 1 ? "aren't" : "isn't"} one of your fields, so it's shown as a visitor on the map. `),
      add,
    );
  }

  private stat(value: string, label: string): HTMLElement {
    return el("div", { class: "stat" }, el("div", { class: "v" }, value), el("div", { class: "l" }, label));
  }

  private dot(domain: number): HTMLElement {
    const d = el("span", { class: "swatch" });
    d.style.background = domainVar(domain);
    return d;
  }

  private edgeList(from: number, edges: Edge[], value: (e: Edge) => string, toPair: boolean): HTMLElement {
    const ul = el("ul", { class: "list" });
    for (const e of edges) {
      const o = this.store.subById.get(other(e, from));
      if (!o) continue;
      const chosen = this.state.get().fields;
      const outside = chosen !== null && !chosen.includes(o.field);
      const b = el(
        "button",
        { class: "row-btn", type: "button" },
        this.dot(o.domain),
        el(
          "span",
          { class: "name", title: outside ? `${o.name} (outside your fields)` : o.name },
          o.name,
          outside ? el("span", { class: "faint" }, " · other field") : null,
        ),
        el("span", { class: "val" }, value(e)),
      );
      b.addEventListener("click", () => this.go(toPair ? pairRef(e.a, e.b) : sfRef(o.id)));
      ul.append(el("li", {}, b));
    }
    return ul;
  }

  render(s: AppState): void {
    const token = ++this.token;
    const ref = parseRef(s.sel);
    this.root.scrollTop = 0;
    if (!ref) return this.renderIntro(s);
    switch (ref.kind) {
      case "subfield":
        return this.renderSubfield(ref.id, s);
      case "field":
        return this.renderField(ref.id, s);
      case "topic":
        void this.renderTopic(ref.id, s, token);
        return;
      case "pair":
        void this.renderPair(ref.a, ref.b, token, s);
        return;
    }
  }

  // ------------------------------------------------------------------ intro

  private renderIntro(s: AppState): void {
    const { store } = this;
    const [w0, w1] = store.meta.window;
    const chosen = s.fields ? new Set(s.fields) : null;
    const gaps = store.items
      .filter((i): i is GapItem => i.type === "gap" && itemInFields(store, i, chosen))
      .slice(0, 5);
    const nSubs = chosen ? store.subfields.filter((x) => chosen.has(x.field)).length : store.subfields.length;
    const ul = el("ul", { class: "list" });
    for (const g of gaps) {
      const a = store.subById.get(g.a)!;
      const b = store.subById.get(g.b)!;
      const btn = el(
        "button",
        { class: "row-btn", type: "button" },
        this.dot(a.domain),
        el("span", { class: "name", title: `${a.name} ↔ ${b.name}` }, `${a.name} ↔ ${b.name}`),
        el("span", { class: "val" }, String(Math.round(g.score))),
      );
      btn.addEventListener("click", () => this.go(pairRef(g.a, g.b)));
      ul.append(el("li", {}, btn));
    }
    this.show(
      el("h2", {}, "Find the gaps in the literature"),
      el(
        "p",
        { class: "muted" },
        "Each dot is a research subfield, grouped into its field. Lines join subfields that publish together. ",
        "Dashed red lines are possible blindspots: subfields with similar neighbours that publish together less than expected.",
      ),
      el("p", { class: "muted" }, "Click a dot or a field, or search for any topic."),
      el(
        "div",
        { class: "stats" },
        this.stat(fmtCount(nSubs), chosen ? `subfields in your ${chosen.size === 1 ? "field" : `${chosen.size} fields`}` : "subfields"),
        this.stat(fmtCount(store.meta.works_in_window), `works ${w0}–${w1}`),
      ),
      el("h3", {}, chosen ? "Top blindspots in your fields" : "Top blindspots"),
      gaps.length ? ul : el("p", { class: "faint" }, "None scored in this build."),
      el("p", { class: "faint" }, `Data from OpenAlex, built ${store.meta.built.slice(0, 10)}.`),
    );
  }

  // --------------------------------------------------------------- subfield

  private renderSubfield(id: number, s: AppState): void {
    const { store } = this;
    const sf = store.subById.get(id);
    if (!sf) return this.renderMissing();
    const f = store.fieldById.get(sf.field);
    const d = store.domainById.get(sf.domain);
    const [w0, w1] = store.meta.window;
    const series = store.core.subfields[String(id)] ?? [];
    const points = toPoints(store.core.years, series, null, store.meta.provisional).slice(-15);
    const strong = strongestLinks(store, id, 6);
    const missing = missingLinks(store, id, 6);
    const topics = store.topics.filter((t) => t.sf === id).slice(0, 40);

    const sparkBox = el("div", { class: "spark" });
    this.show(
      el("span", { class: "kind" }, "Subfield"),
      el("h2", {}, sf.name),
      el("div", { class: "crumbs" }, this.dot(sf.domain), el("span", {}, d?.name ?? ""), el("span", {}, "›"), f ? this.link(f.name, `f${f.id}`) : ""),
      this.scopeNote(s),
      sf.desc ? el("p", { class: "muted" }, sf.desc[0].toUpperCase() + sf.desc.slice(1) + ".") : null,
      el(
        "div",
        { class: "stats" },
        this.stat(sf.works ? fmtCount(sf.works) : "n/a", `works ${w0}–${w1}`),
        this.stat(fmtGrowth(sf.growth), `growth over ${store.meta.growth.span} yrs`),
      ),
      sparkBox,
      el(
        "div",
        { class: "actions" },
        this.compareButton(sfRef(id), s),
        this.external("OpenAlex", `${OPENALEX}/subfields/${id}`),
      ),
      el("h3", {}, "Strongest links"),
      strong.length
        ? this.edgeList(id, strong, (e) => `${fmtRatio(e.O, e.E)} chance`, false)
        : el("p", { class: "faint" }, sf.complete ? "No strong links." : "Not measured in this partial build."),
      el("h3", {}, "Possible blindspots"),
      missing.length
        ? this.edgeList(id, missing, (e) => `score ${Math.round(e.gap ?? 0)}`, true)
        : el("p", { class: "faint" }, sf.complete ? "None found for this subfield." : "Not measured in this partial build."),
      el("h3", {}, `Topics (${topics.length})`),
      this.topicList(topics.map((t) => t.id)),
    );
    if (points.some((p) => p.value > 0)) {
      requestAnimationFrame(() => sparkBox.replaceChildren(sparkline(points, Math.max(200, sparkBox.clientWidth))));
    }
  }

  private topicList(ids: string[]): HTMLElement {
    const ul = el("ul", { class: "list" });
    for (const id of ids) {
      const t = this.store.topicById.get(id);
      if (!t) continue;
      const lag = this.store.topicItemById.get(id);
      const b = el(
        "button",
        { class: "row-btn", type: "button" },
        el("span", {}),
        el("span", { class: "name", title: t.name }, t.name),
        el("span", { class: "val" }, lag ? `lagging · ${Math.round(lag.score)}` : ""),
      );
      b.addEventListener("click", () => this.go(id));
      ul.append(el("li", {}, b));
    }
    return ul;
  }

  // ------------------------------------------------------------------ field

  private renderField(id: number, s: AppState): void {
    const { store } = this;
    const f = store.fieldById.get(id);
    if (!f) return this.renderMissing();
    const subs = store.subfields.filter((x) => x.field === id).sort((a, b) => b.works - a.works);
    const series = store.core.fields[String(id)] ?? [];
    const points = toPoints(store.core.years, series, null, store.meta.provisional).slice(-15);
    const sparkBox = el("div", { class: "spark" });
    const ul = el("ul", { class: "list" });
    for (const sf of subs) {
      const b = el(
        "button",
        { class: "row-btn", type: "button" },
        this.dot(sf.domain),
        el("span", { class: "name", title: sf.name }, sf.name),
        el("span", { class: "val" }, sf.works ? fmtCount(sf.works) : "–"),
      );
      b.addEventListener("click", () => this.go(sfRef(sf.id)));
      ul.append(el("li", {}, b));
    }
    const fieldGaps = store.items.filter(
      (i): i is GapItem =>
        i.type === "gap" && (store.subById.get(i.a)?.field === id || store.subById.get(i.b)?.field === id),
    );
    const [w0, w1] = store.meta.window;
    this.show(
      el("span", { class: "kind" }, "Field"),
      el("h2", {}, f.name),
      el("div", { class: "crumbs" }, this.dot(f.domain), store.domainById.get(f.domain)?.name ?? ""),
      this.scopeNote(s),
      el(
        "div",
        { class: "stats" },
        this.stat(String(subs.length), "subfields"),
        this.stat(String(fieldGaps.length), "blindspots involving it"),
      ),
      sparkBox,
      el("div", { class: "actions" }, this.compareButton(`f${id}`, s), this.external("OpenAlex", `${OPENALEX}/fields/${id}`)),
      el("h3", {}, `Subfields by works ${w0}–${w1}`),
      ul,
    );
    if (points.some((p) => p.value > 0)) {
      requestAnimationFrame(() => sparkBox.replaceChildren(sparkline(points, Math.max(200, sparkBox.clientWidth))));
    }
  }

  // ------------------------------------------------------------------ topic

  private async renderTopic(id: string, s: AppState, token: number): Promise<void> {
    const { store } = this;
    const t = store.topicById.get(id);
    if (!t) return this.renderMissing();
    const sf = store.subById.get(t.sf);
    const lag = store.topicItemById.get(id);
    const sparkBox = el("div", { class: "spark" });
    const span = store.meta.growth.span;
    this.show(
      el("span", { class: "kind" }, "Topic"),
      el("h2", {}, t.name),
      el("div", { class: "crumbs" }, sf ? this.dot(sf.domain) : "", sf ? this.link(sf.name, sfRef(sf.id)) : ""),
      this.scopeNote(s),
      t.kw.length ? el("div", { class: "kw" }, ...t.kw.map((k) => el("span", {}, k))) : null,
      lag
        ? el(
            "div",
            { class: "stats" },
            this.stat(fmtGrowth(lag.growth), `own growth (${span} yrs)`),
            this.stat(fmtGrowth(lag.neighbor_growth), "neighbourhood growth"),
          )
        : null,
      lag
        ? el(
            "div",
            { class: "explain" },
            `Under-studied signal: this topic grew ${fmtGrowth(lag.growth)} while its neighbourhood grew ${fmtGrowth(lag.neighbor_growth)}. `,
            `Blindspot score ${Math.round(lag.score)} / 100.`,
          )
        : null,
      sparkBox,
      el("div", { class: "actions" }, this.compareButton(id, s), this.external("OpenAlex", `${OPENALEX}/${id}`)),
    );
    const ts = await store.topicSeries();
    if (token !== this.token) return;
    const values = ts.series[id];
    if (values) {
      const points = toPoints(ts.years, values, null, store.meta.provisional).slice(-15);
      sparkBox.replaceChildren(sparkline(points, Math.max(200, sparkBox.clientWidth)));
    } else {
      sparkBox.replaceChildren(el("p", { class: "faint" }, "No yearly counts for this topic in this build."));
    }
  }

  // ------------------------------------------------------------------- pair

  private async renderPair(a: number, b: number, token: number, s: AppState): Promise<void> {
    const { store } = this;
    const sa = store.subById.get(a);
    const sb = store.subById.get(b);
    if (!sa || !sb) return this.renderMissing();
    const key = pairKey(a, b);
    const e = store.edgeByPair.get(key);
    const g = store.gapByPair.get(key);
    const [w0, w1] = store.meta.window;
    const chartBox = el("div", { class: "spark" });
    const filter = `topics.subfield.id:${a},topics.subfield.id:${b}`;

    const papers = g?.bridges ?? [];
    const paperList = el("ul", { class: "list papers" });
    for (const p of papers) {
      const href = p.doi ?? `${OPENALEX}/${p.id}`;
      paperList.append(
        el(
          "li",
          {},
          el("a", { href, target: "_blank", rel: "noopener" }, p.title),
          el("div", { class: "meta" }, `${p.year ?? "n.d."} · ${fmtFull(p.cites)} citations`),
        ),
      );
    }

    const trendText = g
      ? { closing: "Gap closing since " + w0, widening: "Gap widening since " + w0, stable: "Little change since " + w0 }[g.trend]
      : null;

    this.show(
      el("span", { class: "kind" }, g ? "Blindspot candidate" : "Subfield pair"),
      el("h2", {}, `${sa.name} ↔ ${sb.name}`),
      el(
        "div",
        { class: "crumbs" },
        this.dot(sa.domain),
        this.link(sa.name, sfRef(a)),
        el("span", {}, "·"),
        this.dot(sb.domain),
        this.link(sb.name, sfRef(b)),
      ),
      this.scopeNote(s),
      e
        ? el(
            "div",
            { class: "stats" },
            this.stat(fmtCount(e.O), `shared works ${w0}–${w1}`),
            this.stat(fmtCount(Math.round(e.E)), "expected by chance"),
            this.stat(fmtNpmi(e.npmi), "link strength (npmi)"),
            this.stat(e.gap !== null ? String(Math.round(e.gap)) : "n/a", "blindspot score"),
          )
        : el("p", { class: "faint" }, "This pair wasn't measured in this build."),
      e && e.exp !== null
        ? el(
            "div",
            { class: "explain" },
            `Pairs whose neighbourhoods are this similar (similarity ${e.sim.toFixed(2)}) typically have a link strength of ${fmtNpmi(e.exp)}. `,
            e.exp > e.npmi
              ? `This pair's is ${fmtNpmi(e.npmi)}: weaker than its peers, which is what makes it a possible blindspot.`
              : `This pair's is ${fmtNpmi(e.npmi)}: at or above its peers, so it is not a blindspot.`,
          )
        : null,
      trendText ? el("div", { class: "trend" }, trendText) : null,
      chartBox,
      el("div", { class: "actions" }, this.external("Shared works in OpenAlex", `${OPENALEX}/works?filter=${filter}`)),
      papers.length ? el("h3", {}, "Most-cited bridging works") : null,
      papers.length ? paperList : null,
    );

    const ps = await store.pairSeries();
    if (token !== this.token) return;
    const values = ps.series[key];
    if (!values) {
      chartBox.replaceChildren(
        el("p", { class: "faint" }, "Yearly counts are only fetched for top blindspots and each subfield’s strongest links."),
      );
      return;
    }
    // Observed vs expected-by-chance, per year. Same unit (works), one axis.
    const totals = totalsByYear(store.core);
    const ca = store.core.subfields[String(a)] ?? [];
    const cb = store.core.subfields[String(b)] ?? [];
    const expected = ps.years.map((y) => {
      const i = store.core.years.indexOf(y);
      const n = totals.get(y) ?? 0;
      return n > 0 && i >= 0 ? ((ca[i] ?? 0) * (cb[i] ?? 0)) / n : 0;
    });
    const prov = store.meta.provisional;
    const width = Math.max(240, chartBox.clientWidth);
    chartBox.replaceChildren(
      el("h3", {}, "Shared works per year"),
      lineChart(
        [
          { name: "Shared works", color: cssColor("--s1"), points: toPoints(ps.years, values, null, prov) },
          { name: "Expected by chance", color: cssColor("--text-3"), points: toPoints(ps.years, expected, null, prov), dashed: true },
        ],
        { width, height: 170, share: false, yLabel: "Works" },
      ),
      el(
        "div",
        { class: "legend-row" },
        Object.assign(el("span", { class: "line-key" }), { style: `border-color:${cssColor("--s1")}` }),
        "Shared works",
        Object.assign(el("span", { class: "line-key" }), { style: `border-color:${cssColor("--text-3")};border-top-style:dashed` }),
        "Expected by chance",
      ),
    );
  }

  private renderMissing(): void {
    this.show(el("h2", {}, "Not found"), el("p", { class: "muted" }, "That item isn't in this build."));
  }
}
