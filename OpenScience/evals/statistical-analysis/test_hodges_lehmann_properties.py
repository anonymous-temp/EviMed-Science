"""Property tests for the Hodges-Lehmann shift of compare_groups(test="mann_whitney") (register W3-17).

Run: python -m pytest -q OpenScience/evals/statistical-analysis/test_hodges_lehmann_properties.py
"""
from __future__ import annotations

import sys
from itertools import product
from pathlib import Path

import numpy as np
import pytest
from hypothesis import example, given, settings, strategies as st

SCRIPTS = Path(__file__).resolve().parents[2] / "capability-skills" / "statistical-analysis" / "scripts"
sys.path.insert(0, str(SCRIPTS))
import analysis_methods as am  # noqa: E402

values = st.floats(min_value=-50, max_value=50, allow_nan=False, allow_infinity=False, width=32)
samples = st.lists(values, min_size=2, max_size=14)


def run(first, second):
    outcome = list(first) + list(second)
    groups = ["a"] * len(first) + ["b"] * len(second)
    return am.compare_groups(outcome, groups, contrast=("a", "b"), test="mann_whitney")


@settings(max_examples=200, deadline=None)
@given(samples, samples)
@example([1.0, 2.5, 3.1, 0.2, 5.0], [0.5, 1.1, 2.2, 0.9])  # R: wilcox.test(x, y, conf.int = TRUE) -> estimate 1.15, interval -1.2 to 4.1
def test_W3_17_the_mann_whitney_entry_reports_a_shift_with_an_interval_around_it(first, second):
    entry = run(first, second)
    if entry["status"] != "complete":  # an outcome that does not vary is declined, never a number
        assert entry["status"] == "unsupported" and entry["estimate"] is None
        return
    shift = entry["estimate"]
    differences = sorted(x - y for x, y in product(first, second))
    middle = len(differences) // 2
    median = differences[middle] if len(differences) % 2 else (differences[middle - 1] + differences[middle]) / 2
    assert shift == pytest.approx(median, abs=1e-9)  # the median of all pairwise differences, first minus second
    interval = entry["interval"]
    assert interval is not None and interval["lower"] <= shift <= interval["upper"]
    assert interval["lower"] in differences and interval["upper"] in differences  # distribution-free: order statistics
    assert 0.5 < interval["level"] <= 1.0
    assert entry["values"]["difference"] == pytest.approx(np.mean(first) - np.mean(second), abs=1e-6)  # still reported, as a description


@settings(max_examples=200, deadline=None)
@given(samples, samples, st.floats(min_value=-20, max_value=20, allow_nan=False, width=32))
def test_W3_17_a_shift_moves_the_estimate_and_the_interval_by_the_same_amount(first, second, delta):
    base = run(first, second)
    moved = run([x + delta for x in first], second)
    if base["status"] != "complete" or moved["status"] != "complete":
        return
    assert moved["estimate"] == pytest.approx(base["estimate"] + delta, abs=1e-4)
    assert moved["interval"]["lower"] == pytest.approx(base["interval"]["lower"] + delta, abs=1e-4)
    assert moved["interval"]["upper"] == pytest.approx(base["interval"]["upper"] + delta, abs=1e-4)


@settings(max_examples=200, deadline=None)
@given(samples, samples)
def test_W3_17_swapping_the_groups_negates_the_shift_and_the_rank_biserial(first, second):
    one, two = run(first, second), run(second, first)
    if one["status"] != "complete" or two["status"] != "complete":
        return
    assert two["estimate"] == pytest.approx(-one["estimate"], abs=1e-9)
    assert two["interval"]["lower"] == pytest.approx(-one["interval"]["upper"], abs=1e-9)
    assert two["values"]["rankBiserial"] == pytest.approx(-one["values"]["rankBiserial"], abs=1e-12)
    assert -1.0 <= one["values"]["rankBiserial"] <= 1.0
    assert one["pValue"] == pytest.approx(two["pValue"], abs=1e-12)


@settings(max_examples=60, deadline=None)
@given(st.integers(min_value=1, max_value=9), st.integers(min_value=1, max_value=9))
def test_W3_17_the_exact_null_distribution_of_u_is_the_enumerated_one(m, n):
    """The recurrence equals the count over all C(m+n, m) rank arrangements of two untied samples."""
    from itertools import combinations
    ranks = range(m + n)
    counts: dict[int, int] = {}
    for chosen in combinations(ranks, m):
        u = sum(rank - index for index, rank in enumerate(chosen))  # pairs (x, y) with y below x
        counts[u] = counts.get(u, 0) + 1
    total = sum(counts.values())
    expected = np.cumsum([counts.get(u, 0) / total for u in range(m * n + 1)])
    assert am._mann_whitney_null_cdf(m, n) == pytest.approx(expected, abs=1e-12)


@settings(max_examples=40, deadline=None)
@given(st.integers(min_value=3, max_value=12), st.integers(min_value=3, max_value=12), st.integers(min_value=0, max_value=2**31))
def test_W3_17_the_interval_reaches_its_stated_level_in_a_simulation_without_ties(m, n, seed):
    """With no ties the interval's coverage of the true shift is the level it reports (Bauer 1972)."""
    rng = np.random.default_rng(seed)
    hits = 0
    trials = 300
    reached = None
    for _ in range(trials):
        first, second = rng.normal(2.0, 1, m), rng.normal(0.0, 1, n)
        _, (low, high), reached = am._hodges_lehmann(first, second, 0.05)
        hits += low <= 2.0 <= high
    assert reached >= 0.9  # discreteness of U: the level actually reached, never below the nominal one by a lot
    assert abs(hits / trials - reached) < 0.06  # 300 trials: 3 standard errors at most


def test_W3_17_more_than_the_pair_limit_declines_the_shift_and_keeps_the_test():
    original = am.HL_MAX_PAIRS
    am.HL_MAX_PAIRS = 10
    try:
        entry = run([1.0, 2.0, 3.0, 4.0, 5.5], [0.1, 0.4, 0.7, 2.2])
    finally:
        am.HL_MAX_PAIRS = original
    assert entry["estimate"] is None and entry["interval"] is None
    assert entry["pValue"] is not None and "hodges_lehmann_not_computed" in entry["warnings"]
