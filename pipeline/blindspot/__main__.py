"""Command line entry point.

python -m blindspot build --out ../site/public/data             # full build (needs a key)
python -m blindspot build --fields 28,32 --out out/             # cheap dry run on two fields
python -m blindspot rate-limit                                  # show today's API usage
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import sys
import time
from datetime import UTC, datetime
from pathlib import Path

from . import export, fetch, score
from .client import BudgetExceeded, OpenAlex
from .config import Config
from .layout import compute_layout

log = logging.getLogger("blindspot")
HERE = Path(__file__).resolve().parent.parent


def _load_prev_layout(path: str | None) -> dict | None:
    if not path or not Path(path).exists():
        return None
    tax = json.loads(Path(path).read_text())
    return {
        "fields": {f["id"]: (f["x"], f["y"]) for f in tax.get("fields", []) if "x" in f},
        "subfields": {s["id"]: (s["x"], s["y"]) for s in tax.get("subfields", []) if "x" in s},
    }


def build(args: argparse.Namespace) -> int:
    cfg = Config.load(args.config)
    client = OpenAlex(
        api_key=os.environ.get("OPENALEX_API_KEY"),
        cache_dir=args.cache,
        budget_usd=args.budget if args.budget is not None else cfg.budget_usd,
    )
    if usage := client.rate_limit():
        log.info("OpenAlex usage before run: %s", json.dumps(usage)[:400])
    started = time.time()
    only_fields = [int(f) for f in args.fields.split(",")] if args.fields else None

    # 1. taxonomy and yearly sizes
    tax = fetch.fetch_taxonomy(client)
    sf_ids = [s["id"] for s in tax["subfields"]]
    sf_years, totals = fetch.fetch_subfield_years(client, cfg, sf_ids)
    field_years = fetch.fetch_field_years(client, cfg, [f["id"] for f in tax["fields"]])
    sf_field = {s["id"]: s["field"] for s in tax["subfields"]}
    sizes = {sid: sum(sf_years[y].get(sid, 0) for y in cfg.window_years) for sid in sf_ids}
    N = sum(totals[y] for y in cfg.window_years)

    # 2. co-occurrence matrix and gap scores
    active = [s for s in sf_ids if only_fields is None or sf_field[s] in only_fields]
    rows, cut_rows = fetch.fetch_cooccurrence(client, cfg, active)
    m = score.build_matrix(sf_ids, rows, sizes, N, truncated=cut_rows)
    metrics = score.pair_metrics(m)
    gaps = score.gap_scores(m, metrics, cfg.min_subfield_works, cfg.min_expected)
    gap_by_pair = {(g.a, g.b): (g.score, g.expected_npmi) for g in gaps}
    log.info("Scored %d eligible subfield pairs", len(gaps))

    # 3. under-studied topics
    topic_years = fetch.fetch_topic_years(client, cfg, only_fields)
    topic_sf = {t["id"]: t["subfield"] for t in tax["topics"]}
    neighbors = score.neighbor_subfields(m, metrics, cfg.neighbor_subfields)
    topics = score.understudied(
        topic_years,
        topic_sf,
        sf_years,
        neighbors,
        end=cfg.year_end,
        span=cfg.growth_span,
        smooth=cfg.growth_smooth,
        min_works=cfg.min_topic_works,
    )
    log.info("Scored %d growth-lagging topics", len(topics))

    # 4. pair time series and bridge papers
    lead_gaps = [g for g in gaps if g.gap > 0][: cfg.top_gap_pairs]
    series_pairs = {(g.a, g.b) for g in lead_gaps}
    series_pairs |= score.top_edges(m, metrics, cfg.pair_series_top_edges, among=active)
    pair_series = fetch.fetch_pair_series(client, cfg, sorted(series_pairs))
    bridges = fetch.fetch_bridge_papers(client, cfg, [(g.a, g.b) for g in lead_gaps if g.O > 0])

    # 5. layout
    layout = compute_layout(
        m,
        sf_field,
        [f["id"] for f in tax["fields"]],
        metrics["npmi"],
        prev=_load_prev_layout(args.prev_taxonomy),
    )

    # 6. assemble
    years, tyears = cfg.years, cfg.topic_years
    sf_growth = {
        sid: score.cagr(
            {y: sf_years[y].get(sid, 0) for y in years}, cfg.year_end, cfg.growth_span, cfg.growth_smooth
        )
        for sid in sf_ids
    }
    fields_out = []
    for f in tax["fields"]:
        x, y, r = layout["fields"][f["id"]]
        works = sum(field_years.get(f["id"], {}).get(y, 0) for y in cfg.window_years)
        fields_out.append({**f, "x": round(x, 1), "y": round(y, 1), "r": round(r, 1), "works": works})
    subfields_out = []
    idx = m.index()
    for s in tax["subfields"]:
        x, y = layout["subfields"].get(s["id"], (0.0, 0.0))
        subfields_out.append(
            {
                **s,
                "x": round(x, 1),
                "y": round(y, 1),
                "works": sizes[s["id"]],
                "growth": export._r(sf_growth[s["id"]], 4),
                "complete": bool(m.complete[idx[s["id"]]]),
            }
        )

    trend_years = cfg.window_years
    leaderboard = []
    for g in lead_gaps:
        ser = pair_series.get((g.a, g.b), {})
        _, slope = score.pair_trend(
            ser,
            {y: sf_years[y].get(g.a, 0) for y in years},
            {y: sf_years[y].get(g.b, 0) for y in years},
            totals,
            trend_years,
        )
        leaderboard.append(
            {
                "type": "gap",
                "a": g.a,
                "b": g.b,
                "score": round(g.score, 1),
                "O": int(g.O),
                "E": round(g.E, 1),
                "npmi": round(g.npmi, 3),
                "sim": round(g.sim, 3),
                "exp": round(g.expected_npmi, 3),
                "trend": score.trend_label(slope),
                "slope": round(slope, 4),
                "bridges": bridges.get((g.a, g.b), []),
            }
        )
    for t in topics[: cfg.top_topics]:
        leaderboard.append(
            {
                "type": "topic",
                "topic": t.topic,
                "subfield": t.subfield,
                "score": round(t.score, 1),
                "works": t.works,
                "growth": round(t.growth, 4),
                "neighbor_growth": round(t.neighbor_growth, 4),
            }
        )
    leaderboard.sort(key=lambda r: -r["score"])

    topic_series = {}
    for t in tax["topics"]:
        ser = [topic_years[y].get(t["id"], 0) for y in tyears]
        if any(ser):
            topic_series[t["id"]] = ser

    bundle = {
        "meta.json": {
            "schema": export.SCHEMA_VERSION,
            "built": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "years": [cfg.year_start, cfg.year_end],
            "topic_years": [cfg.topic_year_start, cfg.year_end],
            "window": [cfg.window_start, cfg.window_end],
            "provisional": cfg.provisional,
            "work_types": cfg.work_types,
            "growth": {"span": cfg.growth_span, "smooth": cfg.growth_smooth},
            "scoring": cfg.raw["scoring"],
            "works_in_window": N,
            "limited_to_fields": only_fields,
            "partial": bool(only_fields) or client.truncated > 0,
            "truncated_queries": client.truncated,
            "api": {
                "calls": client.calls,
                "cache_hits": client.cache_hits,
                "cost_usd": round(client.spent_usd, 4),
            },
            "duration_s": round(time.time() - started),
        },
        "taxonomy.json": {"domains": tax["domains"], "fields": fields_out, "subfields": subfields_out},
        "topics.json": [
            {"id": t["id"], "name": t["name"], "sf": t["subfield"], "kw": t["keywords"][:6]}
            for t in tax["topics"]
        ],
        "edges.json": export.edges_payload(m, metrics, gap_by_pair),
        "ts_core.json": {
            "years": years,
            "totals": [totals[y] for y in years],
            "subfields": {
                str(sid): export.series_list({y: sf_years[y].get(sid, 0) for y in years}, years)
                for sid in sf_ids
            },
            "fields": {str(f): export.series_list(ser, years) for f, ser in field_years.items()},
        },
        "ts_topics.json": {"years": tyears, "series": topic_series},
        "ts_pairs.json": {
            "years": years,
            "series": {f"{a}-{b}": export.series_list(s, years) for (a, b), s in pair_series.items()},
        },
        "blindspots.json": {"items": leaderboard},
    }
    sizes_written = export.export_bundle(args.out, bundle)
    for name, n in sizes_written.items():
        log.info("wrote %-18s %8.1f KB", name, n / 1024)
    log.info("Done: %d API calls ($%.4f), %d cache hits", client.calls, client.spent_usd, client.cache_hits)
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="blindspot")
    sub = parser.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build", help="fetch, score and export the data bundle")
    b.add_argument("--config", default=str(HERE / "config.yaml"))
    b.add_argument("--out", default=str(HERE / "out"))
    b.add_argument("--cache", default=str(HERE / ".cache" / "openalex"))
    b.add_argument("--fields", help="comma-separated field ids for a cheap partial run, e.g. 28,32")
    b.add_argument("--budget", type=float, help="override budget_usd from the config")
    b.add_argument("--prev-taxonomy", help="previous taxonomy.json, to keep the layout stable")
    sub.add_parser("rate-limit", help="print today's OpenAlex usage for OPENALEX_API_KEY")
    args = parser.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    if args.cmd == "rate-limit":
        usage = OpenAlex(api_key=os.environ.get("OPENALEX_API_KEY")).rate_limit()
        print(json.dumps(usage, indent=2) if usage else "Set OPENALEX_API_KEY to check usage.")
        return 0
    try:
        return build(args)
    except BudgetExceeded as exc:
        log.error("%s", exc)
        return 3


if __name__ == "__main__":
    sys.exit(main())
