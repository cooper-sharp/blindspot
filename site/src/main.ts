import "./styles.css";
import { loadStore, type Store } from "./data";
import { el } from "./format";
import { StateStore, toHash, type AppState, type Tab } from "./state";
import type { Profile } from "./profile";
import { DetailView } from "./views/detail";
import { LeaderboardView } from "./views/leaderboard";
import { renderMethods } from "./views/methods";
import { NetworkView } from "./views/network";
import { SearchView } from "./views/search";
import { TimeSeriesView } from "./views/timeseries";
import { FieldPicker } from "./views/picker";
import { loadApiKey, loadSavedFields } from "./prefs";
import { OpenAlexClient } from "./openalex";
import { ProfileView } from "./views/profile";
import { KeyDialog } from "./views/keydialog";

const TAB_LABELS: [Tab, string][] = [
  ["profile", "My research"],
  ["map", "Map"],
  ["blindspots", "Blindspots"],
  ["methods", "Methods"],
];

function shell(app: HTMLElement) {
  const nav = el("nav", { class: "tabs", "aria-label": "Views" });
  const tabLinks = new Map<Tab, HTMLAnchorElement>();
  for (const [tab, label] of TAB_LABELS) {
    const a = el("a", { href: `#/${tab}` }, label);
    tabLinks.set(tab, a);
    nav.append(a);
  }
  const searchBox = el("div");
  const fieldsBtn = el("button", { class: "fields-btn", type: "button", "aria-haspopup": "dialog" });
  const header = el(
    "header",
    { class: "top" },
    el("div", { class: "brand" }, el("h1", {}, "Blindspot"), el("span", { class: "tag" }, "gaps in the literature")),
    nav,
    fieldsBtn,
    searchBox,
  );
  const banner = el("div", { class: "banner", role: "note" });
  banner.hidden = true;
  const main = el("main");
  app.replaceChildren(header, banner, main);
  return { tabLinks, searchBox, fieldsBtn, banner, main };
}

interface MockFixture {
  profile: Profile;
  responses: Record<string, unknown>;
}

function start(store: Store, ui: ReturnType<typeof shell>, mock: MockFixture | null) {
  const state = new StateStore();
  const { main, banner, tabLinks, fieldsBtn } = ui;

  // Field choice: a shared link's `fields` wins; otherwise use this browser's saved choice.
  // (First-time visitors start on "My research", so the picker no longer opens by itself.)
  if (!/[?&]fields=/.test(location.hash)) {
    const saved = loadSavedFields();
    if (saved) state.set({ fields: saved.filter((id) => store.fieldById.has(id)) }, { replace: true });
  }
  const picker = new FieldPicker(store, state);
  fieldsBtn.addEventListener("click", () => picker.open());

  if (store.meta.partial) {
    const fields = store.meta.limited_to_fields
      ?.map((id) => store.fieldById.get(id)?.name)
      .filter(Boolean)
      .join(" and ");
    banner.append(
      el("strong", {}, "Sample data. "),
      fields
        ? `Links and blindspots were measured only for ${fields}, without an API key. `
        : "Some queries were cut off because no API key was used. ",
      "Run the full pipeline for complete results.",
    );
    banner.hidden = false;
  }

  const mapView = el("section", { class: "view map-view", "aria-label": "Map" });
  if (!banner.hidden) mapView.classList.add("has-banner");
  const mapBox = el("div");
  const panelBox = el("aside", { "aria-label": "Details" });
  const drawerBox = el("section", { "aria-label": "Growth over time" });
  mapView.append(mapBox, panelBox, drawerBox);
  const profileView = el("section", { class: "view", "aria-label": "My research" });
  const boardView = el("section", { class: "view" });
  const methodsView = el("section", { class: "view" });
  main.append(profileView, mapView, boardView, methodsView);

  const network = new NetworkView(mapBox, store, state);
  const detail = new DetailView(panelBox, store, state);
  const series = new TimeSeriesView(drawerBox, store, state);
  const board = new LeaderboardView(boardView, store, state);
  renderMethods(methodsView, store);
  new SearchView(ui.searchBox, store, state);

  const client = new OpenAlexClient({ getKey: loadApiKey, mock: mock?.responses ?? null });
  let profile: ProfileView | null = null;
  const keyDialog = new KeyDialog(() => {
    client.keyChanged();
    if (state.get().tab === "profile") profile?.update(state.get());
  });
  profile = new ProfileView(
    profileView,
    store,
    state,
    client,
    (fp) => network.setProfile(fp?.subfields ?? null),
    () => keyDialog.open(),
    mock?.profile ?? null,
  );
  if (import.meta.env.DEV) {
    // Dev aids: record a mock fixture from this session, and inspect the last refusal.
    const dev = window as unknown as { __blindspotExport?: () => unknown; __blindspotLastFailure?: () => unknown };
    dev.__blindspotExport = () => client.exportCache();
    dev.__blindspotLastFailure = () => client.lastFailure;
  }

  const apply = (s: AppState, prev: AppState | null) => {
    const n = s.fields?.length ?? 0;
    fieldsBtn.replaceChildren(
      el("span", { class: "fields-dot", "aria-hidden": "true" }),
      n ? `${n} ${n === 1 ? "field" : "fields"}` : "All fields",
    );
    fieldsBtn.setAttribute("aria-label", `${n ? `${n} ${n === 1 ? "field" : "fields"}` : "All fields"}: change fields`);
    fieldsBtn.title = n
      ? `Showing: ${s.fields!.map((f) => store.fieldById.get(f)?.name).join(", ")}. Click to change.`
      : "Choose the fields you want to explore";
    const fieldsChanged = !!prev && (prev.fields ?? []).join() !== (s.fields ?? []).join();
    profileView.hidden = s.tab !== "profile";
    banner.hidden = !store.meta.partial || s.tab === "profile";
    fieldsBtn.hidden = s.tab === "profile";
    mapView.hidden = s.tab !== "map";
    boardView.hidden = s.tab !== "blindspots";
    methodsView.hidden = s.tab !== "methods";
    for (const [tab, a] of tabLinks) {
      if (tab === s.tab) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    }
    // Tab links keep the rest of the state (selection, comparison, filters).
    for (const [tab, a] of tabLinks) a.href = toHash({ ...s, tab });
    if (s.tab === "map") {
      if (!prev || prev.sel !== s.sel || prev.tab !== "map" || fieldsChanged) detail.render(s);
      else if (prev.cmp.join() !== s.cmp.join()) detail.render(s);
      network.update(s, prev ?? s);
      void series.update(s);
      if (prev && prev.tab !== "map") network.initialView();
    }
    if (s.tab === "profile") profile!.update(s);
    if (s.tab === "blindspots") board.update(s);
    if (s.tab === "methods" && prev?.tab !== "methods") window.scrollTo(0, 0);
  };
  state.subscribe((s, prev) => apply(s, prev));
  apply(state.get(), null);
  network.initialView();
}

async function boot() {
  const app = document.getElementById("app")!;
  const ui = shell(app);
  ui.main.append(el("div", { class: "loading" }, "Loading the map…"));
  try {
    const store = await loadStore();
    // ?mock=1 serves the research-profile searches from a recorded sample (no network, no cost).
    const mock =
      new URLSearchParams(location.search).get("mock") === "1"
        ? ((await fetch("./data/openalex-mock.json")
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null)) as MockFixture | null)
        : null;
    ui.main.replaceChildren();
    start(store, ui, mock);
  } catch (err) {
    console.error(err);
    ui.main.replaceChildren(
      el(
        "div",
        { class: "error" },
        el("h2", {}, "Couldn't load the data"),
        el("p", {}, String((err as Error).message)),
        el("p", { class: "faint" }, "Running locally? Try `npm run data:fixture` to copy in the sample data."),
      ),
    );
  }
}

void boot();
