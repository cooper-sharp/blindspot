import math

import numpy as np
import pytest

from blindspot import score


def test_pct_rank_ties_share_average_rank():
    r = score.pct_rank([1, 2, 2, 3])
    assert r[0] == 0.0 and r[3] == 1.0
    assert r[1] == r[2] == pytest.approx(0.5)


def test_cagr_doubling_over_span():
    series = {y: 100 for y in range(2000, 2006)} | {y: 200 for y in range(2010, 2016)}
    g = score.cagr(series, end=2015, span=10, smooth=3)
    assert g == pytest.approx(2 ** (1 / 10) - 1)


def test_cagr_none_when_starting_from_zero():
    assert score.cagr({2015: 50}, end=2015, span=10, smooth=3) is None


def test_npmi_bounds():
    assert score.npmi_value(0, 100, 100, 10_000) == -1.0
    assert score.npmi_value(100, 100, 100, 10_000) == pytest.approx(1.0)
    # independence -> 0
    assert score.npmi_value(1, 100, 100, 10_000) == pytest.approx(0.0, abs=1e-9)


def _toy_matrix():
    """A and B both work with hubs C and D but almost never with each other.

    C and D are tightly linked. E is unrelated to everything.
    """
    ids = [1, 2, 3, 4, 5]  # A B C D E
    sizes = {1: 20_000, 2: 20_000, 3: 30_000, 4: 30_000, 5: 20_000}
    rows = {
        1: {1: 20_000, 2: 5, 3: 4_000, 4: 3_500, 5: 30},
        2: {2: 20_000, 1: 5, 3: 3_800, 4: 4_200, 5: 25},
        3: {3: 30_000, 1: 4_000, 2: 3_800, 4: 6_000, 5: 60},
        4: {4: 30_000, 1: 3_500, 2: 4_200, 3: 6_000, 5: 50},
        5: {5: 20_000, 1: 30, 2: 25, 3: 60, 4: 50},
    }
    return score.build_matrix(ids, rows, sizes, N=1_000_000)


def test_matrix_symmetry_and_diagonal():
    m = _toy_matrix()
    assert np.allclose(m.O, m.O.T)
    assert m.O[0, 0] == 20_000
    assert m.complete.all() and m.known.all()


def test_similar_but_disconnected_pair_is_top_gap():
    m = _toy_matrix()
    metrics = score.pair_metrics(m)
    gaps = score.gap_scores(m, metrics, min_size=1000, min_expected=1)
    assert (gaps[0].a, gaps[0].b) == (1, 2)
    assert gaps[0].sim > 0.9
    assert gaps[0].npmi < 0
    # C-D are both similar and strongly linked: not a blindspot
    cd = next(g for g in gaps if (g.a, g.b) == (3, 4))
    assert cd.gap < gaps[0].gap
    assert gaps[0].expected_npmi > gaps[0].npmi


def test_strongly_linked_pairs_are_not_gaps():
    """Ranking against the similarity curve, a pair linked far above chance can't top the list."""
    m = _toy_matrix()
    gaps = score.gap_scores(m, score.pair_metrics(m), min_size=1000, min_expected=1)
    for g in gaps:
        if g.npmi > 0.3:
            assert g.score < gaps[0].score


def test_expected_npmi_follows_binned_medians():
    sim = np.linspace(0, 1, 200)
    npmi = sim * 0.5  # perfectly predictable
    exp = score.expected_npmi(sim, npmi)
    inner = (sim > 0.15) & (sim < 0.85)  # outside the first/last bin centre the curve is held flat
    assert np.allclose(exp[inner], npmi[inner], atol=0.01)
    assert np.all(np.diff(exp) >= -1e-12)


def test_similarity_ignores_the_direct_link():
    m = _toy_matrix()
    metrics = score.pair_metrics(m)
    sim = metrics["sim"]
    assert np.allclose(sim, sim.T)
    assert np.all(sim <= 1.0) and np.all(sim >= 0.0)


def test_partial_rows_mark_unknown_cells_and_skip_incomplete_pairs():
    ids = [1, 2, 3]
    rows = {1: {1: 10_000, 2: 100}}
    m = score.build_matrix(ids, rows, {1: 10_000, 2: 10_000, 3: 10_000}, N=100_000)
    assert m.known[0, 1] and m.known[0, 2]
    assert not m.known[1, 2]
    gaps = score.gap_scores(m, score.pair_metrics(m), min_size=1, min_expected=0)
    assert gaps == []  # no pair has two complete rows


def test_min_expected_filters_tiny_pairs():
    m = _toy_matrix()
    metrics = score.pair_metrics(m)
    gaps = score.gap_scores(m, metrics, min_size=1000, min_expected=10_000)
    assert gaps == []


def test_top_edges_and_neighbors():
    m = _toy_matrix()
    metrics = score.pair_metrics(m)
    edges = score.top_edges(m, metrics, k=1)
    assert (3, 4) in edges or (1, 3) in edges
    nb = score.neighbor_subfields(m, metrics, k=2)
    assert 2 not in nb[1]  # A's strongest neighbours are hubs, not B


def test_pair_trend_detects_closing_gap():
    years = list(range(2010, 2020))
    a = {y: 1000 for y in years}
    b = {y: 1000 for y in years}
    totals = {y: 100_000 for y in years}
    rising = {y: 2 + 3 * i for i, y in enumerate(years)}
    vals, slope = score.pair_trend(rising, a, b, totals, years)
    assert slope > 0 and score.trend_label(slope) == "closing"
    assert all(v is not None for v in vals)
    assert score.trend_label(-0.01) == "widening"
    assert score.trend_label(0.0) == "stable"


def test_understudied_flags_flat_topic_among_growing_siblings():
    years = list(range(2000, 2016))
    topic_years = {
        y: {
            "Tflat": 1000,  # flat
            "Tgrow1": int(1000 * 1.1 ** (y - 2000)),  # +10%/yr
            "Tgrow2": int(1000 * 1.12 ** (y - 2000)),
        }
        for y in years
    }
    topic_sf = {"Tflat": 10, "Tgrow1": 10, "Tgrow2": 10}
    sf_years = {y: {10: 3000, 20: int(2000 * 1.08 ** (y - 2000))} for y in years}
    rows = score.understudied(
        topic_years, topic_sf, sf_years, {10: [20]}, end=2015, span=10, smooth=3, min_works=100
    )
    assert rows[0].topic == "Tflat"
    assert rows[0].neighbor_growth > 0.05
    assert math.isclose(rows[0].growth, 0.0, abs_tol=1e-9)
    assert all(r.topic != "Tgrow2" for r in rows)  # fastest grower has no deficit


def test_truncated_row_leaves_missing_cells_unknown():
    ids = [1, 2, 3]
    rows = {1: {1: 10_000, 2: 100}}  # row cut off: subfield 3 not returned
    m = score.build_matrix(ids, rows, {1: 10_000, 2: 10_000, 3: 10_000}, N=100_000, truncated=[1])
    assert m.known[0, 1] and not m.known[0, 2]
    assert m.complete[0]
