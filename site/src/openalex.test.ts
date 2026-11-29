import { describe, expect, it, vi } from "vitest";
import { AllowanceError, booleanOperators, cacheKey, classifyError, KeyError, OpenAlexClient, spentMessage } from "./openalex";

function memStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

function okResponse(body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", ...headers } });
}

describe("cache keys", () => {
  it("ignore the API key and parameter order", () => {
    expect(cacheKey("/works", { b: "2", a: "1", api_key: "secret" })).toBe("/works?a=1&b=2");
  });
});

describe("OpenAlexClient", () => {
  it("adds the key to the request but never to storage", async () => {
    const storage = memStorage();
    const fetch = vi.fn().mockResolvedValue(okResponse({ meta: { count: 3, cost_usd: 0.001 } }, { "x-ratelimit-remaining-usd": "0.5" }));
    const c = new OpenAlexClient({ fetch, storage, getKey: () => "secret-key" });
    await c.get("/works", { filter: "x" });
    expect(fetch.mock.calls[0][0]).toContain("api_key=secret-key");
    for (let i = 0; i < storage.length; i++) expect(storage.getItem(storage.key(i)!)).not.toContain("secret-key");
    expect(c.usage).toMatchObject({ calls: 1, costUsd: 0.001, remainingUsd: 0.5, withKey: true });
  });

  it("serves repeats from memory, then from storage in a new session", async () => {
    const storage = memStorage();
    const fetch = vi.fn().mockResolvedValue(okResponse({ meta: { count: 1 } }));
    const a = new OpenAlexClient({ fetch, storage });
    await a.get("/works", { filter: "x" });
    await a.get("/works", { filter: "x" });
    const b = new OpenAlexClient({ fetch, storage });
    expect(await b.get("/works", { filter: "x" })).toEqual({ meta: { count: 1 } });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("expires stored entries after a week", async () => {
    const storage = memStorage();
    let t = 0;
    const fetch = vi.fn().mockImplementation(async () => okResponse({ meta: {} }));
    await new OpenAlexClient({ fetch, storage, now: () => t }).get("/works", { filter: "x" });
    t = 8 * 24 * 3600 * 1000;
    await new OpenAlexClient({ fetch, storage, now: () => t }).get("/works", { filter: "x" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("caps how many responses it keeps", async () => {
    const storage = memStorage();
    const fetch = vi.fn().mockImplementation(async () => okResponse({ meta: {} }));
    const c = new OpenAlexClient({ fetch, storage });
    for (let i = 0; i < 205; i++) await c.get("/works", { filter: `q${i}` });
    const index = JSON.parse(storage.getItem("bs.oa.index")!);
    expect(index).toHaveLength(200);
    expect(storage.length).toBe(201); // entries + index
  });

  it("retries a throttled burst, then succeeds", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 429, headers: { "x-ratelimit-remaining-usd": "0.02" } }))
      .mockResolvedValueOnce(new Response("", { status: 429, headers: { "retry-after": "2" } }))
      .mockResolvedValueOnce(okResponse({ meta: { count: 5 } }));
    const waits: number[] = [];
    const c = new OpenAlexClient({ fetch, storage: null, sleep: async (ms) => void waits.push(ms) });
    expect(await c.get("/works", {})).toEqual({ meta: { count: 5 } });
    expect(waits).toEqual([700, 2000]);
  });

  it("ignores the standard keyless notice when judging whether the allowance is spent", () => {
    const notice = JSON.stringify({ meta: { notice: "No API key, so this request shares one free daily budget ($0.10)" } });
    expect(spentMessage(notice)).toBe(false);
    expect(spentMessage(JSON.stringify({ error: "Daily budget exceeded" }))).toBe(true);
    // The real response for a search with many OR/AND terms: a pacing limit, not a spent budget.
    const boolean = JSON.stringify({
      error: "Rate limit exceeded",
      message: "Broad boolean searches ... are limited to 1 a second for this key. Your daily budget is not affected.",
      reason: "broad_boolean_query",
      retryAfter: 1,
    });
    expect(spentMessage(boolean)).toBe(false);
    expect(classifyError(403, notice, false)).not.toBeInstanceOf(KeyError);
  });

  it("paces searches with many boolean operators", async () => {
    expect(booleanOperators({ filter: 'title_and_abstract.search:("a" OR "b") AND ("c" OR "d" OR "e")' })).toBe(4);
    const heavy = { filter: '("a" OR "b" OR "c") AND ("d" OR "e" OR "f")' }; // 5 ops -> not heavy
    const heavier = { filter: '("a" OR "b" OR "c") AND ("d" OR "e" OR "f" OR "g")' }; // 6 ops
    expect(booleanOperators(heavy)).toBe(5);
    let t = 0;
    const waits: number[] = [];
    const fetch = vi.fn().mockImplementation(async () => okResponse({ meta: {} }));
    const c = new OpenAlexClient({ fetch, storage: null, now: () => t, sleep: async (ms) => void waits.push(ms) });
    await c.get("/works", heavier);
    await c.get("/works", { ...heavier, page: "2" });
    await c.get("/works", heavy);
    expect(waits).toEqual([1050]); // second heavy request waits; the light one doesn't
    t = 5000;
    await c.get("/works", { ...heavier, page: "3" });
    expect(waits).toEqual([1050]);
  });

  it("retries a boolean-query refusal instead of reporting a spent allowance", async () => {
    const body = JSON.stringify({ error: "Rate limit exceeded", reason: "broad_boolean_query", retryAfter: 1 });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(body, { status: 429, headers: { "retry-after": "1" } }))
      .mockResolvedValueOnce(okResponse({ meta: { count: 9 } }));
    const c = new OpenAlexClient({ fetch, storage: null, sleep: async () => {} });
    expect(await c.get("/works", {})).toEqual({ meta: { count: 9 } });
  });

  it("stops retrying when the allowance is actually spent", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("", { status: 429, headers: { "x-ratelimit-remaining-usd": "0" } }));
    const c = new OpenAlexClient({ fetch, storage: null, sleep: async () => {} });
    await expect(c.get("/works", {})).rejects.toBeInstanceOf(AllowanceError);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("turns refusals into allowance and key errors", async () => {
    const refuse = (status: number, body: string) => vi.fn().mockResolvedValue(new Response(body, { status }));
    const noWait = async () => {};
    await expect(new OpenAlexClient({ fetch: refuse(429, JSON.stringify({ error: "Daily budget exceeded", reason: "daily_budget" })), storage: null, sleep: noWait }).get("/works", {})).rejects.toBeInstanceOf(AllowanceError);
    // Throttling that never clears is reported as "slow down", not as a spent allowance.
    const throttled = new OpenAlexClient({ fetch: refuse(429, ""), storage: null, sleep: noWait }).get("/works", {});
    await expect(throttled).rejects.toThrow(/slow down/);
    await expect(throttled).rejects.not.toBeInstanceOf(AllowanceError);
    await expect(
      new OpenAlexClient({ fetch: refuse(401, '{"error":"Invalid or missing API key"}'), storage: null, getKey: () => "test-key" }).get("/works", {}),
    ).rejects.toBeInstanceOf(KeyError);
    expect(classifyError(403, "daily budget exceeded", false)).toBeInstanceOf(AllowanceError);
    expect(classifyError(500, "", false)).not.toBeInstanceOf(AllowanceError);
  });

  it("limits concurrency and lets a re-run abort queued requests", async () => {
    let active = 0;
    let peak = 0;
    const fetch = vi.fn().mockImplementation(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return okResponse({ meta: {} });
    });
    const c = new OpenAlexClient({ fetch, storage: null });
    const ctrl = new AbortController();
    const runs = Array.from({ length: 10 }, (_, i) => c.get("/works", { filter: `q${i}` }, ctrl.signal).catch((e) => e));
    ctrl.abort();
    const results = await Promise.all(runs);
    expect(peak).toBeLessThanOrEqual(2); // keyless
    expect(results.filter((r) => r instanceof DOMException).length).toBeGreaterThanOrEqual(6);
    expect(fetch.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it("serves the recorded sample in mock mode and never touches the network", async () => {
    const fetch = vi.fn();
    const key = cacheKey("/works", { filter: "x" });
    const c = new OpenAlexClient({ fetch, storage: null, mock: { [key]: { meta: { count: 7 } } } });
    expect(await c.get("/works", { filter: "x" })).toEqual({ meta: { count: 7 } });
    await expect(c.get("/works", { filter: "y" })).rejects.toThrow(/recorded sample/);
    expect(fetch).not.toHaveBeenCalled();
  });
});
