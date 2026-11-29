"""Two-level map layout: field "nuclei" first, then subfields inside each nucleus.

Coordinates live in a 1000 x 1000 box. Passing the previous build's positions keeps
the map stable from week to week.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence

import networkx as nx
import numpy as np

from .score import Matrix

BOX = 1000.0


def _field_graph(m: Matrix, sf_field: Mapping[int, int], field_ids: Sequence[int]) -> nx.Graph:
    idx = {f: i for i, f in enumerate(field_ids)}
    k = len(field_ids)
    agg = np.zeros((k, k))
    size = np.zeros(k)
    for i, a in enumerate(m.ids):
        fa = idx.get(sf_field.get(a, -1))
        if fa is None:
            continue
        size[fa] += m.sizes[i]
        for j, b in enumerate(m.ids):
            fb = idx.get(sf_field.get(b, -1))
            if fb is None or fa == fb or not m.known[i, j]:
                continue
            agg[fa, fb] += m.O[i, j]
    g = nx.Graph()
    g.add_nodes_from(field_ids)
    total = max(size.sum(), 1.0)
    for a in range(k):
        for b in range(a + 1, k):
            if agg[a, b] > 0 and size[a] > 0 and size[b] > 0:
                lift = agg[a, b] * total / (size[a] * size[b])
                g.add_edge(field_ids[a], field_ids[b], weight=math.log1p(lift))
    return g


def _separate(pos: dict, radius: dict, pad: float, iterations: int = 300) -> None:
    """Push overlapping circles apart in place."""
    keys = list(pos)
    for _ in range(iterations):
        moved = False
        for i, a in enumerate(keys):
            for b in keys[i + 1 :]:
                d = pos[b] - pos[a]
                dist = float(np.hypot(*d)) or 1e-6
                need = radius[a] + radius[b] + pad
                if dist < need:
                    push = (need - dist) / 2 * d / dist
                    pos[a] = pos[a] - push
                    pos[b] = pos[b] + push
                    moved = True
        if not moved:
            return


def _fit_to_box(points: dict, radius: dict, margin: float = 20.0) -> tuple[dict, float]:
    xs = [p[0] - radius.get(k, 0) for k, p in points.items()] + [
        p[0] + radius.get(k, 0) for k, p in points.items()
    ]
    ys = [p[1] - radius.get(k, 0) for k, p in points.items()] + [
        p[1] + radius.get(k, 0) for k, p in points.items()
    ]
    w, h = max(xs) - min(xs), max(ys) - min(ys)
    scale = (BOX - 2 * margin) / max(w, h, 1e-6)
    ox = margin + ((BOX - 2 * margin) - w * scale) / 2 - min(xs) * scale
    oy = margin + ((BOX - 2 * margin) - h * scale) / 2 - min(ys) * scale
    return {k: np.array([p[0] * scale + ox, p[1] * scale + oy]) for k, p in points.items()}, scale


def compute_layout(
    m: Matrix,
    sf_field: Mapping[int, int],
    field_ids: Sequence[int],
    npmi: np.ndarray,
    prev: Mapping[str, Mapping[int, Sequence[float]]] | None = None,
    seed: int = 7,
) -> dict:
    """Return {"fields": {fid: (x, y, r)}, "subfields": {sid: (x, y)}}."""
    prev_fields = {int(k): np.array(v[:2], dtype=float) for k, v in (prev or {}).get("fields", {}).items()}
    prev_sfs = {int(k): np.array(v[:2], dtype=float) for k, v in (prev or {}).get("subfields", {}).items()}

    # ---- field centres
    g = _field_graph(m, sf_field, field_ids)
    init = {f: (prev_fields[f] / BOX - 0.5) for f in field_ids if f in prev_fields} or None
    if init is not None and len(init) < len(field_ids):
        rng = np.random.default_rng(seed)
        for f in field_ids:
            init.setdefault(f, rng.uniform(-0.5, 0.5, 2))
    centers = nx.spring_layout(
        g,
        weight="weight",
        seed=seed,
        pos=init,
        k=1.2 / math.sqrt(max(len(field_ids), 1)),
        iterations=60 if init else 300,
    )
    centers = {f: np.array(p, dtype=float) * 400 for f, p in centers.items()}

    sizes = {f: 0.0 for f in field_ids}
    for i, sid in enumerate(m.ids):
        f = sf_field.get(sid)
        if f in sizes:
            sizes[f] += m.sizes[i]
    biggest = max(sizes.values()) or 1.0
    radius = {f: 40 + 80 * math.sqrt(sizes[f] / biggest) for f in field_ids}
    _separate(centers, radius, pad=14)
    centers, scale = _fit_to_box(centers, radius)
    radius = {f: r * scale for f, r in radius.items()}

    # ---- subfields inside each nucleus
    idx = m.index()
    out_sf: dict[int, tuple[float, float]] = {}
    for f in field_ids:
        members = [s for s in m.ids if sf_field.get(s) == f]
        if not members:
            continue
        c, r = centers[f], radius[f]
        if len(members) == 1:
            out_sf[members[0]] = (float(c[0]), float(c[1]))
            continue
        sg = nx.Graph()
        sg.add_nodes_from(members)
        for ai, a in enumerate(members):
            for b in members[ai + 1 :]:
                w = npmi[idx[a], idx[b]]
                if m.known[idx[a], idx[b]] and w > 0:
                    sg.add_edge(a, b, weight=float(w))
        local_init = None
        if all(s in prev_sfs for s in members):
            local_init = {s: (prev_sfs[s] - c) / max(r, 1e-6) for s in members}
        local = nx.spring_layout(
            sg, weight="weight", seed=seed, pos=local_init, iterations=40 if local_init else 200
        )
        pts = np.array([local[s] for s in members], dtype=float)
        pts -= pts.mean(axis=0)
        norm = np.max(np.hypot(pts[:, 0], pts[:, 1])) or 1.0
        pts = pts / norm * 0.72
        for s, p in zip(members, pts, strict=True):
            out_sf[s] = (float(c[0] + p[0] * r), float(c[1] + p[1] * r))

    return {
        "fields": {f: (float(centers[f][0]), float(centers[f][1]), float(radius[f])) for f in field_ids},
        "subfields": out_sf,
    }
