import type { Store } from "../data";
import { domainVar } from "../colors";
import { el } from "../format";
import { saveFields } from "../prefs";
import type { StateStore } from "../state";

/**
 * "Which fields do you want to explore?" Shown on a first visit and from the header's
 * Fields button. The choice goes into the URL (so links share it) and this browser's storage.
 */
export class FieldPicker {
  private dialog: HTMLDialogElement;
  private boxes = new Map<number, HTMLInputElement>();
  private count: HTMLElement;
  private apply: HTMLButtonElement;
  private firstRun = false;

  constructor(
    store: Store,
    private state: StateStore,
  ) {
    this.dialog = el("dialog", { class: "picker", "aria-labelledby": "picker-title" });
    this.count = el("span", { class: "faint", "aria-live": "polite" });
    this.apply = el("button", { class: "btn primary", type: "button" }, "Show fields");
    this.apply.addEventListener("click", () => this.commit(this.selected()));
    const everything = el("button", { class: "btn", type: "button" }, "Show everything");
    everything.addEventListener("click", () => this.commit(null));

    const body = el("div", { class: "picker-body" });
    const domains = [...store.domains].sort((a, b) => a.name.localeCompare(b.name));
    for (const d of domains) {
      const fields = store.fields.filter((f) => f.domain === d.id).sort((a, b) => a.name.localeCompare(b.name));
      if (!fields.length) continue;
      const sw = el("span", { class: "swatch" });
      sw.style.background = domainVar(d.id);
      const toggle = el("button", { class: "link-btn", type: "button" }, "Select all");
      const grid = el("div", { class: "picker-grid" });
      for (const f of fields) {
        const box = el("input", { type: "checkbox", value: String(f.id) });
        box.addEventListener("change", () => this.sync());
        this.boxes.set(f.id, box);
        const n = store.subfields.filter((s) => s.field === f.id).length;
        grid.append(
          el(
            "label",
            { class: "picker-item" },
            box,
            el("span", {}, f.name),
            el("span", { class: "faint", title: `${n} subfields` }, String(n)),
          ),
        );
      }
      toggle.addEventListener("click", () => {
        const all = fields.every((f) => this.boxes.get(f.id)!.checked);
        fields.forEach((f) => (this.boxes.get(f.id)!.checked = !all));
        this.sync();
      });
      body.append(el("fieldset", { class: "picker-domain" }, el("legend", {}, sw, d.name, toggle), grid));
    }

    const close = el("button", { class: "btn square picker-close", type: "button", "aria-label": "Close" }, "×");
    close.addEventListener("click", () => this.dismiss());
    this.dialog.addEventListener("cancel", (ev) => {
      ev.preventDefault();
      this.dismiss();
    });
    this.dialog.append(
      el(
        "div",
        { class: "picker-head" },
        el("h2", { id: "picker-title" }, "Which fields do you want to explore?"),
        el(
          "p",
          { class: "muted" },
          "Pick the areas you work in or care about. The map and the leaderboard will focus on them. ",
          "A subfield's links into other fields still appear in its details, and you can change this any time from the Fields button.",
        ),
        close,
      ),
      body,
      el("div", { class: "picker-foot" }, everything, el("span", { class: "spacer" }), this.count, this.apply),
    );
    document.body.append(this.dialog);
  }

  private selected(): number[] {
    return [...this.boxes].filter(([, b]) => b.checked).map(([id]) => id).sort((a, b) => a - b);
  }

  private sync(): void {
    const n = this.selected().length;
    this.count.textContent = n ? `${n} selected` : "Nothing selected";
    this.apply.textContent = n === 1 ? "Show 1 field" : `Show ${n} fields`;
    this.apply.disabled = n === 0;
    this.dialog.querySelectorAll<HTMLFieldSetElement>("fieldset").forEach((fs) => {
      const boxes = [...fs.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
      const btn = fs.querySelector<HTMLButtonElement>(".link-btn");
      if (btn) btn.textContent = boxes.every((b) => b.checked) ? "Clear" : "Select all";
    });
  }

  open(opts: { firstRun?: boolean } = {}): void {
    this.firstRun = !!opts.firstRun;
    const current = new Set(this.state.get().fields ?? []);
    this.boxes.forEach((b, id) => (b.checked = current.has(id)));
    this.sync();
    if (!this.dialog.open) this.dialog.showModal();
  }

  private commit(fields: number[] | null): void {
    saveFields(fields);
    this.dialog.close();
    const s = this.state.get();
    // Drop a leaderboard field filter that's no longer in scope.
    const field = fields && s.field && !fields.includes(s.field) ? null : s.field;
    this.state.set({ fields, field });
  }

  /** Closing without choosing: on a first visit that means "everything", and we don't ask again. */
  private dismiss(): void {
    if (this.firstRun) saveFields(null);
    this.dialog.close();
  }
}
