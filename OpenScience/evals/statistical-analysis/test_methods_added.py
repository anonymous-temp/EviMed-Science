"""Reference cases for the six helpers added to analysis_methods.py (W2-14).

McNemar, diagnostic accuracy, ROC AUC with the DeLong interval, agreement (kappa, weighted kappa, ICC, Bland-Altman),
Aalen-Johansen cumulative incidence and Rubin's rules. Each is compared with a printed source or with R 4.3.3 (base R
and survival, the packages the dev box has; the R calls are written beside each number), never with values this module
produced. Each also gets the data that breaks a careless analysis and must answer with the record's named refusal.

Run:  python3 -m pytest -q -p no:cacheprovider OpenScience/evals/statistical-analysis/test_methods_added.py
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
import pytest
from scipy import stats

HERE = Path(__file__).resolve().parent
SCRIPTS = HERE.parents[1] / "capability-skills" / "statistical-analysis" / "scripts"
sys.path.insert(0, str(SCRIPTS))
import analysis_methods as am  # noqa: E402

ADDED = ["mcnemar", "diagnostic_accuracy", "roc_auc", "agreement", "cumulative_incidence", "pool_imputations"]


def codes(entry):
    return {item["code"] for item in entry["diagnostics"]}


@pytest.mark.parametrize("method", ADDED)
def test_each_added_method_has_a_record_and_its_results_say_so(method):
    record = am.method_records()[method]
    assert record["id"] == method and record["refusals"] and record["references"] and record["seeded"] is False


def _diagnostics_listed(entry):
    listed = {item["code"] for item in am.method_records()[entry["method"]]["diagnostics"]} | {
        item["code"] for item in am.method_records()[entry["method"]]["refusals"]}
    assert codes(entry) <= listed, codes(entry) - listed


# -- McNemar: R ?mcnemar.test presidential approval table ----------------------------------------------------------

def test_mcnemar_matches_r_on_the_presidential_approval_table():
    # mcnemar.test(matrix(c(794, 86, 150, 570), nrow = 2)): 16.8177966101695, p 4.11456228134594e-05; correct = FALSE 17.3559322033898.
    entry = am.mcnemar([[794, 150], [86, 570]])
    assert entry["values"]["chi2Corrected"] == pytest.approx(16.8177966101695, rel=1e-12)
    assert entry["pValue"] == pytest.approx(4.11456228134594e-05, rel=1e-9)
    assert entry["values"]["chi2"] == pytest.approx(17.3559322033898, rel=1e-12)
    assert entry["values"]["primaryTest"] == "chi2_corrected"
    assert entry["estimate"] == pytest.approx((150 - 86) / 1600)
    assert entry["values"]["conditionalOddsRatio"] == pytest.approx(150 / 86)
    _diagnostics_listed(entry)


def test_mcnemar_uses_the_exact_test_below_25_discordant_pairs():
    # binom.test(3, 12): p 0.14599609375, interval 0.0548606445279928 to 0.571858461878189.
    entry = am.mcnemar([[40, 3], [9, 48]])
    assert entry["values"]["primaryTest"] == "exact_binomial" and "exact_test_used" in codes(entry)
    assert entry["pValue"] == pytest.approx(0.14599609375, rel=1e-12)
    low, high = entry["values"]["conditionalOddsRatioInterval"]
    assert low == pytest.approx(0.0548606445279928 / (1 - 0.0548606445279928), rel=1e-9)
    assert high == pytest.approx(0.571858461878189 / (1 - 0.571858461878189), rel=1e-9)


@pytest.mark.parametrize("table,code", [([[5, 0], [0, 7]], "no_discordant_pairs"), ([[1, 2, 3], [4, 5, 6]], "invalid_counts"),
                                         ([[1, -2], [3, 4]], "invalid_counts"), ([[1.5, 2], [3, 4]], "invalid_counts")])
def test_mcnemar_declines_what_it_cannot_test(table, code):
    entry = am.mcnemar(table)
    assert entry["status"] == "unsupported" and entry["reason"] == code


# -- diagnostic accuracy: Altman & Bland 1994 liver scan -----------------------------------------------------------

def test_diagnostic_accuracy_matches_the_bmj_liver_scan_example():
    entry = am.diagnostic_accuracy(231, 32, 27, 54)
    values = entry["values"]
    assert round(values["sensitivity"]["estimate"], 3) == 0.895 and round(values["specificity"]["estimate"], 3) == 0.628
    assert round(values["ppv"]["estimate"], 3) == 0.878 and round(values["npv"]["estimate"], 3) == 0.667
    # prop.test(231, 258, correct = FALSE)$conf.int: 0.8520214062328 to 0.927075994609657.
    assert values["sensitivity"]["interval"] == pytest.approx([0.8520214062328, 0.927075994609657], rel=1e-9)
    exact = am.diagnostic_accuracy(231, 32, 27, 54, interval="clopper-pearson")
    # binom.test(231, 258)$conf.int: 0.851397665907212 to 0.929893420427642.
    assert exact["values"]["sensitivity"]["interval"] == pytest.approx([0.851397665907212, 0.929893420427642], rel=1e-9)
    sens, spec = 231 / 258, 54 / 86
    assert values["positiveLikelihoodRatio"]["estimate"] == pytest.approx(sens / (1 - spec))
    se = math.sqrt(1 / 231 - 1 / 258 + 1 / 32 - 1 / 86)
    assert values["positiveLikelihoodRatio"]["interval"][0] == pytest.approx(sens / (1 - spec) * math.exp(-1.959963984540054 * se), rel=1e-9)
    assert "predictive_values_at_sample_prevalence" in codes(entry)
    _diagnostics_listed(entry)


def test_a_perfect_specificity_has_no_positive_likelihood_ratio():
    entry = am.diagnostic_accuracy(40, 0, 10, 50)
    assert entry["values"]["positiveLikelihoodRatio"] is None and "likelihood_ratio_not_estimable" in codes(entry)


@pytest.mark.parametrize("cells,code", [((0, 5, 0, 5), "no_reference_positives"), ((5, 0, 5, 0), "no_reference_negatives"),
                                        ((1, -1, 2, 3), "invalid_counts")])
def test_diagnostic_accuracy_declines_an_undefined_measure(cells, code):
    assert am.diagnostic_accuracy(*cells)["reason"] == code


# -- ROC AUC with DeLong ---------------------------------------------------------------------------------------------

POS = [0.9, 0.8, 0.7, 0.6, 0.55, 0.54, 0.53, 0.52, 0.51, 0.505]
NEG = [0.4, 0.39, 0.38, 0.37, 0.36, 0.35, 0.34, 0.33, 0.30, 0.1, 0.8, 0.6]


def test_auc_and_delong_variance_match_r():
    # Base R placement values: auc 0.875, var(v10)/10 + var(v01)/12 = 0.00763959034792368.
    entry = am.roc_auc(POS + NEG, [1] * len(POS) + [0] * len(NEG))
    assert entry["estimate"] == pytest.approx(0.875, abs=1e-12)
    assert entry["values"]["variance"] == pytest.approx(0.00763959034792368, rel=1e-9)
    se = math.sqrt(0.00763959034792368)
    assert entry["interval"]["lower"] == pytest.approx(0.875 - 1.959963984540054 * se, rel=1e-9)
    assert entry["interval"]["upper"] == pytest.approx(min(1.0, 0.875 + 1.959963984540054 * se), rel=1e-9)
    # The AUC is the Mann-Whitney U over m * n.
    u = stats.mannwhitneyu(POS, NEG, alternative="two-sided").statistic
    assert entry["estimate"] == pytest.approx(u / (len(POS) * len(NEG)))


def test_reversed_scores_give_one_minus_the_auc_and_are_named():
    entry = am.roc_auc([-x for x in POS + NEG], [1] * len(POS) + [0] * len(NEG))
    assert entry["estimate"] == pytest.approx(0.125) and "auc_below_half" in codes(entry)


@pytest.mark.parametrize("labels,code", [([1, 1, 1, 0], "single_class"), ([1, 2, 0, 0], "invalid_labels")])
def test_auc_declines_without_two_of_each_class(labels, code):
    assert am.roc_auc([0.1, 0.2, 0.3, 0.4], labels)["reason"] == code


# -- agreement -----------------------------------------------------------------------------------------------------

def test_cohens_kappa_by_hand():
    # 20 agree yes, 15 agree no, 5 + 10 disagree: po = 0.7, pe = (25 x 30 + 25 x 20) / 2500 = 0.5, kappa = 0.4.
    first = ["y"] * 25 + ["n"] * 25
    second = ["y"] * 20 + ["n"] * 5 + ["y"] * 10 + ["n"] * 15
    entry = am.agreement(first, second, measure="kappa", categories=["y", "n"])
    assert entry["estimate"] == pytest.approx(0.4, abs=1e-12)
    assert entry["interval"]["lower"] < 0.4 < entry["interval"]["upper"]


def test_linearly_weighted_kappa_by_hand():
    first = [1, 1, 2, 2, 3, 3, 1, 2, 3, 3]
    second = [1, 2, 2, 3, 3, 3, 1, 1, 2, 3]
    table = np.zeros((3, 3))
    for a, b in zip(first, second):
        table[a - 1, b - 1] += 1
    p = table / table.sum()
    weights = 1 - np.abs(np.subtract.outer(np.arange(3), np.arange(3))) / 2
    po = (weights * p).sum()
    pe = (weights * np.outer(p.sum(axis=1), p.sum(axis=0))).sum()
    entry = am.agreement(first, second, measure="weighted_kappa", weights="linear", categories=[1, 2, 3])
    assert entry["estimate"] == pytest.approx((po - pe) / (1 - pe), abs=1e-12)


SHROUT_FLEISS = [[9, 2, 5, 8], [6, 1, 3, 2], [8, 4, 6, 8], [7, 1, 2, 6], [10, 5, 6, 9], [6, 2, 4, 7]]


def test_icc_reproduces_shrout_and_fleiss_table_4():
    entry = am.agreement(SHROUT_FLEISS, measure="icc")
    assert round(entry["values"]["icc2_1"], 2) == 0.29
    assert round(entry["values"]["icc3_1"], 2) == 0.71
    low2, high2 = entry["values"]["icc2_1Interval"]
    low3, high3 = entry["values"]["icc3_1Interval"]
    assert low2 < entry["values"]["icc2_1"] < high2 and low3 < entry["values"]["icc3_1"] < high3
    # F = MSR / MSE = 11.03 on 5 and 15 df, as the source's two-way analysis prints.
    assert entry["values"]["F"] == pytest.approx(11.03, abs=5e-3)


def test_bland_altman_limits_and_their_intervals():
    first = [10.0, 12.0, 11.5, 13.0, 9.5, 10.5, 12.5, 11.0]
    second = [9.6, 12.4, 11.0, 12.1, 9.9, 10.0, 12.0, 11.3]
    d = np.subtract(first, second)
    entry = am.agreement(first, second, measure="bland_altman")
    sd = d.std(ddof=1)
    assert entry["estimate"] == pytest.approx(d.mean())
    assert entry["values"]["lowerLimit"] == pytest.approx(d.mean() - 1.959963984540054 * sd)
    t = stats.t.ppf(0.975, len(d) - 1)
    assert entry["values"]["upperLimitInterval"][1] - entry["values"]["upperLimit"] == pytest.approx(t * math.sqrt(3 * sd * sd / len(d)))


def test_a_difference_that_grows_with_the_mean_is_named():
    first = list(np.linspace(10, 100, 20))
    second = [x * 0.9 for x in first]
    assert "proportional_bias" in codes(am.agreement(first, second, measure="bland_altman"))


@pytest.mark.parametrize("args,kwargs,code", [
    (([1, 2, 3], [1, 2]), {"measure": "kappa"}, "unequal_lengths"),
    ((["a", "b"], ["a", "c"]), {"measure": "kappa", "categories": ["a", "b"]}, "unlisted_category"),
    (([[1, 1], [1, 1], [1, 1]],), {"measure": "icc"}, "no_variation"),
    (([1, 2], [1, 2]), {"measure": "bland_altman"}, "too_few_ratings"),
])
def test_agreement_declines_what_it_cannot_measure(args, kwargs, code):
    assert am.agreement(*args, **kwargs)["reason"] == code


# -- cumulative incidence: R survival::survfit with a factor status ----------------------------------------------

TT = [1, 2, 2, 3, 4, 5, 5, 6, 7, 8, 9, 10]
EV = [1, 2, 0, 1, 1, 2, 1, 0, 2, 1, 0, 1]
# survfit(Surv(tt, factor(ev)) ~ 1)$pstate[, "1"] at times 1..10.
R_CIF1 = [0.0833333333333333, 0.0833333333333333, 0.175925925925926, 0.268518518518518, 0.361111111111111,
          0.361111111111111, 0.361111111111111, 0.476851851851852, 0.476851851851852, 0.708333333333333]


def test_aalen_johansen_matches_survfit():
    entry = am.cumulative_incidence(TT, EV, cause=1, times=list(range(1, 11)))
    assert [row["cumulativeIncidence"] for row in entry["values"]["at"]] == pytest.approx(R_CIF1, rel=1e-12)
    assert "competing_events_present" in codes(entry)
    # Treating the competing events as censored overstates the incidence.
    last = entry["values"]["table"][-1]
    assert last["naiveOneMinusKm"] > last["cumulativeIncidence"]
    _diagnostics_listed(entry)


def test_without_competing_events_cif_is_one_minus_kaplan_meier():
    events = [1 if e else 0 for e in EV]
    entry = am.cumulative_incidence(TT, events, cause=1)
    for row in entry["values"]["table"]:
        assert row["cumulativeIncidence"] == pytest.approx(row["naiveOneMinusKm"], rel=1e-12)


@pytest.mark.parametrize("time,event,code", [([1, 2], [0, 0], "no_events_of_cause"), ([-1, 2], [1, 1], "invalid_survival_data")])
def test_cumulative_incidence_declines(time, event, code):
    assert am.cumulative_incidence(time, event)["reason"] == code


# -- Rubin's rules -------------------------------------------------------------------------------------------------

Q = [1.2, 1.5, 1.1, 1.4, 1.3]
U = [0.04, 0.05, 0.045, 0.05, 0.042]


def test_rubins_rules_match_the_formulas_in_r():
    # Base R: qbar 1.3, T 0.0754, Rubin df 25.2673777777778, Barnard-Rubin df (dfcom 50) 13.4961574016956,
    # interval 0.708992344319657 to 1.89100765568034.
    rubin = am.pool_imputations(Q, U)
    assert rubin["estimate"] == pytest.approx(1.3) and rubin["values"]["totalVariance"] == pytest.approx(0.0754)
    assert rubin["values"]["df"] == pytest.approx(25.2673777777778, rel=1e-12)
    small = am.pool_imputations(Q, U, complete_data_df=50)
    assert small["values"]["df"] == pytest.approx(13.4961574016956, rel=1e-12)
    assert (small["interval"]["lower"], small["interval"]["upper"]) == pytest.approx((0.708992344319657, 1.89100765568034), rel=1e-9)


def test_identical_imputations_pool_to_the_complete_data_answer():
    entry = am.pool_imputations([2.0] * 5, [0.25] * 5)
    assert entry["values"]["betweenVariance"] == 0 and entry["values"]["totalVariance"] == pytest.approx(0.25)
    assert entry["values"]["fractionMissingInformation"] == 0


@pytest.mark.parametrize("q,u,code", [([1.0], [0.1], "fewer_than_two_imputations"), ([1.0, 2.0], [0.1, -0.1], "invalid_values"),
                                      ([1.0, float("nan")], [0.1, 0.1], "invalid_values"), ([1.0, 2.0], [0.1], "invalid_values")])
def test_pooling_declines_what_it_cannot_combine(q, u, code):
    assert am.pool_imputations(q, u)["reason"] == code


def test_invalid_levels_are_declined_by_every_added_method():
    assert am.mcnemar([[1, 2], [3, 4]], level=1.5)["reason"] == "invalid_confidence_level"
    assert am.diagnostic_accuracy(1, 2, 3, 4, level=0)["reason"] == "invalid_confidence_level"
    assert am.roc_auc([0.1, 0.2, 0.3, 0.4], [1, 1, 0, 0], level=2)["reason"] == "invalid_confidence_level"
    assert am.agreement([1, 2], [1, 2], level=-1)["reason"] == "invalid_confidence_level"
    assert am.pool_imputations(Q, U, level=1)["reason"] == "invalid_confidence_level"
