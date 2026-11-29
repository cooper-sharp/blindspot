"""Blindspot metrics. Pure functions over numpy arrays and dicts, so they are easy to test.

Gap between subfields A and B (see the site's Methods page for the plain-language version):
  O      works that touch both A and B in the scoring window
  E      N_A * N_B / N, the co-publications expected if A and B were unrelated
  npmi   normalized pointwise mutual information of O vs E, in [-1, 1]
  sim    cosine similarity of A's and B's PPMI profiles over all *other* subfields,
         i.e. "do A and B publish with the same neighbours?"
  gap    expected npmi for pairs with that similarity, minus this pair's npmi

Under-studied topic t:
  own growth       CAGR of t's yearly works over the growth span
  neighbour growth mean of its sibling topics' growth and its neighbouring subfields' growth
  deficit          neighbour growth - own growth
"""

from __future__ import annotations

import math
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass

import numpy as np

Pair = tuple[int, int]


# --------------------------------------------------------------- utilities


def pct_rank(x: Sequence[float] | np.ndarray) -> np.ndarray:
    """Percentile rank in [0, 1] with ties sharing their average rank."""
    x = np.asarray(x, dtype=float)
    n = len(x)
    if n == 0:
        return np.zeros(0)
    if n == 1:
        return np.full(1, 0.5)
    order = np.argsort(x, kind="mergesort")
    ranks = np.empty(n)
    ranks[order] = np.arange(n)
    _, inv, counts = np.unique(x, return_inverse=True, return_counts=True)
    avg = np.bincount(inv, weights=ranks) / counts
    return avg[inv] / (n - 1)


def cagr(series: Mapping[int, float], end: int, span: int, smooth: int) -> float | None:
    """Compound annual growth between two `smooth`-year averages `span` years apart.

    Returns None when the starting average is zero (a brand-new area has no growth rate).
    """

    def avg(last: int) -> float:
        return float(np.mean([series.get(y, 0) for y in range(last - smooth + 1, last + 1)]))

    start_avg, end_avg = avg(end - span), avg(end)
    if start_avg <= 0:
        return None
    if end_avg <= 0:
        return -1.0
    return (end_avg / start_avg) ** (1.0 / span) - 1.0


def npmi_value(o: float, n_a: float, n_b: float, n: float) -> float:
    """Normalized PMI for one pair; -1 when the pair never co-occurs."""
    if o <= 0 or n_a <= 0 or n_b <= 0 or n <= 0:
        return -1.0
    p_ab = o / n
    if p_ab >= 1:
        return 1.0
    pmi = math.log(o * n / (n_a * n_b))
    return max(-1.0, min(1.0, pmi / -math.log(p_ab)))


# ------------------------------------------------------------ pair metrics


@dataclass
class Matrix:
    ids: list[int]  # subfield ids, index-aligned with the arrays
    O: np.ndarray  # (n, n) co-publication counts, diagonal = sizes
    known: np.ndarray  # (n, n) bool: was this cell actually measured?
    complete: np.ndarray  # (n,) bool: was this subfield's full row fetched?
    sizes: np.ndarray  # (n,) works per subfield in the window
    N: float  # all works in the window

    def index(self) -> dict[int, int]:
        return {sid: i for i, sid in enumerate(self.ids)}


def build_matrix(
    ids: Sequence[int],
    rows: Mapping[int, Mapping[int, int]],
    sizes: Mapping[int, int],
    N: float,
    truncated: Iterable[int] = (),
) -> Matrix:
    """Symmetric co-occurrence matrix from per-subfield group_by rows.

    Rows may cover only some subfields (a --fields dry run); cells between two
    unfetched subfields are marked unknown rather than zero. In a `truncated` row
    (only the 200 largest groups were returned) the missing cells are unknown too.
    """
    ids = list(ids)
    idx = {sid: i for i, sid in enumerate(ids)}
    n = len(ids)
    O = np.zeros((n, n))
    known = np.zeros((n, n), dtype=bool)
    complete = np.zeros(n, dtype=bool)
    cut = set(truncated)
    for a, row in rows.items():
        if a not in idx:
            continue
        i = idx[a]
        complete[i] = True
        if a not in cut:
            known[i, :] = True
            known[:, i] = True
        for b, count in row.items():
            if b in idx and b != a:
                j = idx[b]
                O[i, j] = max(O[i, j], count)
                O[j, i] = O[i, j]
                known[i, j] = known[j, i] = True
    s = np.array([float(sizes.get(sid, 0)) for sid in ids])
    O[np.arange(n), np.arange(n)] = s
    known[np.arange(n), np.arange(n)] = True
    return Matrix(ids=ids, O=O, known=known, complete=complete, sizes=s, N=float(N))


def pair_metrics(m: Matrix) -> dict[str, np.ndarray]:
    """E, npmi and neighbourhood similarity for every cell of the matrix."""
    n = len(m.ids)
    s = m.sizes
    N = max(m.N, 1.0)
    E = np.outer(s, s) / N
    with np.errstate(divide="ignore", invalid="ignore"):
        pmi = np.where((m.O > 0) & (E > 0), np.log(m.O / E), -np.inf)
        p_ab = m.O / N
        npmi = np.where(m.O > 0, pmi / -np.log(np.clip(p_ab, 1e-300, 1 - 1e-12)), -1.0)
    npmi = np.clip(np.nan_to_num(npmi, nan=-1.0, neginf=-1.0), -1.0, 1.0)

    ppmi = np.where(np.isfinite(pmi) & m.known, np.maximum(pmi, 0.0), 0.0)
    ppmi[np.arange(n), np.arange(n)] = 0.0
    dot = ppmi @ ppmi.T  # P_ii = P_jj = 0, so the A and B entries drop out
    sq = (ppmi**2).sum(axis=1)
    # Remove each other's entry from both norms so a direct link can't inflate similarity.
    na = sq[:, None] - ppmi**2
    nb = sq[None, :] - (ppmi**2).T
    with np.errstate(divide="ignore", invalid="ignore"):
        sim = np.where((na > 0) & (nb > 0), dot / np.sqrt(na * nb), 0.0)
    sim = np.clip(np.nan_to_num(sim), 0.0, 1.0)
    return {"E": E, "npmi": npmi, "sim": sim}


@dataclass
class GapRow:
    a: int
    b: int
    O: float
    E: float
    npmi: float
    sim: float
    expected_npmi: float  # typical npmi of pairs with this much neighbourhood similarity
    gap: float  # expected_npmi - npmi: how much weaker the link is than its peers'
    score: float  # 0-100 percentile of gap among eligible pairs


def expected_npmi(sim: np.ndarray, npmi: np.ndarray) -> np.ndarray:
    """Typical npmi for a given neighbourhood similarity: binned medians, interpolated.

    Binning by similarity quantiles and taking medians keeps the curve robust to outliers
    without assuming a functional form.
    """
    n = len(sim)
    if n == 0:
        return np.zeros(0)
    n_bins = int(max(3, min(25, n // 40)))
    edges = np.unique(np.quantile(sim, np.linspace(0, 1, n_bins + 1)))
    centers, medians = [], []
    for k, (lo, hi) in enumerate(zip(edges[:-1], edges[1:], strict=True)):
        mask = (sim >= lo) & ((sim < hi) if k < len(edges) - 2 else (sim <= hi))
        if mask.any():
            centers.append(float(np.median(sim[mask])))
            medians.append(float(np.median(npmi[mask])))
    if not centers:
        return np.full(n, float(np.median(npmi)))
    return np.interp(sim, centers, medians)


def gap_scores(
    m: Matrix, metrics: dict[str, np.ndarray], min_size: float, min_expected: float
) -> list[GapRow]:
    """Every eligible pair with its gap score, sorted most-blind first.

    A pair is a gap when its direct link (npmi) is weaker than is typical for pairs whose
    neighbourhoods are equally similar. Comparing against that curve, rather than ranking
    pairs against each other, keeps strongly linked pairs from showing up as "gaps".
    """
    n = len(m.ids)
    iu, ju = np.triu_indices(n, k=1)
    E = metrics["E"][iu, ju]
    eligible = (
        m.known[iu, ju]
        & m.complete[iu]
        & m.complete[ju]
        & (m.sizes[iu] >= min_size)
        & (m.sizes[ju] >= min_size)
        & (E >= min_expected)
    )
    iu, ju = iu[eligible], ju[eligible]
    if len(iu) == 0:
        return []
    npmi = metrics["npmi"][iu, ju]
    sim = metrics["sim"][iu, ju]
    exp = expected_npmi(sim, npmi)
    gap = exp - npmi
    score = pct_rank(gap) * 100
    rows = [
        GapRow(
            a=m.ids[i],
            b=m.ids[j],
            O=float(m.O[i, j]),
            E=float(metrics["E"][i, j]),
            npmi=float(npmi[k]),
            sim=float(sim[k]),
            expected_npmi=float(exp[k]),
            gap=float(gap[k]),
            score=float(score[k]),
        )
        for k, (i, j) in enumerate(zip(iu, ju, strict=True))
    ]
    rows.sort(key=lambda r: (-r.gap, r.npmi))
    return rows


def top_edges(
    m: Matrix, metrics: dict[str, np.ndarray], k: int, among: Iterable[int] | None = None
) -> set[Pair]:
    """Each subfield's k strongest positive links (by npmi), as unordered pairs."""
    idx = m.index()
    wanted = [idx[s] for s in (among if among is not None else m.ids) if s in idx]
    out: set[Pair] = set()
    for i in wanted:
        row = np.where(m.known[i] & (m.O[i] > 0), metrics["npmi"][i], -np.inf)
        row[i] = -np.inf
        for j in np.argsort(-row)[:k]:
            if np.isfinite(row[j]) and row[j] > 0:
                a, b = m.ids[i], m.ids[j]
                out.add((a, b) if a < b else (b, a))
    return out


# --------------------------------------------------------------- pair trend


def pair_trend(
    series: Mapping[int, int],
    a_years: Mapping[int, int],
    b_years: Mapping[int, int],
    totals: Mapping[int, int],
    years: Sequence[int],
) -> tuple[list[float | None], float]:
    """Yearly npmi for one pair and its least-squares slope per year over `years`."""
    vals: list[float | None] = []
    xs, ys = [], []
    for y in years:
        na, nb, n = a_years.get(y, 0), b_years.get(y, 0), totals.get(y, 0)
        if na <= 0 or nb <= 0 or n <= 0:
            vals.append(None)
            continue
        v = npmi_value(series.get(y, 0), na, nb, n)
        vals.append(v)
        xs.append(y)
        ys.append(v)
    slope = float(np.polyfit(xs, ys, 1)[0]) if len(xs) >= 3 else 0.0
    return vals, slope


def trend_label(slope: float, eps: float = 0.002) -> str:
    if slope > eps:
        return "closing"
    if slope < -eps:
        return "widening"
    return "stable"


# ------------------------------------------------------- under-studied topics


@dataclass
class TopicRow:
    topic: str
    subfield: int
    works: int  # works over the growth span
    growth: float  # own CAGR
    neighbor_growth: float
    deficit: float
    score: float  # 0-100 percentile of deficit among eligible topics


def _sum_series(series_list: Iterable[Mapping[int, int]]) -> dict[int, int]:
    out: dict[int, int] = {}
    for s in series_list:
        for y, v in s.items():
            out[y] = out.get(y, 0) + v
    return out


def understudied(
    topic_years: Mapping[int, Mapping[str, int]],
    topic_subfield: Mapping[str, int],
    subfield_years: Mapping[int, Mapping[int, int]],
    neighbors: Mapping[int, Sequence[int]],
    end: int,
    span: int,
    smooth: int,
    min_works: int,
) -> list[TopicRow]:
    """Topics growing slower than their neighbourhood, sorted by deficit."""
    # Pivot to per-topic and per-subfield series.
    t_series: dict[str, dict[int, int]] = {}
    for y, row in topic_years.items():
        for t, v in row.items():
            t_series.setdefault(t, {})[y] = v
    sf_series: dict[int, dict[int, int]] = {}
    for y, row in subfield_years.items():
        for sf, v in row.items():
            sf_series.setdefault(sf, {})[y] = v

    by_subfield: dict[int, list[str]] = {}
    for t in t_series:
        if t in topic_subfield:
            by_subfield.setdefault(topic_subfield[t], []).append(t)
    sub_totals = {sf: _sum_series(t_series[t] for t in ts) for sf, ts in by_subfield.items()}

    span_years = range(end - span + 1, end + 1)
    candidates: list[tuple[str, int, int, float, float]] = []
    for t, series in t_series.items():
        sf = topic_subfield.get(t)
        if sf is None:
            continue
        works = sum(series.get(y, 0) for y in span_years)
        own = cagr(series, end, span, smooth)
        if own is None or works < min_works:
            continue
        siblings = {y: sub_totals[sf].get(y, 0) - series.get(y, 0) for y in sub_totals[sf]}
        g_sib = cagr(siblings, end, span, smooth)
        nbr = [sf_series[n] for n in neighbors.get(sf, []) if n in sf_series]
        g_nbr = cagr(_sum_series(nbr), end, span, smooth) if nbr else None
        parts = [g for g in (g_sib, g_nbr) if g is not None]
        if not parts:
            continue
        g_n = float(np.mean(parts))
        if g_n <= 0 or g_n - own <= 0:
            continue
        candidates.append((t, sf, works, own, g_n))

    if not candidates:
        return []
    deficits = np.array([g_n - own for _, _, _, own, g_n in candidates])
    scores = pct_rank(deficits) * 100
    rows = [
        TopicRow(
            topic=t, subfield=sf, works=w, growth=own, neighbor_growth=g_n, deficit=float(d), score=float(s)
        )
        for (t, sf, w, own, g_n), d, s in zip(candidates, deficits, scores, strict=True)
    ]
    rows.sort(key=lambda r: -r.deficit)
    return rows


def neighbor_subfields(m: Matrix, metrics: dict[str, np.ndarray], k: int) -> dict[int, list[int]]:
    """Each subfield's k most strongly linked other subfields (by npmi, positive only)."""
    out: dict[int, list[int]] = {}
    for i, sid in enumerate(m.ids):
        row = np.where(m.known[i] & (m.O[i] > 0), metrics["npmi"][i], -np.inf)
        row[i] = -np.inf
        out[sid] = [m.ids[j] for j in np.argsort(-row)[:k] if np.isfinite(row[j]) and row[j] > 0]
    return out
