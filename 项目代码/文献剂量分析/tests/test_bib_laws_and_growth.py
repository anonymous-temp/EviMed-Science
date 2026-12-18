"""W2-9: no conformity verdict without a goodness-of-fit test; no trend word without a model."""

from __future__ import annotations

import numpy as np
from hypothesis import given, settings
from hypothesis import strategies as st

from bibliometric.analysis import bib_laws
from bibliometric.analysis.growth_model import MIN_YEARS, fit_growth, trend_sentence
from bibliometric.report.results_sections import _results_bib_laws, _results_overview


def _authors_with_productivity(counts):
    """Articles whose authors have exactly these paper counts."""
    articles = []
    for author, count in enumerate(counts):
        for paper in range(count):
            articles.append({"authors_normalized": [f"A{author}"], "pmid": f"{author}-{paper}"})
    return articles


# ---- Lotka ---------------------------------------------------------------------------------


def test_the_mle_recovers_a_known_discrete_power_law():
    """Clauset, Shalizi & Newman 2009: the discrete MLE of a sample drawn from x^-a / zeta(a)."""
    for alpha in (1.8, 2.0, 2.5, 3.2):
        sample = np.random.default_rng(7).zipf(alpha, size=6000)
        assert abs(bib_laws.lotka_fit(sample) - alpha) < 0.08, alpha


def test_positive_control_a_real_power_law_is_not_rejected_and_the_interval_covers_the_truth():
    sample = np.random.default_rng(11).zipf(2.3, size=2500)
    fit = bib_laws.lotka_gof(sample)
    assert fit["p_value"] >= bib_laws.LOTKA_REJECT_P
    assert fit["exponent_ci95"][0] <= 2.3 <= fit["exponent_ci95"][1] or abs(fit["exponent"] - 2.3) < 0.1


def test_counterexample_a_non_power_law_with_a_good_looking_log_log_line_is_rejected():
    """Most authors write one paper; the rest are a broad plateau. The old heuristic needed only a
    line through binned counts; the KS test sees that this is not a power law."""
    rng = np.random.default_rng(3)
    sample = np.concatenate([np.ones(1500, dtype=int), rng.integers(6, 30, size=700)])
    result = bib_laws._test_lotka(_authors_with_productivity(sample.tolist()))
    assert result["gof"] == "rejected" and result["p_value"] < bib_laws.LOTKA_REJECT_P
    assert "conforms" not in result


def test_fewer_than_fifty_authors_are_not_tested_and_carry_no_exponent_or_verdict():
    counts = [1] * 30 + [2] * 10 + [5] * 5  # 45 authors
    result = bib_laws._test_lotka(_authors_with_productivity(counts), author_normalization="last_fore_or_initials")
    assert result["gof"] == "not_tested" and result["valid"] is True
    assert result["n_authors"] == 45 and result["author_normalization"] == "last_fore_or_initials"
    assert not {"exponent", "p_value", "ks_distance", "conforms", "r_squared"} & set(result)
    assert bib_laws._test_lotka([]) == {"valid": False, "reason": "no authors"}


def test_the_exponent_follows_the_author_normalisation_and_the_mode_is_recorded():
    split = _authors_with_productivity(np.random.default_rng(1).zipf(2.0, size=800).tolist())
    # Merging same-surname authors (a coarser normalisation) fuses small authors into bigger ones.
    merged_counts = [sum(chunk) for chunk in np.array_split(np.random.default_rng(1).zipf(2.0, size=800), 400)]
    merged = _authors_with_productivity(merged_counts)
    a = bib_laws._test_lotka(split, author_normalization="full_name")
    b = bib_laws._test_lotka(merged, author_normalization="last_name_initial")
    assert abs(a["exponent"] - b["exponent"]) > 0.1
    assert (a["author_normalization"], b["author_normalization"]) == ("full_name", "last_name_initial")


def test_the_result_is_reproducible():
    articles = _authors_with_productivity(np.random.default_rng(5).zipf(2.2, size=500).tolist())
    assert bib_laws._test_lotka(articles) == bib_laws._test_lotka(articles)


@settings(max_examples=40, deadline=None)
@given(counts=st.lists(st.integers(1, 40), min_size=50, max_size=300))
def test_property_the_fit_is_well_formed_for_any_productivity_table(counts):
    articles = _authors_with_productivity(counts)
    result = bib_laws._test_lotka(articles)
    if len(set(counts)) < 2:
        assert result["gof"] == "not_tested"
        return
    assert result["gof"] in {"rejected", "not_rejected"}
    assert 1.01 <= result["exponent"] <= 12.0
    assert 0.0 <= result["ks_distance"] <= 1.0 and 0.0 < result["p_value"] <= 1.0
    assert result["exponent_ci95"][0] <= result["exponent_ci95"][1]
    assert (result["gof"] == "rejected") == (result["p_value"] < bib_laws.LOTKA_REJECT_P)
    # Permuting the authors cannot change anything: only the productivity table enters.
    assert bib_laws._test_lotka(list(reversed(articles)))["exponent"] == result["exponent"]


def test_the_report_never_says_conforms_and_says_not_tested_for_few_authors():
    for lang in ("en", "zh"):
        ctx = {"lang": lang, "stats": {"bib_laws": {"lotka": bib_laws._test_lotka(_authors_with_productivity([1] * 20 + [3] * 5))}}}
        text = _results_bib_laws(ctx)
        assert "conform" not in text.lower() and "符合" not in text
        assert ("not tested" in text) or ("未对洛特卡分布做拟合优度检验" in text)
        assert "R²" not in text.split("Lotka")[1].split("Bradford")[0] if lang == "en" and "Bradford" in text else True


def test_tested_report_states_exponent_interval_ks_and_p_without_a_conformity_claim():
    stats = {"bib_laws": {"lotka": bib_laws._test_lotka(
        _authors_with_productivity(np.random.default_rng(2).zipf(2.4, size=1500).tolist()),
        author_normalization="last_fore_or_initials")}}
    text = _results_bib_laws({"lang": "en", "stats": stats})
    for needle in ("maximum-likelihood exponent", "bootstrap 95% interval", "Kolmogorov", "bootstrap p", "last_fore_or_initials"):
        assert needle in text
    assert "conforms" not in text.lower()


# ---- growth model ------------------------------------------------------------------------------

YEARS = list(range(2005, 2025))
PUBMED = [int(900_000 * 1.03 ** (y - 2005)) for y in YEARS]


def test_counterexample_a_topic_that_grows_exactly_with_pubmed_is_not_rising():
    counts = [round(b * 1e-4) for b in PUBMED]
    normalized = fit_growth(YEARS, counts, PUBMED)
    assert abs(normalized["apc_percent"]) < 0.2 and normalized["trend"] == "no_clear_trend"
    assert normalized["apc_ci95"][0] < 0 < normalized["apc_ci95"][1]
    raw = fit_growth(YEARS, counts, None)  # the same counts, no background: indexing growth reads as growth
    assert raw["trend"] == "rising" and raw["normalization"] == "none"
    assert "rising" not in trend_sentence(normalized, "en") and "not adjusted" in trend_sentence(raw, "en")


def test_positive_control_a_topic_growing_faster_than_pubmed_is_rising_with_the_true_rate():
    rng = np.random.default_rng(0)
    counts = [int(rng.poisson(b * 1e-4 * 1.08 ** (y - 2005))) for y, b in zip(YEARS, PUBMED)]
    model = fit_growth(YEARS, counts, PUBMED)
    assert model["trend"] == "rising" and model["apc_ci95"][0] > 0
    assert model["apc_ci95"][0] < 8.0 < model["apc_ci95"][1]
    assert "rising" in trend_sentence(model, "en") and "上升" in trend_sentence(model, "zh")


def test_a_falling_topic_and_too_few_years():
    counts = [round(b * 1e-4 * 0.9 ** (y - 2005)) for y, b in zip(YEARS, PUBMED)]
    assert fit_growth(YEARS, counts, PUBMED)["trend"] == "falling"
    short = fit_growth(YEARS[:MIN_YEARS - 1], counts[:MIN_YEARS - 1], PUBMED[:MIN_YEARS - 1])
    assert short["status"] == "not_tested" and "direction" in trend_sentence(short, "en")
    assert fit_growth(YEARS, [0] * len(YEARS), PUBMED)["status"] == "not_tested"


def test_overdispersion_widens_the_interval():
    rng = np.random.default_rng(4)
    base = [round(b * 1e-4) for b in PUBMED]
    noisy = [max(0, int(n * rng.choice([0.4, 1.6]))) for n in base]
    assert fit_growth(YEARS, noisy, PUBMED)["dispersion"] > 1.5
    width = lambda m: m["apc_ci95"][1] - m["apc_ci95"][0]
    assert width(fit_growth(YEARS, noisy, PUBMED)) > 3 * width(fit_growth(YEARS, base, PUBMED))


@settings(max_examples=120, deadline=None)
@given(
    counts=st.lists(st.integers(0, 400), min_size=6, max_size=30),
    growth=st.floats(0.0, 0.15),
)
def test_property_the_trend_word_is_exactly_the_sign_of_the_interval(counts, growth):
    years = list(range(2000, 2000 + len(counts)))
    background = [int(1e6 * (1 + growth) ** i) for i in range(len(counts))]
    model = fit_growth(years, counts, background)
    if model["status"] != "fitted":
        assert model["trend"] == "not_tested"
        return
    low, high = model["apc_ci95"]
    expected = "rising" if low > 0 else ("falling" if high < 0 else "no_clear_trend")
    assert model["trend"] == expected
    assert low <= model["apc_percent"] <= high
    sentence = trend_sentence(model, "en")
    assert ("rising" in sentence) == (model["trend"] == "rising")
    assert ("falling" in sentence) == (model["trend"] == "falling")


def test_the_report_has_no_trend_word_without_a_model_and_uses_the_models_word_with_one(tmp_path):
    from test_report_generation import _selection_context

    ctx = _selection_context(tmp_path, "en")
    ctx["stats"].pop("ai_narratives")
    text = _results_overview(ctx)
    for word in ("increasing", "decreasing", "rising", "falling", "trajectory"):
        assert word not in text, "raw counts alone (19 -> 60 -> 119) never produce a direction word"
    ctx = _selection_context(tmp_path, "en")
    ctx["stats"].pop("ai_narratives")
    ctx["stats"]["growth_model"] = {
        "status": "fitted", "normalization": "pubmed_background", "n_years": 7, "first_year": 2018, "last_year": 2024,
        "apc_percent": 4.0, "apc_ci95": [-1.0, 9.5], "trend": "no_clear_trend",
    }
    text = _results_overview(ctx)
    assert "no clear trend" in text and "rising" not in text and "+4.0% (95% CI -1.0% to +9.5%)" in text
