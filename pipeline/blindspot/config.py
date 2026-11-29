"""Typed access to config.yaml."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

import yaml


@dataclass(frozen=True)
class Config:
    work_types: list[str]
    year_start: int
    year_end: int
    provisional: list[int]
    topic_year_start: int
    window_start: int
    window_end: int
    growth_span: int
    growth_smooth: int
    min_subfield_works: int
    min_expected: float
    min_topic_works: int
    neighbor_subfields: int
    top_gap_pairs: int
    top_topics: int
    pair_series_top_edges: int
    bridge_papers: int
    budget_usd: float
    raw: dict = field(default_factory=dict, compare=False, repr=False)

    @property
    def years(self) -> list[int]:
        return list(range(self.year_start, self.year_end + 1))

    @property
    def topic_years(self) -> list[int]:
        return list(range(self.topic_year_start, self.year_end + 1))

    @property
    def window_years(self) -> list[int]:
        return list(range(self.window_start, self.window_end + 1))

    @property
    def type_filter(self) -> str:
        return "type:" + "|".join(self.work_types)

    @classmethod
    def from_dict(cls, d: dict) -> Config:
        return cls(
            work_types=list(d["work_types"]),
            year_start=int(d["years"]["start"]),
            year_end=int(d["years"]["end"]),
            provisional=[int(y) for y in d["years"].get("provisional", [])],
            topic_year_start=int(d["topic_years_start"]),
            window_start=int(d["window"]["start"]),
            window_end=int(d["window"]["end"]),
            growth_span=int(d["growth"]["span"]),
            growth_smooth=int(d["growth"]["smooth"]),
            min_subfield_works=int(d["scoring"]["min_subfield_works"]),
            min_expected=float(d["scoring"]["min_expected"]),
            min_topic_works=int(d["scoring"]["min_topic_works"]),
            neighbor_subfields=int(d["scoring"]["neighbor_subfields"]),
            top_gap_pairs=int(d["scoring"]["top_gap_pairs"]),
            top_topics=int(d["scoring"]["top_topics"]),
            pair_series_top_edges=int(d["pair_series"]["top_edges_per_node"]),
            bridge_papers=int(d["bridge_papers"]),
            budget_usd=float(d["budget_usd"]),
            raw=d,
        )

    @classmethod
    def load(cls, path: str | Path) -> Config:
        with open(path) as f:
            return cls.from_dict(yaml.safe_load(f))
