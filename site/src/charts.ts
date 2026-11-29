import * as Plot from "@observablehq/plot";
import { cssColor } from "./colors";
import { fmtCount, fmtShare } from "./format";
import type { Point } from "./data";

export interface LineSeries {
  name: string;
  color: string;
  points: Point[];
  dashed?: boolean; // the whole series dashed (e.g. "expected by chance")
}

/** Split a series so provisional (possibly incomplete) years draw dashed. */
function segments(points: Point[]): { solid: Point[]; prov: Point[] } {
  const firstProv = points.findIndex((p) => p.provisional);
  if (firstProv < 0) return { solid: points, prov: [] };
  return { solid: points.slice(0, firstProv), prov: points.slice(Math.max(0, firstProv - 1)) };
}

/**
 * Multi-series line chart: 2px lines, recessive grid, one crosshair tooltip that lists
 * every series at the hovered year (values first), provisional years dashed.
 */
export function lineChart(
  series: LineSeries[],
  opts: { width: number; height: number; share: boolean; yLabel?: string },
): SVGSVGElement | HTMLElement {
  const fmt = opts.share ? fmtShare : fmtCount;
  const years = [...new Set(series.flatMap((s) => s.points.map((p) => p.year)))].sort((a, b) => a - b);
  const byYear = years.map((year) => {
    const rows = series
      .map((s) => ({ s, p: s.points.find((p) => p.year === year) }))
      .filter((r) => r.p !== undefined);
    const top = Math.max(0, ...rows.map((r) => r.p!.value));
    const prov = rows.some((r) => r.p!.provisional);
    const title =
      `${year}${prov ? " (may be incomplete)" : ""}\n` +
      rows
        .sort((a, b) => b.p!.value - a.p!.value)
        .map((r) => `${fmt(r.p!.value)}  ${r.s.name}`)
        .join("\n");
    return { year, value: top, title };
  });

  const marks: Plot.Markish[] = [Plot.ruleY([0], { stroke: cssColor("--border") })];
  for (const s of series) {
    const { solid, prov } = segments(s.points);
    const common = { x: "year", y: "value", stroke: s.color, strokeWidth: 2, curve: "monotone-x" as const };
    marks.push(Plot.line(solid, { ...common, strokeDasharray: s.dashed ? "5,4" : undefined }));
    if (prov.length) marks.push(Plot.line(prov, { ...common, strokeDasharray: "3,3", strokeOpacity: 0.85 }));
  }
  marks.push(
    Plot.ruleX(byYear, Plot.pointerX({ x: "year", stroke: cssColor("--text-3"), strokeWidth: 1 })),
    Plot.tip(
      byYear,
      Plot.pointerX({
        x: "year",
        y: "value",
        title: "title",
        fill: cssColor("--surface"),
        stroke: cssColor("--border"),
        fontSize: 12,
      }),
    ),
  );

  return Plot.plot({
    width: opts.width,
    height: opts.height,
    marginLeft: 52,
    marginRight: 16,
    marginTop: 14,
    style: { background: "transparent", color: cssColor("--text-2"), fontSize: "11px" },
    x: { label: null, tickFormat: (d: number) => String(d), ticks: Math.min(10, Math.max(3, Math.floor(opts.width / 80))) },
    y: {
      label: opts.yLabel ?? (opts.share ? "Share of all works" : "Works per year"),
      grid: true,
      tickFormat: opts.share ? fmtShare : (d: number) => fmtCount(d),
      nice: true,
    },
    marks,
  });
}

/** A tiny axis-less trend line for the detail panel. */
export function sparkline(points: Point[], width: number, height = 44): SVGSVGElement | HTMLElement {
  const { solid, prov } = segments(points);
  const stroke = cssColor("--text-2");
  return Plot.plot({
    width,
    height,
    margin: 3,
    axis: null,
    style: { background: "transparent" },
    y: { domain: [0, Math.max(1, ...points.map((p) => p.value)) * 1.05] },
    marks: [
      Plot.areaY(solid.concat(prov.slice(1)), { x: "year", y: "value", fill: stroke, fillOpacity: 0.08 }),
      Plot.line(solid, { x: "year", y: "value", stroke, strokeWidth: 2 }),
      Plot.line(prov, { x: "year", y: "value", stroke, strokeWidth: 2, strokeDasharray: "3,3" }),
    ],
  });
}
