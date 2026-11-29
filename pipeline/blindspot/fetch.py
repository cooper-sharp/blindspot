"""Raw pulls from OpenAlex. Each function returns plain Python data keyed by short ids.

Id conventions used throughout the pipeline and the site:
  domains, fields, subfields -> int (e.g. 2805)
  topics                     -> str (e.g. "T10346")
"""

from __future__ import annotations

import logging
from collections.abc import Iterable

from .client import OpenAlex
from .config import Config

log = logging.getLogger(__name__)

Pair = tuple[int, int]


def short_id(openalex_id: str) -> str:
    return str(openalex_id).rstrip("/").rsplit("/", 1)[-1]


def int_id(openalex_id: str) -> int:
    return int(short_id(openalex_id))


def pair_key(a: int, b: int) -> Pair:
    return (a, b) if a < b else (b, a)


# ------------------------------------------------------------------ taxonomy


def fetch_taxonomy(client: OpenAlex) -> dict:
    domains = [
        {"id": int_id(d["id"]), "name": d["display_name"]}
        for d in client.list_all("/domains", {"select": "id,display_name"})
    ]
    fields = [
        {"id": int_id(f["id"]), "name": f["display_name"], "domain": int_id(f["domain"]["id"])}
        for f in client.list_all("/fields", {"select": "id,display_name,domain"})
    ]
    subfields = [
        {
            "id": int_id(s["id"]),
            "name": s["display_name"],
            "field": int_id(s["field"]["id"]),
            "domain": int_id(s["domain"]["id"]),
            "desc": (s.get("description") or "").strip(),
        }
        for s in client.list_all("/subfields", {"select": "id,display_name,field,domain,description"})
    ]
    topics = [
        {
            "id": short_id(t["id"]),
            "name": t["display_name"],
            "subfield": int_id(t["subfield"]["id"]),
            "field": int_id(t["field"]["id"]),
            "keywords": [k["display_name"] for k in (t.get("keywords") or [])][:8],
            "desc": (t.get("description") or "").strip(),
        }
        for t in client.list_all("/topics", {"select": "id,display_name,subfield,field,keywords,description"})
    ]
    for coll in (domains, fields, subfields, topics):
        coll.sort(key=lambda x: str(x["id"]) if isinstance(x["id"], str) else x["id"])
    log.info(
        "Taxonomy: %d domains, %d fields, %d subfields, %d topics",
        len(domains),
        len(fields),
        len(subfields),
        len(topics),
    )
    return {"domains": domains, "fields": fields, "subfields": subfields, "topics": topics}


# ------------------------------------------------------------ yearly counts


def fetch_subfield_years(
    client: OpenAlex, cfg: Config, subfield_ids: Iterable[int]
) -> tuple[dict[int, dict[int, int]], dict[int, int]]:
    """Works per subfield per year (a work counts once in each subfield it touches).

    One small query per subfield (grouped by year), so the result is never cut off at
    200 groups, with or without an API key.
    Returns (counts[year][subfield], totals[year]) where totals is all works with a topic that year.
    """
    years = f"publication_year:{cfg.year_start}-{cfg.year_end}"
    counts: dict[int, dict[int, int]] = {y: {} for y in cfg.years}
    for sf in subfield_ids:
        res = client.group_by(f"topics.subfield.id:{sf},{years},{cfg.type_filter}", "publication_year")
        for y, v in res.counts.items():
            if int(y) in counts:
                counts[int(y)][sf] = v
    # Totals count only works with at least one topic (in any of the 4 domains): works with no
    # topic can never co-occur, so including them would understate "expected by chance".
    res = client.group_by(f"topics.domain.id:1|2|3|4,{years},{cfg.type_filter}", "publication_year")
    totals = {y: int(res.counts.get(str(y), 0)) for y in cfg.years}
    return counts, totals


def fetch_field_years(client: OpenAlex, cfg: Config, field_ids: Iterable[int]) -> dict[int, dict[int, int]]:
    """Works per field per year, counted once per field (summing subfields would double count)."""
    years = f"publication_year:{cfg.year_start}-{cfg.year_end}"
    counts: dict[int, dict[int, int]] = {}
    for f in field_ids:
        res = client.group_by(f"topics.field.id:{f},{years},{cfg.type_filter}", "publication_year")
        counts[f] = {int(y): v for y, v in res.counts.items()}
    return counts


def fetch_topic_years(
    client: OpenAlex, cfg: Config, field_ids: Iterable[int] | None = None
) -> dict[int, dict[str, int]]:
    """Works per primary topic per year (each work counts once).

    A full run asks once per year for all ~4,500 topics (cursor paging needs a key).
    A run limited to some fields asks per field, which stays under 200 groups for most
    fields and so also works without a key.
    """
    counts: dict[int, dict[str, int]] = {}
    scopes = [f",primary_topic.field.id:{f}" for f in field_ids] if field_ids else [""]
    for year in cfg.topic_years:
        counts[year] = {}
        for scope in scopes:
            res = client.group_by(f"publication_year:{year},{cfg.type_filter}{scope}", "primary_topic.id")
            counts[year].update({short_id(k): v for k, v in res.counts.items()})
    return counts


# -------------------------------------------------------------- co-occurrence


def fetch_cooccurrence(
    client: OpenAlex, cfg: Config, subfield_ids: Iterable[int]
) -> tuple[dict[int, dict[int, int]], set[int]]:
    """For each subfield S, how many works in the scoring window touch S and each other subfield.

    Also returns the subfields whose row was cut off at 200 groups (keyless runs only).
    """
    rows: dict[int, dict[int, int]] = {}
    truncated: set[int] = set()
    window = f"publication_year:{cfg.window_start}-{cfg.window_end}"
    ids = list(subfield_ids)
    for i, sf in enumerate(ids, 1):
        res = client.group_by(f"topics.subfield.id:{sf},{window},{cfg.type_filter}", "topics.subfield.id")
        rows[sf] = {int_id(k): v for k, v in res.counts.items()}
        if res.truncated:
            truncated.add(sf)
        if i % 25 == 0:
            log.info("Co-occurrence rows: %d/%d", i, len(ids))
    return rows, truncated


def _pair_filter(a: int, b: int, cfg: Config, years: str) -> str:
    return f"topics.subfield.id:{a},topics.subfield.id:{b},publication_year:{years},{cfg.type_filter}"


def fetch_pair_series(client: OpenAlex, cfg: Config, pairs: Iterable[Pair]) -> dict[Pair, dict[int, int]]:
    """Yearly co-publication counts for specific subfield pairs."""
    out: dict[Pair, dict[int, int]] = {}
    years = f"{cfg.year_start}-{cfg.year_end}"
    for a, b in pairs:
        res = client.group_by(_pair_filter(a, b, cfg, years), "publication_year")
        out[pair_key(a, b)] = {int(k): v for k, v in res.counts.items()}
    return out


def fetch_bridge_papers(client: OpenAlex, cfg: Config, pairs: Iterable[Pair]) -> dict[Pair, list[dict]]:
    """The most-cited works in the scoring window that sit in both subfields."""
    out: dict[Pair, list[dict]] = {}
    years = f"{cfg.window_start}-{cfg.window_end}"
    for a, b in pairs:
        data = client.get(
            "/works",
            {
                "filter": _pair_filter(a, b, cfg, years),
                "sort": "cited_by_count:desc",
                "per_page": cfg.bridge_papers,
                "select": "id,display_name,publication_year,doi,cited_by_count",
            },
        )
        out[pair_key(a, b)] = [
            {
                "id": short_id(w["id"]),
                "title": (w.get("display_name") or "Untitled").strip(),
                "year": w.get("publication_year"),
                "doi": w.get("doi"),
                "cites": w.get("cited_by_count", 0),
            }
            for w in data.get("results", [])
        ]
    return out
