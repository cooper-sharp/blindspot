import itertools

import numpy as np

from blindspot import score
from blindspot.layout import BOX, compute_layout


def _setup():
    ids = list(range(1, 13))
    sf_field = {i: (i - 1) // 4 + 100 for i in ids}  # 3 fields x 4 subfields
    sizes = {i: 10_000 * (1 + i % 3) for i in ids}
    rng = np.random.default_rng(0)
    rows = {}
    for a in ids:
        rows[a] = {a: sizes[a]}
        for b in ids:
            if a != b:
                same = sf_field[a] == sf_field[b]
                rows[a][b] = int(rng.integers(800, 1200) if same else rng.integers(10, 60))
    for a, b in itertools.combinations(ids, 2):
        rows[b][a] = rows[a][b]
    m = score.build_matrix(ids, rows, sizes, N=1_000_000)
    return m, sf_field, [100, 101, 102]


def test_layout_in_box_and_fields_do_not_overlap():
    m, sf_field, fields = _setup()
    lay = compute_layout(m, sf_field, fields, score.pair_metrics(m)["npmi"])
    for x, y in lay["subfields"].values():
        assert 0 <= x <= BOX and 0 <= y <= BOX
    for a, b in itertools.combinations(fields, 2):
        xa, ya, ra = lay["fields"][a]
        xb, yb, rb = lay["fields"][b]
        assert np.hypot(xa - xb, ya - yb) >= (ra + rb) * 0.98


def test_subfields_sit_inside_their_nucleus():
    m, sf_field, fields = _setup()
    lay = compute_layout(m, sf_field, fields, score.pair_metrics(m)["npmi"])
    for sid, (x, y) in lay["subfields"].items():
        fx, fy, r = lay["fields"][sf_field[sid]]
        assert np.hypot(x - fx, y - fy) <= r


def test_layout_is_deterministic_and_reuses_previous_positions():
    m, sf_field, fields = _setup()
    npmi = score.pair_metrics(m)["npmi"]
    a = compute_layout(m, sf_field, fields, npmi)
    b = compute_layout(m, sf_field, fields, npmi)
    assert a == b
    prev = {"fields": {f: v[:2] for f, v in a["fields"].items()}, "subfields": a["subfields"]}
    c = compute_layout(m, sf_field, fields, npmi, prev=prev)
    for f in fields:
        assert np.hypot(a["fields"][f][0] - c["fields"][f][0], a["fields"][f][1] - c["fields"][f][1]) < 150
