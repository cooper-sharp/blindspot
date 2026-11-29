import type { Store } from "../data";
import { toPoints, totalsByYear } from "../data";
import { lineChart } from "../charts";
import { onThemeChange, seriesColor, seriesVar } from "../colors";
import { el, kids } from "../format";
import { parseRef } from "../ids";
import { removeCompare, type AppState, type StateStore } from "../state";

export interface ResolvedSeries {
  name: string;
  years: number[];
  values: number[];
}

/** Look up the yearly series for a field, subfield or topic id. */
export async function resolveSeries(store: Store, id: string): Promise<ResolvedSeries | null> {
  const ref = parseRef(id);
  if (!ref) return null;
  const { core } = store;
  if (ref.kind === "subfield") {
    const sf = store.subById.get(ref.id);
    const values = core.subfields[String(ref.id)];
    return sf && values ? { name: sf.name, years: core.years, values } : null;
  }
  if (ref.kind === "field") {
    const f = store.fieldById.get(ref.id);
    const values = core.fields[String(ref.id)];
    return f && values ? { name: f.name, years: core.years, values } : null;
  }
  if (ref.kind === "topic") {
    const t = store.topicById.get(ref.id);
    const ts = await store.topicSeries();
    const values = ts.series[ref.id];
    return t && values ? { name: t.name, years: ts.years, values } : null;
  }
  return null;
}

export class TimeSeriesView {
  private head: HTMLElement;
  private chart: HTMLElement;
  private seg: HTMLElement;
  private renderToken = 0;

  constructor(
    root: HTMLElement,
    private store: Store,
    private state: StateStore,
  ) {
    root.classList.add("drawer", "card");
    this.head = el("div", { class: "drawer-head" });
    this.chart = el("div", { class: "chart" });
    const mk = (label: string, share: boolean) => {
      const b = el("button", { type: "button" }, label);
      b.addEventListener("click", () => this.state.set({ share }, { replace: true }));
      return b;
    };
    this.seg = el("div", { class: "seg", role: "group", "aria-label": "Units" }, mk("Works", false), mk("Share", true));
    root.append(this.head, this.chart);
    new ResizeObserver(() => this.update(this.state.get())).observe(this.chart);
    onThemeChange(() => this.update(this.state.get()));
  }

  async update(s: AppState): Promise<void> {
    const token = ++this.renderToken;
    const slots = s.cmp
      .map((id, slot) => ({ id, slot }))
      .filter((x): x is { id: string; slot: number } => x.id !== null);
    let preview = false;
    if (!slots.length && s.sel) {
      const ref = parseRef(s.sel);
      // Nothing compared yet: preview the selection (both ends of a pair).
      if (ref?.kind === "pair") slots.push({ id: `sf${ref.a}`, slot: 0 }, { id: `sf${ref.b}`, slot: 1 });
      else slots.push({ id: s.sel, slot: 0 });
      preview = true;
    }

    const resolved = await Promise.all(slots.map((x) => resolveSeries(this.store, x.id)));
    if (token !== this.renderToken) return;

    // header: title, legend chips (also the remove buttons), unit toggle
    const chips = slots.map((x, i) => {
      const r = resolved[i];
      const key = el("span", { class: "line-key" });
      key.style.borderColor = seriesVar(x.slot);
      const chip = el("span", { class: "series-chip" }, key, el("span", { class: "name", title: r?.name ?? x.id }, r?.name ?? x.id));
      if (!preview) {
        const rm = el("button", { type: "button", "aria-label": `Remove ${r?.name ?? x.id} from comparison` }, "×");
        rm.addEventListener("click", () => this.state.set({ cmp: removeCompare(this.state.get().cmp, x.id) }, { replace: true }));
        chip.append(rm);
      }
      return chip;
    });
    this.seg.querySelectorAll("button").forEach((b, i) => b.setAttribute("aria-pressed", String((i === 1) === s.share)));
    this.head.replaceChildren(
      ...kids(
        el("h3", {}, "Growth over time"),
        ...chips,
        preview && el("span", { class: "faint" }, "Use “Compare” to overlay up to 5"),
        this.seg,
      ),
    );

    const series = slots
      .map((x, i) => ({ x, r: resolved[i] }))
      .filter((d) => d.r)
      .map(({ x, r }) => ({
        name: r!.name,
        color: seriesColor(x.slot),
        points: toPoints(r!.years, r!.values, s.share ? totalsByYear(this.store.core) : null, this.store.meta.provisional),
      }));

    if (!series.length) {
      this.chart.replaceChildren(
        el("div", { class: "chart-empty" }, "Select a field, subfield or topic to see its yearly publications."),
      );
      return;
    }
    const width = Math.max(280, this.chart.clientWidth);
    const height = Math.max(140, this.chart.clientHeight - 4);
    this.chart.replaceChildren(lineChart(series, { width, height, share: s.share }));
  }
}
