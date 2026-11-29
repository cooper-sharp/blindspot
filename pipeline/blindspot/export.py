"""Write the compact JSON bundle the site reads. Shapes are documented in site/src/types.ts."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

SCHEMA_VERSION = 1


def _r(x: float | None, nd: int = 3) -> float | None:
    return None if x is None else round(float(x), nd)


def write_json(path: Path, data: Any) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(data, separators=(",", ":"), ensure_ascii=False)
    path.write_text(text)
    return len(text)


def export_bundle(out_dir: str | Path, bundle: dict[str, Any]) -> dict[str, int]:
    """Write every file in `bundle` ({filename: data}) and return their sizes in bytes."""
    out = Path(out_dir)
    return {name: write_json(out / name, data) for name, data in bundle.items()}


def series_list(series: dict[int, int], years: list[int]) -> list[int]:
    return [int(series.get(y, 0)) for y in years]


def edges_payload(m, metrics, gap_by_pair: dict[tuple[int, int], tuple[float, float]]) -> dict:
    """All measured pairs with any co-publication, or that were scored as a gap.

    Row format: [a, b, O, E, npmi, sim, gapScore|null, expectedNpmi|null]
    gapScore is the 0-100 percentile; it is only set for pairs that were eligible for scoring.
    """
    import numpy as np

    rows = []
    n = len(m.ids)
    iu, ju = np.triu_indices(n, k=1)
    for i, j in zip(iu, ju, strict=True):
        if not m.known[i, j]:
            continue
        a, b = m.ids[i], m.ids[j]
        scored = gap_by_pair.get((a, b))
        if m.O[i, j] <= 0 and scored is None:
            continue
        rows.append(
            [
                a,
                b,
                int(m.O[i, j]),
                _r(metrics["E"][i, j], 1),
                _r(metrics["npmi"][i, j]),
                _r(metrics["sim"][i, j]),
                None if scored is None else round(scored[0], 1),
                None if scored is None else _r(scored[1]),
            ]
        )
    return {"columns": ["a", "b", "O", "E", "npmi", "sim", "gap", "exp"], "rows": rows}
