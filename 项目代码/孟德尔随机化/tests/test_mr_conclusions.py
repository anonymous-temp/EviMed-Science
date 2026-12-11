"""Properties of what the MR report may say, decided from the estimate, its interval and its p value.

Round 2 of the 2026-12-10 audit (R-MR.md). Each test names the finding it guards and
pins the failing case it came from with ``@example``; the generator is Hypothesis.
These run on the Python side only; the tests that execute the R templates against
the base-R stand-ins are in ``test_mr_templates_run.py``.
"""
from __future__ import annotations

import re
from pathlib import Path
from types import SimpleNamespace

import pytest
from hypothesis import example, given, settings, strategies as st
from scipy import stats

from mr_agent import verdict as rules
from mr_agent.models import (
    MRAnalysisResult,
    MRPressoCorrection,
    MRResult,
    SessionState,
)
from mr_agent.paper.generator import PaperGenerator

ROOT = Path(__file__).resolve().parents[1]
Z95 = float(stats.norm.ppf(0.975))

# The words a reader takes as a direction, and the sentence that asserts a causal reading.
DIRECTION_WORDS = {"en": ("positive", "negative"), "zh": ("正向", "负向")}
CAUSAL_CLAUSES = {
    "en": "supports a causal interpretation",
    "zh": "支持相应方向的因果解释",
}


def _row(beta, se, *, method="Inverse variance weighted", nsnp=20, binary=False, interval=True):
    p = float(2 * stats.norm.sf(abs(beta / se)))
    row = dict(method=method, nsnp=nsnp, beta=beta, se=se, pval=p)
    if interval:
        row.update(beta_ci_lower=beta - Z95 * se, beta_ci_upper=beta + Z95 * se, ci_distribution="z")
    if binary:
        import math
        row.update(or_value=math.exp(beta), ci_lower=math.exp(beta - Z95 * se), ci_upper=math.exp(beta + Z95 * se))
    return MRResult(**row)


def _result(beta, se, *, name="X", **kwargs):
    return MRAnalysisResult(
        exposure_id=f"{name}-exp", outcome_id=f"{name}-out", exposure_name=f"exposure {name}",
        outcome_name=f"outcome {name}", mr_results=[_row(beta, se, **kwargs)], n_instruments=20,
        f_statistic_mean=40.0, exposure_metadata={"population": "European"}, outcome_metadata={"population": "European"},
    )


def _generator(results, language):
    state = SessionState(analysis_results=list(results))
    state.slots.exposure, state.slots.outcome = "exposure X", "outcome X"
    return PaperGenerator(SimpleNamespace(), state, language=language)


def _the_four_texts(results, language):
    generator = _generator(results, language)
    return {
        "abstract": generator._grounded_abstract(results),
        "results": generator._grounded_results(results),
        "discussion": generator._grounded_discussion(results),
        "conclusion": generator._grounded_conclusion(results),
    }


# ---------------------------------------------------------------------------- MR2-1

@pytest.mark.parametrize("language", ["en", "zh"])
@settings(max_examples=200, deadline=None)
@given(beta=st.floats(-3, 3, allow_nan=False), se=st.floats(0.01, 2.0, allow_nan=False))
@example(beta=0.004, se=0.05)       # p = 0.94: written as "positive ... supports a causal interpretation"
@example(beta=0.0, se=0.05)          # beta exactly 0 was written as "negative"
def test_MR2_1_a_direction_and_a_causal_reading_need_an_interval_that_excludes_the_null(language, beta, se):
    result = _result(beta, se)
    excludes = (beta - Z95 * se) > 0 or (beta + Z95 * se) < 0
    positive, negative = DIRECTION_WORDS[language]
    for section, text in _the_four_texts([result], language).items():
        if not excludes:
            assert positive not in text and negative not in text, (section, text)
            assert CAUSAL_CLAUSES[language] not in text, (section, text)
        elif section in {"abstract", "conclusion"}:
            wanted, other = (positive, negative) if beta > 0 else (negative, positive)
            assert wanted in text and other not in text, (section, text)
    if excludes:
        assert CAUSAL_CLAUSES[language] in _the_four_texts([result], language)["conclusion"]


@settings(max_examples=200, deadline=None)
@given(beta=st.floats(-3, 3, allow_nan=False), se=st.floats(0.01, 2.0, allow_nan=False))
@example(beta=0.004, se=0.05)
def test_MR2_1_the_facts_handed_to_the_model_carry_the_verdict_not_the_sign_of_beta(beta, se):
    from mr_agent.analysis.pipeline import _format_mr_for_prompt
    result = _result(beta, se)
    facts = _format_mr_for_prompt(result)
    first = facts.splitlines()[0]
    excludes = (beta - Z95 * se) > 0 or (beta + Z95 * se) < 0
    if excludes:
        assert f"significant {'positive' if beta > 0 else 'negative'} effect" in first
    else:
        assert "no association detected" in first and "positive" not in first and "negative" not in first


# ---------------------------------------------------------------------------- MR2-5

@pytest.mark.parametrize("language", ["en", "zh"])
@settings(max_examples=100, deadline=None)
@given(p_values=st.lists(st.floats(1e-12, 0.2), min_size=1, max_size=8))
@example(p_values=[0.03, 0.04, 0.2, 0.5, 0.01, 0.9, 0.7, 0.6, 0.8, 0.31][:8])  # 8 pairs: threshold 0.00625
def test_MR2_5_a_significance_word_needs_the_corrected_threshold(language, p_values):
    results = []
    for index, p in enumerate(p_values):
        z = float(stats.norm.isf(p / 2))
        se = 0.05
        results.append(_result(z * se, se, name=str(index)))
    m = len(results)
    p_values = [result.mr_results[0].pval for result in results]   # the p values as recorded, not as generated
    generator = _generator(results, language)
    text = generator._grounded_results(results)
    blocks = text.split("### ")[1:]
    assert len(blocks) == m
    established = "统计学显著" if language == "zh" else "statistically significant"
    nominal = "仅达名义显著" if language == "zh" else "nominally significant"
    for block, p in zip(blocks, p_values):
        if p < 0.05 / m:
            assert established in block and nominal not in block
        elif p < 0.05:
            assert nominal in block and "该结果提示关联方向" not in block and "supports an association direction" not in block
        else:
            assert nominal not in block
    if m > 1:
        assert f"{0.05 / m:.3g}" in text   # the threshold itself is stated, once


def test_MR2_5_the_multiple_testing_threshold_is_the_bonferroni_one_for_the_number_of_pairs():
    assert rules.multiplicity_sentence(1, zh=False) == ""
    assert "0.0125" in rules.multiplicity_sentence(4, zh=False)


@pytest.mark.parametrize("i2gx,biased", [(0.62, True), (0.95, False)])
def test_MR2_5_an_egger_row_carries_its_i2gx_and_a_violated_nome_assumption_is_said(i2gx, biased):
    result = _result(0.3, 0.05)
    result.mr_results.append(_row(0.2, 0.2, method="MR Egger", nsnp=20))
    result.i2_gx = i2gx
    sentence = rules.i2gx_sentence(result, zh=False)
    assert f"{i2gx:.3g}" in sentence
    assert ("biased toward the null" in sentence) is biased
    assert rules.i2gx_sentence(_result(0.3, 0.05), zh=False) == ""   # no Egger row, no I2GX claim


# ---------------------------------------------------------------------------- MR2-9 / MR2-10

@settings(max_examples=200, deadline=None)
@given(binary=st.booleans(), interval=st.booleans(), beta=st.floats(-2, 2, allow_nan=False), se=st.floats(0.01, 1.0))
def test_MR2_9_exactly_one_interval_is_displayed_decided_by_the_scale(binary, interval, beta, se):
    row = _row(beta, se, binary=binary, interval=True)
    display = row.display
    assert (display["or_ci"] is not None) != (display["beta_ci"] is not None)
    assert (display["or_ci"] is not None) is binary


@settings(max_examples=100, deadline=None)
@given(
    beta=st.floats(-1, 1, allow_nan=False), se=st.floats(0.01, 0.5),
    other_beta=st.floats(-1, 1, allow_nan=False), other_se=st.floats(0.01, 0.5),
)
@example(beta=0.4, se=0.05, other_beta=0.02, other_se=0.01)   # BMI -> CHD (binary) beside CHD -> BMI (continuous)
def test_MR2_10_every_table_2_row_keeps_its_beta_interval_in_a_mixed_job(beta, se, other_beta, other_se):
    binary = _result(beta, se, name="A", binary=True)
    continuous = _result(other_beta, other_se, name="B", binary=False)
    table = _generator([binary, continuous], "en")._grounded_table2([binary, continuous])
    rows = [line for line in table.splitlines()[2:]]
    assert len(rows) == 2
    header = [cell.strip() for cell in table.splitlines()[0].strip("|").split("|")]
    assert "beta 95% CI" in header and "OR 95% CI" in header
    column = header.index("beta 95% CI")
    for line in rows:
        cells = [cell.strip() for cell in line.strip("|").split("|")]
        assert cells[column] not in {"N/A", "not recorded", ""}, line
    # the odds ratio columns are filled only for the binary pair
    assert "—" in rows[1] and "—" not in rows[0]


# ---------------------------------------------------------------------------- MR2-12

@pytest.mark.parametrize("language", ["en", "zh"])
@settings(max_examples=200, deadline=None)
@given(resolution=st.floats(0.001, 0.6, allow_nan=False), outliers=st.integers(0, 6))
@example(resolution=0.15, outliers=0)   # n = 150 variants, 1000 draws: "0 outliers" cannot be a negative finding
def test_MR2_12_an_outlier_count_is_never_stated_without_the_resolution_that_produced_it(language, resolution, outliers):
    result = _result(0.3, 0.05)
    result.presso_global_pval = 0.2
    result.presso_n_outliers = outliers
    result.presso_correction = MRPressoCorrection(
        n_distributions=1000, outlier_resolution=resolution, outlier_snps=[], reason="no variant reached the threshold",
    )
    sentence = rules.presso_sentence(result, language == "zh", lambda p: f"{p:.2f}")
    count_marker = "候选离群值=" if language == "zh" else "candidate outliers="
    qualifier = "无法达到" if language == "zh" else "could not resolve"
    if resolution > rules.PRESSO_THRESHOLD:
        assert qualifier in sentence and count_marker not in sentence
    else:
        assert count_marker in sentence and qualifier not in sentence


def test_MR2_12_the_corrected_estimate_or_its_reason_is_reported_beside_the_raw_one():
    result = _result(0.3, 0.05)
    result.presso_global_pval = 0.001
    result.presso_n_outliers = 2
    result.presso_correction = MRPressoCorrection(
        outlier_resolution=0.02, outlier_snps=["rs1", "rs2"], beta=0.21, se=0.04, pval=1e-6,
        beta_ci_lower=0.12, beta_ci_upper=0.30,
    )
    text = rules.presso_sentence(result, False, lambda p: f"{p:.1e}")
    assert "outlier-corrected estimate (2 variants removed): beta=0.2100" in text and "95% CI 0.12" in text
    result.presso_correction = MRPressoCorrection(outlier_resolution=0.02, reason="the global test is not significant")
    assert "gave no corrected estimate: the global test is not significant" in rules.presso_sentence(result, False, str)


# ---------------------------------------------------------------------------- MR2-8 (the sentence)

@pytest.mark.parametrize("scale,fragment", [
    ("liability", "liability scale"),
    ("quantitative", "quantitative approximation"),
])
def test_MR2_8_a_computed_steiger_result_names_the_scale_it_was_computed_on(scale, fragment):
    result = _result(0.3, 0.05)
    result.steiger_correct, result.steiger_pval, result.steiger_status, result.steiger_scale = True, 0.01, "computed", scale
    lines = _generator([result], "en")._steiger_lines(result, zh=False)
    assert fragment in lines[0]


def test_MR2_8_a_declined_steiger_test_says_why_instead_of_printing_a_verdict():
    result = _result(0.3, 0.05)
    result.steiger_status, result.steiger_reason = "not_computable", "the outcome is binary and its liability-scale r2 needs prevalence.outcome"
    lines = _generator([result], "en")._steiger_lines(result, zh=False)
    assert lines == ["Steiger directionality was not computed: the outcome is binary and its liability-scale r2 needs prevalence.outcome."]


# ---------------------------------------------------------------------------- MR2-13

_LEGACY = ["hm_rsid", "hm_chrom", "hm_pos", "hm_other_allele", "hm_effect_allele", "hm_beta", "hm_odds_ratio",
           "hm_ci_lower", "hm_ci_upper", "hm_effect_allele_frequency", "p_value"]


@settings(max_examples=200, deadline=None)
@given(odds=st.floats(0.1, 5.0), upper=st.floats(0.5, 9.0), lower=st.floats(0.0, 0.9))
@example(odds=1.5, upper=4.5, lower=0.0)    # OR 1.50, CI 0.00-4.50 gave SE 1.148 (ratio units)
def test_MR2_13_a_standard_error_from_a_ratio_interval_is_on_the_log_scale_or_absent(odds, upper, lower):
    from mr_agent.tools import open_sumstats as osm
    if not upper > lower:
        return
    columns = osm._Columns(_LEGACY)
    variant = columns.variant(["rs1", "1", "100", "A", "G", "NA", repr(odds), repr(lower), repr(upper), "0.3", "1e-9"])
    if lower <= 0:
        assert variant is None
    else:
        assert variant is not None
        import math
        assert variant.se == pytest.approx((math.log(upper) - math.log(lower)) / (2 * Z95), rel=1e-9)


# ---------------------------------------------------------------------------- MR2-14 / MR2-7 (code that must not exist)

def test_MR2_14_every_r_template_is_reachable_from_an_entry_point():
    from r_scripts import templates
    sources = "\n".join(
        path.read_text(encoding="utf-8")
        for path in list((ROOT / "mr_agent").rglob("*.py")) + [ROOT / "evimed_runner.py", ROOT / "start.py"]
    )
    for name in dir(templates):
        if name.startswith("MR_") and name.endswith("_TEMPLATE"):
            assert re.search(rf"\b{name}\b", sources), f"{name} is not used by any entry point"


def test_MR2_7_no_column_preset_maps_a_minor_allele_frequency_to_the_effect_allele_frequency():
    pattern = re.compile(r"""eaf\s*=\s*["'][^"']*maf""", re.IGNORECASE)
    offenders = [
        str(path.relative_to(ROOT)) for path in ROOT.rglob("*.py")
        if ".venv" not in path.parts and "tests" not in path.parts and pattern.search(path.read_text(encoding="utf-8"))
    ]
    assert offenders == []


# ---------------------------------------------------------------------------- E2-10 (binary exposure unit)

@pytest.mark.parametrize("language", ["en", "zh"])
@pytest.mark.parametrize("exposure_type,stated", [("binary", True), ("continuous", False), ("unknown", False)])
def test_E2_10_a_binary_exposure_is_stated_per_unit_log_odds(language, exposure_type, stated):
    result = _result(0.3, 0.05)
    result.exposure_effect_type = exposure_type
    limitations = _generator([result], language)._grounded_limitations([result])
    marker = "log-odds" if language == "en" else "对数比值"
    assert (marker in limitations) is stated
    assert ("0.693" in limitations) is stated
