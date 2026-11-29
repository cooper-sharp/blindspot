const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const full = new Intl.NumberFormat("en");

export const fmtCount = (n: number) => (Math.abs(n) >= 10_000 ? compact.format(n) : full.format(n));
export const fmtFull = (n: number) => full.format(Math.round(n));

export function fmtGrowth(g: number | null | undefined): string {
  if (g === null || g === undefined || !Number.isFinite(g)) return "n/a";
  const pct = g * 100;
  const sign = pct > 0 ? "+" : pct < 0 ? "−" : "";
  return `${sign}${Math.abs(pct).toFixed(1)}%/yr`;
}

export function fmtRatio(o: number, e: number): string {
  if (e <= 0) return "n/a";
  const r = o / e;
  if (r === 0) return "none";
  return r >= 10 ? `${r.toFixed(0)}×` : `${r.toFixed(r < 1 ? 2 : 1)}×`;
}

export const fmtNpmi = (v: number | null | undefined) =>
  v === null || v === undefined ? "n/a" : (v >= 0 ? "+" : "−") + Math.abs(v).toFixed(2);

export function fmtShare(v: number): string {
  if (v === 0) return "0%";
  const pct = v * 100;
  return pct >= 1 ? `${pct.toFixed(1)}%` : `${pct.toPrecision(2)}%`;
}

/** Create an element with text content (never innerHTML for data). */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    node.append(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return node;
}

export type Child = Node | string | null | undefined | false;

/** Drop empty entries so optional children can be written inline. */
export const kids = (...c: Child[]): (Node | string)[] =>
  c.filter((x): x is Node | string => x !== null && x !== undefined && x !== false);
