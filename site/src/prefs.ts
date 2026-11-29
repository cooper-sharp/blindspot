// The viewer's field choice, remembered in this browser only. Storage can be unavailable
// (private windows, blocked site data), so every access is guarded and the site works
// without it: the viewer is simply asked again.

const KEY = "blindspot.fields.v1";

/** undefined = never chosen, null = chose "everything", array = chosen field ids. */
export function loadSavedFields(): number[] | null | undefined {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === null) return undefined;
    if (raw === "all") return null;
    const ids = JSON.parse(raw);
    if (Array.isArray(ids) && ids.length && ids.every((x) => Number.isInteger(x) && x > 0)) return ids;
  } catch {
    // fall through
  }
  return undefined;
}

export function saveFields(fields: number[] | null): void {
  try {
    localStorage.setItem(KEY, fields ? JSON.stringify(fields) : "all");
  } catch {
    // Not persisted; the choice still applies for this visit via the URL.
  }
}

// ---- The visitor's own OpenAlex key (optional). Stored only in this browser; sent only to
// api.openalex.org; never put in the URL.

const API_KEY = "blindspot.openalexKey.v1";

export function loadApiKey(): string | null {
  try {
    const k = localStorage.getItem(API_KEY);
    return k && /^[\w-]{6,200}$/.test(k) ? k : null;
  } catch {
    return null;
  }
}

export function saveApiKey(key: string | null): void {
  try {
    if (key) localStorage.setItem(API_KEY, key);
    else localStorage.removeItem(API_KEY);
  } catch {
    // Not persisted; works for this page view only.
  }
}

// ---- The last research profile someone ran, so the page opens where they left it.

const PROFILE = "blindspot.profile.v1";

export function loadLastProfile(): string | null {
  try {
    return localStorage.getItem(PROFILE);
  } catch {
    return null;
  }
}

export function saveLastProfile(query: string): void {
  try {
    localStorage.setItem(PROFILE, query);
  } catch {
    // ignore
  }
}
