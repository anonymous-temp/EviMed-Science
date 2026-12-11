"""Property tests for contingency_test's primary estimate (register W3-16).

Run: python -m pytest -q OpenScience/evals/statistical-analysis/test_contingency_properties.py
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest
from hypothesis import assume, example, given, settings, strategies as st
from scipy import stats

SCRIPTS = Path(__file__).resolve().parents[2] / "capability-skills" / "statistical-analysis" / "scripts"
sys.path.insert(0, str(SCRIPTS))
import analysis_methods as am  # noqa: E402

cell = st.integers(min_value=1, max_value=60)
tables = st.tuples(cell, cell, cell, cell)


def expected_min(a, b, c, d):
    total = a + b + c + d
    return min((a + b) * (a + c), (a + b) * (b + d), (c + d) * (a + c), (c + d) * (b + d)) / total


@settings(max_examples=200, deadline=None)
@given(tables)
@example((1, 4, 6, 1))  # the pinned case: a sparse table whose primary test is Fisher's
def test_W3_16_a_sparse_table_reports_the_conditional_estimate_beside_the_exact_p(table):
    a, b, c, d = table
    assume(expected_min(a, b, c, d) < 5)
    entry = am.contingency_test([[a, b], [c, d]])
    assert entry["values"]["primaryTest"] == "fisher_exact"
    assert entry["values"]["estimateMethod"] == "conditional_mle"
    reference = stats.contingency.odds_ratio(np.array([[a, b], [c, d]]), kind="conditional")
    assert entry["estimate"] == pytest.approx(reference.statistic, rel=1e-9)
    interval = entry["interval"]
    assert interval["lower"] <= entry["estimate"] <= interval["upper"]
    assert entry["pValue"] == pytest.approx(entry["values"]["fisherP"])
    assert entry["values"]["oddsRatio"] is not None  # the Woolf ratio stays in the values for comparison


@settings(max_examples=200, deadline=None)
@given(tables)
def test_W3_16_a_table_with_adequate_counts_keeps_the_pearson_pair(table):
    a, b, c, d = table
    assume(expected_min(a, b, c, d) >= 5)
    entry = am.contingency_test([[a, b], [c, d]])
    assert entry["values"]["primaryTest"] == "pearson" and entry["values"]["estimateMethod"] == "woolf"
    assert entry["estimate"] == pytest.approx((a * d) / (b * c), rel=1e-12)
