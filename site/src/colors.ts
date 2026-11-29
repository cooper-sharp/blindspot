// Colour roles come from CSS custom properties (src/styles.css) so light/dark swap in one place.
// D3 can use `var(--x)` through .style(); Observable Plot writes SVG attributes, so for charts
// we resolve the variable to a concrete colour at render time.

export const domainVar = (domainId: number) => `var(--d${domainId})`;
export const seriesVar = (slot: number) => `var(--s${slot + 1})`;

export function cssColor(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "#888";
}

export const seriesColor = (slot: number) => cssColor(`--s${slot + 1}`);

/** Call `fn` whenever the OS colour scheme flips, so charts can re-resolve colours. */
export function onThemeChange(fn: () => void): void {
  window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", fn);
}
