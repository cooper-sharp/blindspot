import { EMPTY_PROFILE, facetsFromParams, facetsToParams, type Profile } from "./profile";

// App state lives in the URL hash so every view is shareable:
//   #/map?fields=28,32&sel=sf2805&cmp=sf2805,,sf3205&bs=1&share=1
//   #/blindspots?fields=28,32&type=gap&field=28&q=memory
//   #/methods
//   #/profile?theme=reward processing|reward anticipation&method=fMRI|functional MRI
//
// `fields` is the viewer's chosen set of fields (absent = all fields).
//
// `cmp` keeps a fixed slot per compared item (empty slots allowed), so removing one
// series never repaints the others: colour follows the entity, not its position.

export type Tab = "profile" | "map" | "blindspots" | "methods";
export type ItemType = "all" | "gap" | "topic";

export const MAX_COMPARE = 5;

export interface AppState {
  tab: Tab;
  /** The research profile, serialised on the profile tab only (see profile.ts). */
  profile: Profile;
  fields: number[] | null;
  sel: string | null;
  cmp: (string | null)[];
  bs: boolean;
  share: boolean;
  type: ItemType;
  field: number | null;
  q: string;
}

export const DEFAULT_STATE: AppState = {
  tab: "profile",
  profile: EMPTY_PROFILE,
  fields: null,
  sel: null,
  cmp: [],
  bs: true,
  share: false,
  type: "all",
  field: null,
  q: "",
};

const TABS: Tab[] = ["profile", "map", "blindspots", "methods"];
const SAFE_ID = /^(sf\d+|f\d+|T\d+|p\d+-\d+)$/;

export function parseHash(hash: string): AppState {
  const clean = hash.replace(/^#\/?/, "");
  const [path, query = ""] = clean.split("?");
  const p = new URLSearchParams(query);
  const tab = (TABS as string[]).includes(path) ? (path as Tab) : "profile";
  const sel = p.get("sel");
  const cmp = (p.get("cmp") ?? "")
    .split(",")
    .slice(0, MAX_COMPARE)
    .map((s) => (SAFE_ID.test(s) && !s.startsWith("p") ? s : null));
  while (cmp.length && cmp[cmp.length - 1] === null) cmp.pop();
  const type = p.get("type");
  const field = Number(p.get("field"));
  return {
    tab,
    profile: tab === "profile" ? facetsFromParams(p) : EMPTY_PROFILE,
    fields: parseFieldList(p.get("fields")),
    sel: sel && SAFE_ID.test(sel) ? sel : null,
    cmp,
    bs: p.get("bs") !== "0",
    share: p.get("share") === "1",
    type: type === "gap" || type === "topic" ? type : "all",
    field: Number.isInteger(field) && field > 0 ? field : null,
    q: (p.get("q") ?? "").slice(0, 100),
  };
}

export function parseFieldList(raw: string | null): number[] | null {
  if (!raw) return null;
  const ids = [...new Set(raw.split(",").map(Number))].filter((n) => Number.isInteger(n) && n > 0 && n < 10_000);
  return ids.length ? ids.sort((a, b) => a - b) : null;
}

export function toHash(s: AppState): string {
  const p = new URLSearchParams();
  if (s.fields?.length) p.set("fields", [...s.fields].sort((a, b) => a - b).join(","));
  if (s.sel) p.set("sel", s.sel);
  const cmp = [...s.cmp];
  while (cmp.length && cmp[cmp.length - 1] === null) cmp.pop();
  if (cmp.length) p.set("cmp", cmp.map((c) => c ?? "").join(","));
  if (!s.bs) p.set("bs", "0");
  if (s.share) p.set("share", "1");
  if (s.tab === "profile") facetsToParams(s.profile, p);
  if (s.tab === "blindspots") {
    if (s.type !== "all") p.set("type", s.type);
    if (s.field) p.set("field", String(s.field));
    if (s.q) p.set("q", s.q);
  }
  const q = p.toString().replace(/%2C/g, ",");
  return `#/${s.tab}${q ? "?" + q : ""}`;
}

/** Add an id to the first free compare slot. Returns the same array if full or present. */
export function addCompare(cmp: (string | null)[], id: string): (string | null)[] {
  if (cmp.includes(id)) return cmp;
  const next = [...cmp];
  const free = next.indexOf(null);
  if (free >= 0) next[free] = id;
  else if (next.length < MAX_COMPARE) next.push(id);
  else return cmp;
  return next;
}

export function removeCompare(cmp: (string | null)[], id: string): (string | null)[] {
  const next = cmp.map((c) => (c === id ? null : c));
  while (next.length && next[next.length - 1] === null) next.pop();
  return next;
}

type Listener = (s: AppState, prev: AppState) => void;

export class StateStore {
  private state: AppState;
  private listeners = new Set<Listener>();

  constructor() {
    this.state = parseHash(location.hash);
    window.addEventListener("hashchange", () => {
      const prev = this.state;
      this.state = parseHash(location.hash);
      this.listeners.forEach((l) => l(this.state, prev));
    });
  }

  get(): AppState {
    return this.state;
  }

  set(patch: Partial<AppState>, opts: { replace?: boolean } = {}): void {
    const next = { ...this.state, ...patch };
    const hash = toHash(next);
    if (hash === location.hash) return;
    if (opts.replace) {
      history.replaceState(null, "", hash);
      const prev = this.state;
      this.state = parseHash(hash);
      this.listeners.forEach((l) => l(this.state, prev));
    } else {
      location.hash = hash; // fires hashchange -> listeners
    }
  }

  subscribe(l: Listener): void {
    this.listeners.add(l);
  }
}
