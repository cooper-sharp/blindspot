import type { Store } from "../data";
import { toPoints } from "../data";
import { lineChart } from "../charts";
import { cssColor, domainVar } from "../colors";
import { el, fmtCount, fmtFull, kids, type Child } from "../format";
import { AllowanceError, KeyError, type OpenAlexClient, type Usage } from "../openalex";
import { loadLastProfile, saveLastProfile } from "../prefs";
import {
  andExpr,
  cleanFacet,
  computeCells,
  countQuery,
  estimateSearches,
  EXAMPLE_PROFILE,
  facetExpr,
  facetLabel,
  facetsFromParams,
  facetsToParams,
  fingerprint,
  isEmptyProfile,
  mainFields,
  MAX_METHODS,
  MAX_THEMES,
  orExpr,
  PAGE_SIZE,
  PAPER_TABS,
  papersQuery,
  planGrid,
  leastExplored,
  broadTheme,
  topicsQuery,
  yearsQuery,
  type Cell,
  type Facet,
  type Fingerprint,
  type GridPlan,
  type GroupRow,
  type PaperTab,
  type Params,
  type Profile,
  type QueryContext,
} from "../profile";
import type { AppState, StateStore } from "../state";

const WORKS = "/works";
const OPENALEX_WEB = "https://openalex.org";

interface Paper {
  id: string;
  display_name: string | null;
  publication_year: number | null;
  doi: string | null;
  cited_by_count: number;
  primary_location?: { source?: { display_name?: string } | null } | null;
  open_access?: { is_oa?: boolean; oa_url?: string | null } | null;
  authorships?: { author?: { display_name?: string } }[];
}

interface ListResponse {
  meta: { count: number };
  results: Paper[];
}

interface GroupResponse {
  meta: { count: number };
  group_by: GroupRow[];
}

interface RunModel {
  profile: Profile;
  key: string;
  counts: Map<string, number>;
  cellCounts: Map<string, number>;
  themeGroups: GroupRow[][];
  coreGroups: GroupRow[] | null;
  grid: GridPlan;
  error: Error | null;
  done: boolean;
  total: number;
  finished: number;
  papers: { tab: PaperTab; methods: Set<number>; items: Paper[]; total: number | null; page: number; loading: boolean; fallback: boolean };
  drill: { row: string; col: string; label: string; expr: string; papers: Paper[] | null; total: number | null; years: GroupRow[] | null } | null;
}

const profileKey = (p: Profile) => {
  const params = new URLSearchParams();
  facetsToParams(p, params);
  return params.toString();
};

export class ProfileView {
  private form: HTMLElement;
  private results: HTMLElement;
  private usageLine: HTMLElement;
  private run: RunModel | null = null;
  private ctrl: AbortController | null = null;
  private renderQueued = false;
  private draft: Profile;
  private editing: { kind: "theme" | "method"; index: number } | null = null;
  private restored = false;

  constructor(
    root: HTMLElement,
    private store: Store,
    private state: StateStore,
    private client: OpenAlexClient,
    private onFingerprint: (fp: Fingerprint | null) => void,
    private openKeyDialog: () => void,
    /** In ?mock=1 mode, the profile the recorded sample answers. */
    private mockProfile: Profile | null = null,
  ) {
    root.classList.add("profile-page");
    this.draft = state.get().profile;
    this.form = el("section", { class: "card profile-form", "aria-labelledby": "profile-title" });
    this.results = el("div", { class: "profile-results" });
    this.usageLine = el("div", { class: "usage-line" });
    root.append(this.form, this.results, this.usageLine);
    client.onUsage((u) => this.renderUsage(u));
    this.renderUsage(client.usage);
  }

  private get ctx(): QueryContext {
    const m = this.store.meta;
    return { workTypes: m.work_types, window: m.window, lastYear: m.years[1] };
  }

  // ------------------------------------------------------------ lifecycle

  update(s: AppState): void {
    let profile = s.profile;
    if (isEmptyProfile(profile) && !this.run && !this.restored) {
      // Reopen the last profile this browser ran (once per visit, so "Clear" sticks).
      this.restored = true;
      if (this.mockProfile) {
        this.state.set({ profile: this.mockProfile }, { replace: true });
        return;
      }
      const saved = loadLastProfile();
      if (saved) {
        profile = facetsFromParams(new URLSearchParams(saved));
        if (!isEmptyProfile(profile)) {
          this.state.set({ profile }, { replace: true });
          return;
        }
      }
    }
    this.draft = profile;
    this.renderForm();
    // Show results straight away when everything is already cached (no cost).
    if (!isEmptyProfile(profile) && profile.themes.length && this.run?.key !== profileKey(profile) && this.uncachedSearches(profile) === 0) {
      void this.start(profile);
    }
    this.renderResults();
  }

  private setDraft(p: Profile): void {
    this.draft = p;
    this.state.set({ profile: p }, { replace: true });
  }

  /** Searches a run would actually pay for, after the cache. */
  private uncachedSearches(p: Profile): number {
    return this.allQueries(p).filter((q) => !this.client.isCached(WORKS, q)).length;
  }

  private allQueries(p: Profile): Params[] {
    const ctx = this.ctx;
    const grid = planGrid(p);
    const qs: Params[] = [
      ...p.themes.map((f) => topicsQuery(p, ctx, facetExpr(f))),
      ...p.methods.map((f) => countQuery(p, ctx, facetExpr(f))),
      ...grid.cells.map((c) => countQuery(p, ctx, c.expr)),
    ];
    if (p.themes.length > 1) qs.push(topicsQuery(p, ctx, andExpr(p.themes)));
    if (p.themes.length) qs.push(papersQuery(p, ctx, andExpr(p.themes), "best", 1));
    return qs;
  }

  // ----------------------------------------------------------------- form

  private renderForm(): void {
    const p = this.draft;
    const total = estimateSearches(p);
    const toPay = p.themes.length ? this.uncachedSearches(p) : 0;
    const runBtn = el(
      "button",
      { class: "btn primary run-btn", type: "button" },
      !p.themes.length
        ? "Search the literature"
        : toPay === 0 && total
          ? "Show results"
          : `Search the literature · ${toPay} ${toPay === 1 ? "search" : "searches"}`,
    );
    runBtn.disabled = !p.themes.length;
    runBtn.addEventListener("click", () => {
      // Include anything typed but not yet added with Enter.
      let next = this.draft;
      this.form.querySelectorAll<HTMLInputElement>(".chip-input").forEach((input) => {
        const facet = cleanFacet(input.value.split(";"));
        if (!facet.length) return;
        const kind = input.dataset.kind as "theme" | "method";
        const list = kind === "theme" ? next.themes : next.methods;
        if (list.length < (kind === "theme" ? MAX_THEMES : MAX_METHODS)) {
          next = kind === "theme" ? { ...next, themes: [...list, facet] } : { ...next, methods: [...list, facet] };
        }
      });
      if (next !== this.draft) this.setDraft(next);
      void this.start(next);
    });

    const example = el("button", { class: "btn", type: "button" }, "Try an example");
    example.addEventListener("click", () => this.setDraft(EXAMPLE_PROFILE));
    const clear = el("button", { class: "btn", type: "button" }, "Clear");
    clear.addEventListener("click", () => this.setDraft({ themes: [], methods: [], windowOnly: p.windowOnly }));

    const windowBox = el("input", { type: "checkbox", id: "window-only" });
    windowBox.checked = p.windowOnly;
    windowBox.addEventListener("change", () => this.setDraft({ ...this.draft, windowOnly: windowBox.checked }));
    const [w0, w1] = this.store.meta.window;

    const stale = this.run && this.run.key !== profileKey(p) && !isEmptyProfile(p);

    this.form.replaceChildren(
      ...kids(
        el("h2", { id: "profile-title" }, "Describe your research"),
        el(
          "p",
          { class: "muted" },
          "Add the themes you study and the methods you use. Each can have synonyms. Blindspot searches paper titles and abstracts in OpenAlex for the most relevant papers, and shows which of your themes and methods are rarely combined.",
        ),
        this.facetGroup("theme", "Themes", "What you study, e.g. reward processing", p.themes, MAX_THEMES),
        this.facetGroup("method", "Methods & paradigms", "How you study it, e.g. fMRI", p.methods, MAX_METHODS),
        el(
          "div",
          { class: "form-actions" },
          runBtn,
          example,
          clear,
          el("label", { class: "check", for: "window-only" }, windowBox, `Only ${w0}–${w1}`),
          !p.themes.length ? el("span", { class: "faint" }, "Add at least one theme to search.") : null,
          stale ? el("span", { class: "faint" }, "Your profile changed since the last search.") : null,
        ),
      ),
    );
  }

  private facetGroup(kind: "theme" | "method", title: string, placeholder: string, facets: Facet[], max: number): HTMLElement {
    const chips = el("div", { class: "chips" });
    facets.forEach((f, i) => chips.append(this.chip(kind, f, i)));
    if (facets.length < max) {
      const input = el("input", {
        type: "text",
        class: "chip-input",
        placeholder: facets.length ? "Add another…" : placeholder,
        "aria-label": `Add a ${kind}`,
        "data-kind": kind,
      });
      if (kind === "theme" && !facets.length) {
        input.addEventListener("input", () => {
          const btn = this.form.querySelector<HTMLButtonElement>(".run-btn");
          if (btn) btn.disabled = !input.value.trim();
        });
      }
      input.addEventListener("keydown", (ev) => {
        if (ev.key !== "Enter") return;
        ev.preventDefault();
        const facet = cleanFacet(input.value.split(";"));
        if (!facet.length) return;
        this.setDraft(this.withFacets(kind, [...facets, facet]));
        later(() => (this.form.querySelector<HTMLInputElement>(`input[aria-label="Add a ${kind}"]`) ?? null)?.focus());
      });
      chips.append(input);
    }
    return el(
      "div",
      { class: "facet-group" },
      el("div", { class: "facet-head" }, el("h3", {}, title), el("span", { class: "faint" }, "Press Enter to add. Separate synonyms with ;")),
      chips,
    );
  }

  private withFacets(kind: "theme" | "method", facets: Facet[]): Profile {
    return kind === "theme" ? { ...this.draft, themes: facets } : { ...this.draft, methods: facets };
  }

  private chip(kind: "theme" | "method", f: Facet, index: number): HTMLElement {
    const list = kind === "theme" ? this.draft.themes : this.draft.methods;
    if (this.editing?.kind === kind && this.editing.index === index) {
      const input = el("input", { type: "text", class: "chip-edit", value: f.join("; "), "aria-label": `Edit ${facetLabel(f)}` });
      const save = () => {
        if (!this.editing) return; // already saved or cancelled
        const facet = cleanFacet(input.value.split(";"));
        this.editing = null;
        const next = [...list];
        if (facet.length) next[index] = facet;
        else next.splice(index, 1);
        this.setDraft(this.withFacets(kind, next));
      };
      input.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") save();
        if (ev.key === "Escape") {
          this.editing = null;
          this.renderForm();
        }
      });
      input.addEventListener("blur", save);
      later(() => input.focus());
      return input;
    }
    const label = el(
      "button",
      {
        class: "chip-label",
        type: "button",
        "aria-label": `${facetLabel(f)}${f.length > 1 ? `, also matches ${f.slice(1).join(", ")}` : ""}. Edit`,
      },
      facetLabel(f),
      f.length > 1 ? el("span", { class: "chip-syn" }, `+${f.length - 1}`) : null,
    );
    label.addEventListener("click", () => {
      this.editing = { kind, index };
      this.renderForm();
    });
    const remove = el("button", { class: "chip-x", type: "button", "aria-label": `Remove ${facetLabel(f)}` }, "×");
    remove.addEventListener("click", () => this.setDraft(this.withFacets(kind, list.filter((_, i) => i !== index))));
    return el("span", { class: `chip-facet ${kind}` }, label, remove);
  }

  // ------------------------------------------------------------------ run

  private async start(p: Profile): Promise<void> {
    if (!p.themes.length) return;
    this.ctrl?.abort();
    const ctrl = (this.ctrl = new AbortController());
    const ctx = this.ctx;
    const grid = planGrid(p);
    const run: RunModel = (this.run = {
      profile: p,
      key: profileKey(p),
      counts: new Map(),
      cellCounts: new Map(),
      themeGroups: [],
      coreGroups: null,
      grid,
      error: null,
      done: false,
      total: 0,
      finished: 0,
      papers: { tab: "best", methods: new Set(), items: [], total: null, page: 1, loading: true, fallback: false },
      drill: null,
    });
    saveLastProfile(run.key);
    this.renderForm();
    this.queueRender();

    const get = <T>(params: Params) => this.client.get<T>(WORKS, params, ctrl.signal);
    const fail = (e: unknown) => {
      if ((e as Error)?.name === "AbortError") return;
      if (!run.error || e instanceof AllowanceError || e instanceof KeyError) run.error = e as Error;
      this.queueRender();
    };
    const jobs: Promise<unknown>[] = [];
    p.themes.forEach((f, i) =>
      jobs.push(
        get<GroupResponse>(topicsQuery(p, ctx, facetExpr(f)))
          .then((d) => {
            run.counts.set(`t${i}`, d.meta.count);
            run.themeGroups[i] = d.group_by;
            this.queueRender();
          })
          .catch(fail),
      ),
    );
    p.methods.forEach((f, i) =>
      jobs.push(
        get<ListResponse>(countQuery(p, ctx, facetExpr(f)))
          .then((d) => {
            run.counts.set(`m${i}`, d.meta.count);
            this.queueRender();
          })
          .catch(fail),
      ),
    );
    const core =
      p.themes.length > 1
        ? get<GroupResponse>(topicsQuery(p, ctx, andExpr(p.themes))).then((d) => {
            run.counts.set("all", d.meta.count);
            run.coreGroups = d.group_by;
            return d.meta.count;
          })
        : null;
    if (core) jobs.push(core.catch(fail));
    grid.cells.forEach((c) =>
      jobs.push(
        get<ListResponse>(countQuery(p, ctx, c.expr))
          .then((d) => {
            run.cellCounts.set(`${c.row}|${c.col}`, d.meta.count);
            this.queueRender();
          })
          .catch(fail),
      ),
    );
    // Papers: all themes together, or any of them if that's too narrow.
    jobs.push(
      (async () => {
        const n = core ? await core.catch(() => null) : null;
        run.papers.fallback = core !== null && n !== null && n < PAGE_SIZE;
        await this.loadPapers(run, false);
      })().catch(fail),
    );
    run.total = jobs.length;
    jobs.forEach((j) =>
      j.finally(() => {
        run.finished++;
        this.queueRender();
      }),
    );
    await Promise.allSettled(jobs);
    if (this.run !== run) return;
    run.done = true;
    this.onFingerprint(this.fingerprintFor(run));
    this.renderForm();
    this.queueRender();
  }

  private paperExpr(run: RunModel): string {
    const p = run.profile;
    const methods = [...run.papers.methods].map((i) => p.methods[i]).filter(Boolean);
    const themes = run.papers.fallback ? orExpr(p.themes) : andExpr(p.themes);
    return [themes, ...methods.map(facetExpr)].join(" AND ");
  }

  private async loadPapers(run: RunModel, append: boolean): Promise<void> {
    const pp = run.papers;
    pp.loading = true;
    this.queueRender();
    try {
      const d = await this.client.get<ListResponse>(
        WORKS,
        papersQuery(run.profile, this.ctx, this.paperExpr(run), pp.tab, pp.page),
        this.ctrl?.signal,
      );
      if (this.run !== run) return;
      pp.items = append ? [...pp.items, ...d.results] : d.results;
      pp.total = d.meta.count;
    } catch (e) {
      if ((e as Error)?.name !== "AbortError") run.error = e as Error;
    } finally {
      pp.loading = false;
      this.queueRender();
    }
  }

  private async openCell(run: RunModel, cell: Cell): Promise<void> {
    const plan = run.grid;
    const row = plan.rows.find((r) => r.id === cell.row)!;
    const col = plan.cols.find((c) => c.id === cell.col)!;
    const expr = plan.cells.find((c) => c.row === cell.row && c.col === cell.col)!.expr;
    run.drill = { row: cell.row, col: cell.col, label: `${row.label} × ${col.label}`, expr, papers: null, total: null, years: null };
    this.queueRender();
    const drill = run.drill;
    const ctx = this.ctx;
    try {
      const [papers, years] = await Promise.all([
        this.client.get<ListResponse>(WORKS, papersQuery(run.profile, ctx, expr, "best", 1), this.ctrl?.signal),
        this.client.get<GroupResponse>(WORKS, yearsQuery(run.profile, ctx, expr), this.ctrl?.signal),
      ]);
      if (run.drill !== drill) return;
      drill.papers = papers.results;
      drill.total = papers.meta.count;
      drill.years = years.group_by;
    } catch (e) {
      if ((e as Error)?.name !== "AbortError") run.error = e as Error;
    }
    this.queueRender();
    later(() => this.results.querySelector(".drill")?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
  }

  private fingerprintFor(run: RunModel): Fingerprint | null {
    // The niche (all themes together) if it's big enough to say something, else every theme combined.
    let groups = run.coreGroups ?? run.themeGroups[0] ?? null;
    if (run.coreGroups && (run.counts.get("all") ?? 0) < 100) {
      const merged = new Map<string, GroupRow>();
      for (const g of run.themeGroups.flat().filter(Boolean)) {
        const m = merged.get(g.key);
        merged.set(g.key, m ? { ...m, count: m.count + g.count } : { ...g });
      }
      groups = [...merged.values()];
    }
    return groups && groups.length ? fingerprint(groups, this.store) : null;
  }

  // -------------------------------------------------------------- results

  private queueRender(): void {
    if (this.renderQueued) return;
    this.renderQueued = true;
    later(() => {
      this.renderQueued = false;
      this.renderResults();
    });
  }

  private renderResults(): void {
    const run = this.run;
    if (!run) {
      this.results.replaceChildren(this.emptyState());
      return;
    }
    const cells = computeCells(run.grid, run.counts, run.cellCounts);
    const fp = run.done ? this.fingerprintFor(run) : null;
    const progress =
      !run.done && run.total
        ? el(
            "p",
            { class: "progress", role: "status" },
            `Searching OpenAlex… ${run.finished} of ${run.total} done. `,
            this.client.usage.withKey
              ? ""
              : "Searches with several synonyms are limited to one per second without a key, so this takes a few seconds.",
          )
        : null;
    this.results.replaceChildren(
      ...kids(
        progress,
        run.error ? this.errorBox(run.error) : null,
        this.summary(run),
        this.papersSection(run),
        this.gridSection(run, cells),
        this.whereSection(run, fp),
      ),
    );
  }

  private emptyState(): HTMLElement {
    return el(
      "div",
      { class: "card empty-results" },
      el("h3", {}, "What you'll get"),
      el(
        "ul",
        {},
        el("li", {}, el("strong", {}, "Most relevant papers"), ", for your themes together, optionally narrowed to your methods."),
        el("li", {}, el("strong", {}, "How your themes and methods connect"), ": which combinations are well studied and which are rarely tried."),
        el("li", {}, el("strong", {}, "Where your research sits"), " among OpenAlex topics, and on the map."),
      ),
    );
  }

  private errorBox(e: Error): HTMLElement {
    const box = el("div", { class: "card notice", role: "alert" });
    if (e instanceof AllowanceError) {
      const btn = el("button", { class: "btn primary", type: "button" }, "Use my own free key");
      btn.addEventListener("click", () => this.openKeyDialog());
      box.append(
        el("strong", {}, "Out of free searches for today. "),
        e.message === new AllowanceError().message
          ? "OpenAlex gives each network a small free daily allowance, and it has run out (it resets daily). With your own free key you get far more."
          : e.message,
        el("div", { class: "actions" }, btn),
      );
    } else if (e instanceof KeyError) {
      const btn = el("button", { class: "btn primary", type: "button" }, "Change key");
      btn.addEventListener("click", () => this.openKeyDialog());
      box.append(el("strong", {}, "Key not accepted. "), "OpenAlex didn't accept the API key saved in this browser.", el("div", { class: "actions" }, btn));
    } else {
      box.append(el("strong", {}, "Something went wrong. "), e.message);
    }
    return box;
  }

  private summary(run: RunModel): HTMLElement {
    const p = run.profile;
    const tile = (label: string, n: number | undefined, kind: string) =>
      el(
        "div",
        { class: `stat facet-stat ${kind}` },
        el("div", { class: "v" }, n === undefined ? "…" : fmtCount(n)),
        el("div", { class: "l" }, label),
      );
    return el(
      "div",
      { class: "summary" },
      ...p.themes.map((f, i) => tile(facetLabel(f), run.counts.get(`t${i}`), "theme")),
      ...p.methods.map((f, i) => tile(facetLabel(f), run.counts.get(`m${i}`), "method")),
      p.themes.length > 1 ? tile("all themes together", run.counts.get("all"), "core") : null,
    );
  }

  // --------------------------------------------------------------- papers

  private papersSection(run: RunModel): HTMLElement {
    const pp = run.papers;
    const p = run.profile;
    const tabs = el("div", { class: "seg", role: "tablist", "aria-label": "Sort papers" });
    for (const [tab, label] of PAPER_TABS) {
      const b = el("button", { type: "button", role: "tab", "aria-selected": String(pp.tab === tab), "aria-pressed": String(pp.tab === tab) }, label);
      b.addEventListener("click", () => {
        if (pp.tab === tab) return;
        pp.tab = tab;
        pp.page = 1;
        void this.loadPapers(run, false);
      });
      tabs.append(b);
    }
    const methodChips = p.methods.length
      ? el(
          "div",
          { class: "method-filter" },
          el("span", { class: "faint" }, "Also using:"),
          ...p.methods.map((f, i) => {
            const on = pp.methods.has(i);
            const b = el("button", { class: "chip", type: "button", "aria-pressed": String(on) }, facetLabel(f));
            b.addEventListener("click", () => {
              if (on) pp.methods.delete(i);
              else pp.methods.add(i);
              pp.page = 1;
              void this.loadPapers(run, false);
            });
            return b;
          }),
        )
      : null;
    const list = el("ol", { class: "papers-list" });
    pp.items.forEach((w) => list.append(this.paperRow(w)));
    const more = el("button", { class: "btn", type: "button" }, pp.loading ? "Loading…" : "Load more");
    more.disabled = pp.loading;
    more.addEventListener("click", () => {
      pp.page++;
      void this.loadPapers(run, true);
    });
    const themesText = p.themes.map(facetLabel).join(pp.fallback ? " or " : " + ");
    return el(
      "section",
      { class: "card section" },
      ...kids(
        el(
          "div",
          { class: "section-head" },
          el("h3", {}, "Most relevant papers"),
          el("span", { class: "faint" }, pp.total === null ? "" : `${fmtFull(pp.total)} matching works`),
          tabs,
        ),
        el(
          "p",
          { class: "faint small" },
          `Title or abstract mentions ${themesText}`,
          pp.methods.size ? ` and ${[...pp.methods].map((i) => facetLabel(p.methods[i])).join(" + ")}` : "",
          ".",
          pp.fallback ? " Few papers combine all your themes, so these match any of them." : "",
        ),
        methodChips,
        pp.items.length ? list : el("p", { class: "faint" }, pp.loading ? "Searching…" : "No papers match."),
        pp.total !== null && pp.items.length < pp.total && pp.items.length ? el("div", { class: "actions" }, more) : null,
      ),
    );
  }

  private paperRow(w: Paper): HTMLElement {
    const href = w.doi ?? `${OPENALEX_WEB}/${String(w.id).split("/").pop()}`;
    const authors = (w.authorships ?? []).map((a) => a.author?.display_name).filter(Boolean) as string[];
    const authorText = authors.length > 3 ? `${authors.slice(0, 3).join(", ")} et al.` : authors.join(", ");
    const venue = w.primary_location?.source?.display_name;
    const oa = w.open_access?.is_oa && w.open_access.oa_url;
    return el(
      "li",
      { class: "paper" },
      el("a", { href, target: "_blank", rel: "noopener", class: "paper-title" }, w.display_name ?? "Untitled"),
      el(
        "div",
        { class: "paper-meta" },
        [w.publication_year, venue, authorText].filter(Boolean).join(" · "),
        el("span", { class: "cites" }, ` · ${fmtFull(w.cited_by_count)} citations`),
        oa ? el("a", { class: "oa", href: w.open_access!.oa_url!, target: "_blank", rel: "noopener" }, "Open access") : null,
      ),
    );
  }

  // ----------------------------------------------------------------- grid

  private gridSection(run: RunModel, cells: Cell[]): HTMLElement {
    const plan = run.grid;
    const byKey = new Map(cells.map((c) => [`${c.row}|${c.col}`, c]));
    const leads = leastExplored(plan, cells);
    const rareKeys = new Set(leads.map((l) => `${l.cell.row}|${l.cell.col}`));
    const label = (id: string) => [...plan.rows, ...plan.cols].find((a) => a.id === id)?.label ?? id;

    const table = el("table", { class: "grid-table" });
    const head = el("tr", {}, el("th", { scope: "col" }, plan.mode === "theme-method" ? "Theme \\ method" : ""));
    plan.cols.forEach((c) => {
      const n = run.counts.get(c.id);
      head.append(el("th", { scope: "col" }, c.label, el("div", { class: "faint small" }, n === undefined ? "…" : `${fmtCount(n)} works`)));
    });
    table.append(el("thead", {}, head));
    const body = el("tbody");
    for (const r of plan.rows) {
      const n = run.counts.get(r.id);
      const tr = el(
        "tr",
        {},
        el("th", { scope: "row", class: r.id === "all" ? "all-row" : "" }, r.label, el("div", { class: "faint small" }, n === undefined ? "…" : `${fmtCount(n)} works`)),
      );
      const rowShares = plan.cols.map((c) => byKey.get(`${r.id}|${c.id}`)?.share ?? 0);
      const maxShare = Math.max(...rowShares, 1e-9);
      for (const c of plan.cols) {
        const cell = byKey.get(`${r.id}|${c.id}`);
        if (!cell) {
          tr.append(el("td", { class: "grid-na" }, plan.mode === "theme-theme" ? "" : "…"));
          continue;
        }
        const key = `${r.id}|${c.id}`;
        const btn = el(
          "button",
          { type: "button", class: "grid-cell", "aria-label": `${r.label} with ${c.label}` },
          el("span", { class: "n" }, cell.n === null ? "…" : fmtCount(cell.n)),
          el("span", { class: "s" }, cell.share === null ? "" : `${pct(cell.share)} of row`),
        );
        if (cell.share !== null) {
          btn.style.background = `color-mix(in srgb, var(--accent) ${Math.round(6 + 40 * (cell.share / maxShare))}%, var(--surface))`;
        }
        if (rareKeys.has(key)) btn.classList.add("rare");
        if (run.drill && run.drill.row === r.id && run.drill.col === c.id) btn.classList.add("open");
        btn.disabled = cell.n === null || cell.n === 0;
        btn.addEventListener("click", () => void this.openCell(run, cell));
        tr.append(el("td", {}, btn));
      }
      body.append(tr);
    }
    table.append(body);

    const allDone = plan.cells.every((c) => run.cellCounts.has(`${c.row}|${c.col}`));
    const broad = broadTheme(plan, run.counts);
    const sentence = (l: (typeof leads)[number]) => {
      const c = l.cell;
      const method = label(c.col);
      if (c.row === "all") {
        return `papers combining your themes use ${method} ${pct(c.share!)} of the time, vs ${pct(l.peerShare)} for each theme alone. `;
      }
      const peers = l.peers.map(label).join(" and ");
      return `${label(c.row)} papers use ${method} ${pct(c.share!)} of the time, vs ${pct(l.peerShare)} for ${peers}. `;
    };
    const callouts =
      plan.mode === "theme-method" && plan.rows.length > 1 && allDone
        ? el(
            "div",
            { class: "callouts" },
            ...kids(
              el("h4", {}, "Least explored combinations"),
              leads.length
                ? el(
                    "ul",
                    {},
                    ...leads.map((l) => {
                      const b = el("button", { class: "link-btn", type: "button" }, `See the ${fmtFull(l.cell.n ?? 0)} papers`);
                      b.addEventListener("click", () => void this.openCell(run, l.cell));
                      return el("li", {}, el("strong", {}, `${label(l.cell.row)} × ${label(l.cell.col)}: `), sentence(l), b);
                    }),
                  )
                : el("p", { class: "small" }, "No combination stands out: each method is used about as often across your themes."),
              broad
                ? el(
                    "p",
                    { class: "small" },
                    `Note: “${broad}” matches far more papers than your other themes, so some of its synonyms may be too broad. Click it above to edit.`,
                  )
                : null,
              el(
                "p",
                { class: "faint small" },
                "A combination is flagged when it is used half as often, or less, as in your other themes. These are leads, not verdicts: a rare combination can be an opportunity, or there may be a reason it's uncommon.",
              ),
            ),
          )
        : null;

    return el(
      "section",
      { class: "card section" },
      ...kids(
        el("div", { class: "section-head" }, el("h3", {}, plan.mode === "theme-method" ? "How your themes and methods connect" : "How your themes connect")),
        el(
          "p",
          { class: "faint small" },
          "Each cell counts papers whose title or abstract mentions both. Shading compares cells within a row. Click a cell to see the papers that combine them.",
        ),
        plan.cells.length ? el("div", { class: "table-wrap" }, table) : el("p", { class: "faint" }, "Add a method, or a second theme, to compare combinations."),
        callouts,
        run.drill ? this.drillPanel(run) : null,
      ),
    );
  }

  private drillPanel(run: RunModel): HTMLElement {
    const d = run.drill!;
    const box = el("div", { class: "drill" });
    const close = el("button", { class: "btn square", type: "button", "aria-label": "Close" }, "×");
    close.addEventListener("click", () => {
      run.drill = null;
      this.queueRender();
    });
    const chart = el("div", { class: "drill-chart" });
    if (d.years) {
      const prov = this.store.meta.provisional;
      const ys = d.years.map((g) => ({ year: Number(g.key), n: g.count })).filter((g) => g.year >= 1990 && g.year <= this.ctx.lastYear);
      if (ys.length > 1) {
        const years = ys.map((g) => g.year).sort((a, b) => a - b);
        const full: number[] = [];
        for (let y = years[0]; y <= years[years.length - 1]; y++) full.push(y);
        const byYear = new Map(ys.map((g) => [g.year, g.n]));
        later(() =>
          chart.replaceChildren(
            lineChart(
              [{ name: d.label, color: cssColor("--s1"), points: toPoints(full, full.map((y) => byYear.get(y) ?? 0), null, prov) }],
              { width: Math.max(260, chart.clientWidth), height: 150, share: false, yLabel: "Papers per year" },
            ),
          ),
        );
      }
    }
    const list = el("ol", { class: "papers-list" });
    (d.papers ?? []).forEach((w) => list.append(this.paperRow(w)));
    const filter = `title_and_abstract.search:${d.expr}`;
    box.append(
      el(
        "div",
        { class: "section-head" },
        el("h4", {}, d.label),
        el("span", { class: "faint" }, d.total === null ? "Searching…" : `${fmtFull(d.total)} papers`),
        close,
      ),
      chart,
      d.papers ? (d.papers.length ? list : el("p", { class: "faint" }, "No papers.")) : el("p", { class: "faint" }, "Loading papers…"),
      el(
        "div",
        { class: "actions" },
        el("a", { class: "btn", href: `${OPENALEX_WEB}/works?filter=${encodeURIComponent(filter)}`, target: "_blank", rel: "noopener" }, "Open in OpenAlex ↗"),
      ),
    );
    return box;
  }

  // ----------------------------------------------------------- where it sits

  private whereSection(run: RunModel, fp: Fingerprint | null): HTMLElement | null {
    if (!fp) return run.done ? null : el("section", { class: "card section" }, el("h3", {}, "Where your research sits"), el("p", { class: "faint" }, "Working…"));
    const store = this.store;
    const topList = el("ul", { class: "list" });
    for (const t of fp.topics.slice(0, 8)) {
      const sf = t.subfield !== null ? store.subById.get(t.subfield) : undefined;
      const bar = el("span", { class: "share-bar" }, el("span", {}));
      (bar.firstChild as HTMLElement).style.width = `${Math.round(100 * (t.share / fp.topics[0].share))}%`;
      const dot = el("span", { class: "swatch" });
      dot.style.background = sf ? domainVar(sf.domain) : "var(--text-3)";
      const b = el("button", { class: "row-btn topic-row", type: "button" }, dot, el("span", { class: "name", title: t.name }, t.name), bar, el("span", { class: "val" }, pct(t.share)));
      b.addEventListener("click", () => this.state.set({ tab: "map", sel: t.id, fields: mainFields(fp) }));
      topList.append(el("li", {}, b));
    }
    const fieldsText = mainFields(fp)
      .map((f) => store.fieldById.get(f)?.name)
      .filter(Boolean)
      .join(", ");
    const go = el("button", { class: "btn primary", type: "button" }, "See your neighbourhood on the map");
    go.addEventListener("click", () => this.state.set({ tab: "map", fields: mainFields(fp), sel: null }));
    const basis = run.coreGroups && (run.counts.get("all") ?? 0) >= 100 ? "papers combining your themes" : "papers on any of your themes";
    return el(
      "section",
      { class: "card section" },
      el("div", { class: "section-head" }, el("h3", {}, "Where your research sits")),
      el("p", { class: "faint small" }, `OpenAlex topics of ${basis}. Mostly in ${fieldsText}.`),
      topList,
      el("div", { class: "actions" }, go),
    );
  }

  // ---------------------------------------------------------------- usage

  private renderUsage(u: Usage): void {
    const keyBtn = el("button", { class: "link-btn", type: "button" }, u.withKey ? "Change or remove your key" : "Use my own free key");
    keyBtn.addEventListener("click", () => this.openKeyDialog());
    const parts: Child[] = [
      `${u.calls} ${u.calls === 1 ? "search" : "searches"} this visit (~$${u.costUsd.toFixed(3)})`,
      u.cached ? `, ${u.cached} answered from cache` : "",
      ". ",
      this.mockProfile
        ? "Showing a recorded sample (?mock=1): nothing is sent to OpenAlex. "
        : u.withKey
        ? "Using your own OpenAlex key. "
        : u.remainingUsd !== null
          ? `Free allowance left today on your network: about ${Math.floor(u.remainingUsd / 0.001)} searches. `
          : "Using OpenAlex's free daily allowance. ",
    ];
    this.usageLine.replaceChildren(
      el("p", {}, ...kids(...parts), keyBtn),
      el("p", { class: "faint" }, "Your search phrases are sent to OpenAlex (openalex.org) to run the searches. This site has no server and stores nothing; results are cached only in your browser."),
    );
  }
}

function pct(v: number): string {
  if (v === 0) return "0%";
  const x = v * 100;
  return x >= 10 ? `${x.toFixed(0)}%` : x >= 1 ? `${x.toFixed(1)}%` : `${x.toPrecision(1)}%`;
}

/**
 * Defer to the next task. Not requestAnimationFrame: browsers pause that in background tabs,
 * and a search can take ~15 s, long enough for someone to switch tabs and come back.
 */
function later(fn: () => void): void {
  setTimeout(fn, 0);
}
