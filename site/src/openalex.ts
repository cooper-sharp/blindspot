// Browser-side OpenAlex client for the research-profile page.
//
// - No key ships with the site. Without one, OpenAlex gives each network a small free daily
//   allowance; a visitor can add their own free key (kept in their browser only).
// - The key is never part of a cache key, a stored entry, or the page URL.
// - Responses are cached in memory and in localStorage (size-capped, 7-day expiry), so re-runs
//   and repeat visits cost nothing.

const BASE = "https://api.openalex.org";
const STORE_PREFIX = "bs.oa.";
const INDEX_KEY = "bs.oa.index";
const MAX_STORED = 200;
const TTL_MS = 7 * 24 * 3600 * 1000;
const MAX_IN_FLIGHT_KEYED = 4;
const MAX_IN_FLIGHT_KEYLESS = 2;
const MAX_RETRIES = 4;
// OpenAlex limits searches with more than 5 AND/OR/NOT operators to 1 per second without a
// key and 2 per second with a free key ("broad_boolean_query"). Pace them instead of tripping it.
const HEAVY_OPERATORS = 5;
const HEAVY_GAP_KEYLESS_MS = 1050;
const HEAVY_GAP_KEYED_MS = 550;

/** Number of boolean operators in a request's search expressions. */
export function booleanOperators(params: Record<string, string>): number {
  return Object.values(params).reduce((n, v) => n + (v.match(/ (AND|OR|NOT) /g)?.length ?? 0), 0);
}

export class AllowanceError extends Error {
  constructor(message = "The free OpenAlex allowance for your network is used up for today.") {
    super(message);
    this.name = "AllowanceError";
  }
}

export class KeyError extends Error {
  constructor(message = "OpenAlex didn't accept that API key.") {
    super(message);
    this.name = "KeyError";
  }
}

export interface Usage {
  calls: number;
  cached: number;
  costUsd: number;
  /** From OpenAlex's X-RateLimit-Remaining-USD header, when it sends one. */
  remainingUsd: number | null;
  withKey: boolean;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface ClientOptions {
  fetch?: Fetch;
  storage?: Storage | null;
  getKey?: () => string | null;
  /** Serve responses from a recorded map instead of the network (dev and tests). */
  mock?: Record<string, unknown> | null;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export function cacheKey(path: string, params: Record<string, string>): string {
  const clean = Object.keys(params)
    .filter((k) => k !== "api_key")
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
  return `${path}?${clean}`;
}

/** Short, stable storage key for a cache key (FNV-1a). */
function hashKey(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36) + s.length.toString(36);
}

/**
 * Does an error body say the allowance is used up? Only the `error`/`message` fields count:
 * every keyless response carries a `meta.notice` that mentions the "daily budget".
 */
export function spentMessage(body: string): boolean {
  let j: { error?: unknown; message?: unknown; reason?: unknown } | null = null;
  try {
    j = JSON.parse(body);
  } catch {
    return /budget (is )?(exhausted|exceeded|used up)|out of credits/i.test(body);
  }
  // Rate limits (e.g. reason "broad_boolean_query") say the daily budget is not affected.
  if (typeof j?.reason === "string") return /budget|daily|credit|quota/i.test(j.reason);
  const message = `${j?.message ?? ""}`;
  if (/not affected/i.test(message)) return false;
  return /budget|allowance|quota|credit|insufficient/i.test(`${j?.error ?? ""} ${message}`);
}

export function classifyError(status: number, body: string, usedKey: boolean): Error {
  const text = spentMessage(body) ? "budget" : body.toLowerCase();
  if (usedKey && (status === 401 || status === 403)) return new KeyError();
  if (status === 429 || status === 402 || text === "budget") {
    return new AllowanceError();
  }
  if (status === 401 || status === 403) {
    return new AllowanceError("OpenAlex needs an API key for this request.");
  }
  return new Error(`OpenAlex returned HTTP ${status}.`);
}

export class OpenAlexClient {
  private memory = new Map<string, unknown>();
  private pending = new Map<string, Promise<unknown>>();
  private queue: (() => void)[] = [];
  private inFlight = 0;
  private listeners = new Set<(u: Usage) => void>();
  private fetchFn: Fetch;
  private storage: Storage | null;
  private getKey: () => string | null;
  private mock: Record<string, unknown> | null;
  private now: () => number;
  private sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private nextHeavyAt = 0;
  usage: Usage = { calls: 0, cached: 0, costUsd: 0, remainingUsd: null, withKey: false };
  /** The last refused response, for diagnosing rate limits. */
  lastFailure: { status: number; headers: Record<string, string>; body: string } | null = null;

  constructor(opts: ClientOptions = {}) {
    this.fetchFn = opts.fetch ?? ((input, init) => fetch(input, init));
    this.storage = opts.storage === undefined ? safeStorage() : opts.storage;
    this.getKey = opts.getKey ?? (() => null);
    this.mock = opts.mock ?? null;
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? abortableSleep;
    this.usage.withKey = !!this.getKey();
  }

  onUsage(fn: (u: Usage) => void): void {
    this.listeners.add(fn);
  }

  /** Call after the visitor adds or removes their key. */
  keyChanged(): void {
    this.emit();
  }

  private emit(): void {
    this.usage.withKey = !!this.getKey();
    this.listeners.forEach((fn) => fn({ ...this.usage }));
  }

  /** Would this request be answered without spending anything? */
  isCached(path: string, params: Record<string, string>): boolean {
    const key = cacheKey(path, params);
    return this.memory.has(key) || (this.mock !== null && key in this.mock) || this.readStored(key) !== undefined;
  }

  /** Every response this session, keyed by cache key: used to record the mock fixture. */
  exportCache(): Record<string, unknown> {
    return Object.fromEntries(this.memory);
  }

  async get<T>(path: string, params: Record<string, string>, signal?: AbortSignal): Promise<T> {
    const key = cacheKey(path, params);
    if (this.memory.has(key)) {
      this.usage.cached++;
      return this.memory.get(key) as T;
    }
    const stored = this.readStored(key);
    if (stored !== undefined) {
      this.memory.set(key, stored);
      this.usage.cached++;
      this.emit();
      return stored as T;
    }
    if (this.mock) {
      if (!(key in this.mock)) throw new Error(`Not in the recorded sample: ${key}`);
      this.memory.set(key, this.mock[key]);
      return this.mock[key] as T;
    }
    // Share one request between identical concurrent calls.
    const existing = this.pending.get(key);
    if (existing) return existing as Promise<T>;
    const p = this.fetchLive<T>(path, params, key, signal).finally(() => this.pending.delete(key));
    this.pending.set(key, p);
    return p;
  }

  private async fetchLive<T>(path: string, params: Record<string, string>, key: string, signal?: AbortSignal): Promise<T> {
    await this.acquire(signal);
    try {
      const apiKey = this.getKey();
      const qs = new URLSearchParams(params);
      if (apiKey) qs.set("api_key", apiKey);
      const heavy = booleanOperators(params) > HEAVY_OPERATORS;
      let res: Response;
      for (let attempt = 0; ; attempt++) {
        if (heavy) {
          const t = this.now();
          const wait = Math.max(0, this.nextHeavyAt - t);
          this.nextHeavyAt = Math.max(t, this.nextHeavyAt) + (apiKey ? HEAVY_GAP_KEYED_MS : HEAVY_GAP_KEYLESS_MS);
          if (wait) await this.sleep(wait, signal);
        }
        res = await this.fetchFn(`${BASE}${path}?${qs}`, { signal });
        const remainingHeader = res.headers.get("x-ratelimit-remaining-usd");
        const remaining = remainingHeader === null ? NaN : Number(remainingHeader);
        if (Number.isFinite(remaining)) this.usage.remainingUsd = remaining;
        if (res.ok) break;
        const body = await res.text().catch(() => "");
        const headers: Record<string, string> = {};
        res.headers.forEach((v, k) => (headers[k] = v));
        this.lastFailure = { status: res.status, headers, body: body.slice(0, 1000) };
        // A 429 is usually OpenAlex pacing a burst, not the daily allowance running out:
        // wait and retry unless the headers or body say the allowance is spent.
        const spent = (Number.isFinite(remaining) && remaining < 0.001) || spentMessage(body);
        if ((res.status === 429 || res.status === 503) && !spent && attempt < MAX_RETRIES) {
          const after = Number(res.headers.get("retry-after"));
          const wait = Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 10_000) : 700 * 2 ** attempt;
          await this.sleep(wait, signal);
          continue;
        }
        if (res.status === 429 && !spent) {
          throw new Error("OpenAlex asked us to slow down. Wait a minute and search again; results so far are kept.");
        }
        throw classifyError(spent && res.status === 429 ? 402 : res.status, body, !!apiKey);
      }
      const data = (await res.json()) as T & { meta?: { cost_usd?: number } };
      this.usage.calls++;
      this.usage.costUsd += Number(data?.meta?.cost_usd ?? 0.001);
      this.memory.set(key, data);
      this.writeStored(key, data);
      this.emit();
      return data;
    } finally {
      this.release();
    }
  }

  private acquire(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
    if (this.inFlight < (this.getKey() ? MAX_IN_FLIGHT_KEYED : MAX_IN_FLIGHT_KEYLESS)) {
      this.inFlight++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const go = () => {
        if (signal?.aborted) {
          reject(new DOMException("Aborted", "AbortError"));
          this.release();
          return;
        }
        resolve();
      };
      this.queue.push(() => {
        this.inFlight++;
        go();
      });
    });
  }

  private release(): void {
    this.inFlight--;
    const limit = this.getKey() ? MAX_IN_FLIGHT_KEYED : MAX_IN_FLIGHT_KEYLESS;
    while (this.inFlight < limit && this.queue.length) this.queue.shift()!();
  }

  // ------------------------------------------------------------ storage

  private readIndex(): string[] {
    try {
      const raw = this.storage?.getItem(INDEX_KEY);
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      return [];
    }
  }

  private readStored(key: string): unknown {
    if (!this.storage) return undefined;
    try {
      const raw = this.storage.getItem(STORE_PREFIX + hashKey(key));
      if (!raw) return undefined;
      const entry = JSON.parse(raw) as { k: string; t: number; d: unknown };
      if (entry.k !== key || this.now() - entry.t > TTL_MS) return undefined;
      return entry.d;
    } catch {
      return undefined;
    }
  }

  private writeStored(key: string, data: unknown): void {
    if (!this.storage) return;
    const id = hashKey(key);
    const value = JSON.stringify({ k: key, t: this.now(), d: data });
    const index = this.readIndex().filter((x) => x !== id);
    index.push(id);
    try {
      while (index.length > MAX_STORED) this.storage.removeItem(STORE_PREFIX + index.shift()!);
      this.storage.setItem(STORE_PREFIX + id, value);
      this.storage.setItem(INDEX_KEY, JSON.stringify(index));
    } catch {
      // Storage full: drop the oldest half and give up on this entry; memory cache still works.
      try {
        const drop = index.splice(0, Math.ceil(index.length / 2));
        drop.forEach((x) => this.storage!.removeItem(STORE_PREFIX + x));
        this.storage.setItem(INDEX_KEY, JSON.stringify(index.filter((x) => x !== id)));
      } catch {
        // ignore
      }
    }
  }
}

function safeStorage(): Storage | null {
  try {
    const s = globalThis.localStorage;
    return s && typeof s.getItem === "function" ? s : null;
  } catch {
    return null;
  }
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("Aborted", "AbortError"));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new DOMException("Aborted", "AbortError"));
    });
  });
}
