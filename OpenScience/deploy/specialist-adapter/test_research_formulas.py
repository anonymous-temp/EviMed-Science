"""meta.re, mr.power, mr.overlap_bias and review.consistency through the adapter (W2-4, W2-8, W2-10).

The pooling numbers are the meta engine's own functions, called directly here as the oracle; the closed forms are
recomputed independently (scipy or hand derivation). Each method has a revealing counterexample and a positive control:

- meta.dl refuses a request for another estimator instead of answering it with DerSimonian-Laird (counterexample), and a
  two-trial meta.re keeps its prediction interval withheld while three trials get one (positive control).
- mr.power has no "power" without a causal effect (the deleted `_check_power` computed one from instrument strength and a
  fabricated N = 10,000); at a null effect power equals alpha, and it rises with the effect and the sample.
- review.consistency calls a missing df not checkable, never consistent, and zero items "nothing checked".

Run:  python -m pytest -q -p no:cacheprovider OpenScience/deploy/specialist-adapter/test_research_formulas.py
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import pytest
from scipy import stats

sys.path.insert(0, str(Path(__file__).resolve().parent))
from evimed_specialist_adapter import deterministic_replay as replay  # noqa: E402
from evimed_specialist_adapter import research_formulas as formulas  # noqa: E402

WORKSPACE_ROOT = Path(__file__).resolve().parents[3]
META_ROOT = WORKSPACE_ROOT / "项目代码" / "meta"
Z = stats.norm.ppf(0.975)


@pytest.fixture(autouse=True)
def engines(monkeypatch):
    monkeypatch.setenv("EVIMED_REPLAY_META_ROOT", str(META_ROOT))


def run(method, value, parameters=None):
    blob = json.dumps(value, sort_keys=True).encode()
    manifest = replay.manifest(method)
    frozen = {"method": method, "version": "1", "input": {"path": "input.json", "sha256": replay.digest(blob)},
              "parameters": parameters or {}, "codeDigest": manifest["codeDigest"], "environmentDigest": manifest["environmentDigest"]}
    return replay.execute(frozen, blob)


def studies(pairs):
    return [{"id": f"s{i}", "label": f"Study {i}", "yi": y, "vi": v} for i, (y, v) in enumerate(pairs)]


BCG = [(-.89, .33), (-1.59, .19), (-1.35, .42), (-1.44, .020), (-.22, .051), (-.79, .0069), (-1.62, .22), (.012, .0040), (-.47, .056)]


# ---- meta.re ---------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("model", sorted(replay.META_RE_MODELS))
def test_meta_re_runs_the_engine_function_its_model_names(model):
    sys.path.insert(0, str(META_ROOT))
    from new_meta.engines import meta_engine
    from new_meta.schemas.meta_result import StudyEffect
    tau, hksj = replay.META_RE_MODELS[model]
    effects = [StudyEffect(study_id=f"s{i}", study_label=f"Study {i}", yi=y, vi=v, se=math.sqrt(v)) for i, (y, v) in enumerate(BCG)]
    if tau is None:
        direct = meta_engine.fixed_effect(effects, "RR", "TB")
    elif hksj:
        direct = meta_engine.random_effects_hksj(effects, "RR", "TB", tau_estimator=tau)
    else:
        direct = {"REML": meta_engine.random_effects_reml, "DL": meta_engine.random_effects_dl}[tau](effects, "RR", "TB")
    out = run("meta.re", {"studies": studies(BCG), "effectMeasure": "RR", "outcome": "TB", "model": model})
    assert out["result"]["values"] == direct.model_dump(mode="json")
    assert out["result"]["model"] == model
    assert all(item["unit"] for item in out["machineValues"])


def test_meta_re_hksj_is_never_narrower_than_wald_and_differs_from_dl_by_its_receipt():
    value = {"studies": studies(BCG[:4]), "effectMeasure": "RR", "outcome": "TB"}
    wald = run("meta.re", {**value, "model": "reml_wald"})["result"]["values"]
    hksj = run("meta.re", {**value, "model": "reml_hksj"})["result"]["values"]
    assert hksj["ci_lower_log"] <= wald["ci_lower_log"] + 1e-12 and hksj["ci_upper_log"] >= wald["ci_upper_log"] - 1e-12
    dl = run("meta.dl", value)
    re_dl = run("meta.re", {**value, "model": "dl_wald"})
    assert dl["result"]["values"] == re_dl["result"]["values"]
    assert dl["receipt"]["recipeDigest"] != re_dl["receipt"]["recipeDigest"]


def test_two_trials_withhold_the_prediction_interval_three_get_one():
    two = run("meta.re", {"studies": studies(BCG[:2]), "effectMeasure": "RR", "outcome": "TB", "model": "reml_hksj"})
    assert two["result"]["values"]["prediction_interval"] is None
    assert two["result"]["values"]["prediction_interval_withheld"] == "fewer_than_three_studies"
    assert "prediction_interval_unavailable" in {item["code"] for item in two["result"]["diagnostics"]}
    three = run("meta.re", {"studies": studies(BCG[:3]), "effectMeasure": "RR", "outcome": "TB", "model": "reml_hksj"})
    assert three["result"]["values"]["prediction_interval"] is not None


def test_meta_dl_declines_another_estimator_and_keeps_its_dl_answer():
    value = {"studies": studies(BCG[:3]), "effectMeasure": "RR", "outcome": "TB"}
    for model in ("reml_hksj", "reml_wald", "dl_hksj", "fixed"):
        with pytest.raises(replay.ReplayError, match="replay_estimator_not_dl"):
            run("meta.dl", {**value, "model": model})
    assert run("meta.dl", {**value, "model": "dl_wald"})["result"]["values"] == run("meta.dl", value)["result"]["values"]
    assert run("meta.dl", value)["result"]["executedMethod"]["tau_estimator"] == "DL"


# ---- mr.power ----------------------------------------------------------------------------------------------------

def power(**scenario):
    return run("mr.power", {"scenario": scenario})["result"]["values"]


def test_power_by_hand_continuous_and_binary():
    se = 1 / math.sqrt(50000 * 0.02)
    out = power(outcome="continuous", sampleSize=50000, r2=0.02, causalEffect=0.1)
    assert out["power"] == pytest.approx(stats.norm.cdf(0.1 / se - Z) + stats.norm.cdf(-0.1 / se - Z), rel=1e-12)
    se_b = 1 / math.sqrt(50000 * 0.02 * 0.3 * 0.7)
    out_b = power(outcome="binary", sampleSize=50000, caseFraction=0.3, r2=0.02, oddsRatio=1.2)
    shift = math.log(1.2) / se_b
    assert out_b["power"] == pytest.approx(stats.norm.cdf(shift - Z) + stats.norm.cdf(-shift - Z), rel=1e-12)
    assert out_b["standardError"] == pytest.approx(se_b, rel=1e-12)


def test_power_is_alpha_at_the_null_and_rises_with_effect_and_sample():
    assert power(outcome="continuous", sampleSize=1000, r2=0.05, causalEffect=0.0)["power"] == pytest.approx(0.05, rel=1e-12)
    previous = 0.0
    for beta in (0.0, 0.02, 0.05, 0.1, 0.2, 0.4):
        current = power(outcome="continuous", sampleSize=5000, r2=0.01, causalEffect=-beta)["power"]
        assert current >= previous
        previous = current
    small = power(outcome="binary", sampleSize=2000, caseFraction=0.2, r2=0.03, oddsRatio=1.3)["power"]
    large = power(outcome="binary", sampleSize=20000, caseFraction=0.2, r2=0.03, oddsRatio=1.3)["power"]
    assert large > small


def test_minimum_detectable_effect_inverts_power_and_f_gives_r2():
    mde = power(outcome="continuous", sampleSize=50000, meanF=40, instruments=10, exposureSampleSize=100000, targetPower=0.8)
    r2 = 10 * 40 / (100000 - 10 - 1 + 10 * 40)
    assert mde["r2"] == pytest.approx(r2, rel=1e-12) and mde["r2From"] == "meanF"
    back = power(outcome="continuous", sampleSize=50000, r2=r2, causalEffect=mde["minimumDetectableEffect"])
    assert back["power"] == pytest.approx(0.8, abs=1e-9)
    binary = power(outcome="binary", sampleSize=50000, caseFraction=0.3, r2=0.02, targetPower=0.9)
    assert binary["minimumDetectableOddsRatio"] == pytest.approx(math.exp(binary["minimumDetectableEffect"]))


@pytest.mark.parametrize("scenario", [
    {"outcome": "continuous", "sampleSize": 50000, "r2": 0.02},  # no effect: no power (the deleted _check_power had one)
    {"outcome": "continuous", "sampleSize": 50000, "r2": 0.02, "causalEffect": 0.1, "targetPower": 0.8},
    {"outcome": "binary", "sampleSize": 50000, "r2": 0.02, "oddsRatio": 1.2},  # binary without a case fraction
    {"outcome": "continuous", "sampleSize": 50000, "r2": 0.02, "oddsRatio": 1.2},
    {"outcome": "continuous", "sampleSize": 50000, "meanF": 40, "causalEffect": 0.1},  # F without k and N_x
    {"outcome": "continuous", "sampleSize": 50000, "r2": 1.5, "causalEffect": 0.1},
])
def test_power_refuses_what_it_cannot_compute(scenario):
    with pytest.raises(replay.ReplayError, match="replay_input_invalid"):
        run("mr.power", {"scenario": scenario})


def test_weak_instruments_are_named():
    out = run("mr.power", {"scenario": {"outcome": "continuous", "sampleSize": 5000, "meanF": 6, "instruments": 3,
                                        "exposureSampleSize": 8000, "causalEffect": 0.2}})
    assert "weak_instruments" in {item["code"] for item in out["result"]["diagnostics"]}


# ---- mr.overlap_bias ---------------------------------------------------------------------------------------------

def test_overlap_bias_is_overlap_over_f_towards_the_observational_estimate():
    out = run("mr.overlap_bias", {"overlapFraction": 0.5, "meanF": 25, "observationalEstimate": 0.4})["result"]["values"]
    assert out["relativeBias"] == pytest.approx(0.02) and out["approximateBias"] == pytest.approx(0.008)
    none = run("mr.overlap_bias", {"overlapFraction": 0, "meanF": 25, "observationalEstimate": 0.4})["result"]["values"]
    assert none["approximateBias"] == 0 and none["biasDirection"] == "none"
    for value in ({"overlapFraction": 1.2, "meanF": 25, "observationalEstimate": 0.4},
                  {"overlapFraction": 0.5, "meanF": 0, "observationalEstimate": 0.4}):
        with pytest.raises(replay.ReplayError):
            run("mr.overlap_bias", value)


# ---- review.consistency ------------------------------------------------------------------------------------------

def check(*items):
    return run("review.consistency", {"items": list(items)})["result"]


def test_statcheck_consistent_inconsistent_and_decision_error():
    p = 2 * stats.t.sf(2.20, 28)
    good, rounded, bad, gross, less = check(
        {"id": "a", "kind": "test", "test": "t", "statistic": 2.2, "df1": 28, "reportedP": round(p, 3), "statisticDecimals": 2},
        {"id": "b", "kind": "test", "test": "t", "statistic": 2.2, "df1": 28, "reportedP": 0.04, "statisticDecimals": 2},
        {"id": "c", "kind": "test", "test": "F", "statistic": 6.1, "df1": 1, "df2": 40, "reportedP": 0.03},
        {"id": "d", "kind": "test", "test": "t", "statistic": 1.2, "df1": 28, "reportedP": 0.03},
        {"id": "e", "kind": "test", "test": "chi2", "statistic": 12.3, "df1": 2, "reportedP": 0.01, "comparison": "<"},
    )["values"]["items"]
    assert good["status"] == "consistent" and good["recomputedP"] == pytest.approx(p, rel=1e-12)
    assert rounded["status"] == "consistent"  # 0.036 lies within the rounding range of a printed 0.04
    assert bad["status"] == "inconsistent" and bad["decisionError"] is False
    assert gross["status"] == "inconsistent" and gross["decisionError"] is True
    assert less["status"] == "consistent"


def test_a_missing_df_is_not_checkable_never_consistent():
    out = check({"id": "a", "kind": "test", "test": "t", "statistic": 2.2, "reportedP": 0.04},
                {"id": "b", "kind": "test", "test": "F", "statistic": 4.1, "df1": 1, "df2": None, "reportedP": 0.05})
    assert [item["status"] for item in out["values"]["items"]] == ["not_checkable", "not_checkable"]
    assert out["values"]["counts"]["checked"] == 0
    assert "items_not_checkable" in {item["code"] for item in out["diagnostics"]}


def test_zero_items_is_nothing_checked_not_a_pass():
    out = check()
    assert out["values"]["counts"] == {"consistent": 0, "inconsistent": 0, "not_checkable": 0, "extracted": 0,
                                       "checked": 0, "decisionErrors": 0}
    assert {item["code"] for item in out["diagnostics"]} == {"nothing_checked"}


def test_grim_brown_heathers_shape():
    # Mean 5.19 of 28 integer responses: 145/28 = 5.18 and 146/28 = 5.21, so 5.19 is impossible.
    bad, good, large = check({"id": "a", "kind": "grim", "mean": 5.19, "n": 28},
                             {"id": "b", "kind": "grim", "mean": 5.18, "n": 28},
                             {"id": "c", "kind": "grim", "mean": 5.19, "n": 280})["values"]["items"]
    assert bad["status"] == "inconsistent" and bad["nearestPossibleMean"] == pytest.approx(145 / 28)
    assert good["status"] == "consistent"
    assert large["status"] == "not_checkable"


def test_ci_and_p_and_percentages():
    ci_good, ci_bad, pct_good, pct_bad, pct_over = check(
        {"id": "a", "kind": "ci_p", "scale": "ratio", "estimate": 0.81, "ciLow": 0.70, "ciHigh": 0.94, "reportedP": 0.005},
        {"id": "b", "kind": "ci_p", "scale": "ratio", "estimate": 0.81, "ciLow": 0.70, "ciHigh": 0.94, "reportedP": 0.2},
        {"id": "c", "kind": "percent", "numerator": 17, "denominator": 46, "percent": 37.0, "decimals": 1},
        {"id": "d", "kind": "percent", "numerator": 17, "denominator": 46, "percent": 39.1},
        {"id": "e", "kind": "percent", "numerator": 50, "denominator": 46, "percent": 108.7},
    )["values"]["items"]
    assert ci_good["status"] == "consistent" and ci_bad["status"] == "inconsistent"
    assert pct_good["status"] == "consistent" and pct_good["recomputedPercent"] == pytest.approx(100 * 17 / 46)
    assert pct_bad["status"] == "inconsistent" and pct_over["status"] == "inconsistent"


def test_every_numeric_output_has_a_unit():
    out = check({"id": "a", "kind": "test", "test": "r", "statistic": 0.3, "df1": 40, "reportedP": 0.06},
                {"id": "b", "kind": "grim", "mean": 3.5, "n": 10})
    blob = json.dumps({"items": [{"id": "a", "kind": "test", "test": "r", "statistic": 0.3, "df1": 40, "reportedP": 0.06}]})
    assert out["values"]["counts"]["extracted"] == 2
    full = run("review.consistency", json.loads(blob))
    assert all(item["unit"] for item in full["machineValues"])


def test_formulas_are_the_adapters_own_file_in_the_code_digest():
    files = {item["path"] for item in replay.manifest("mr.power")["codeFiles"]}
    assert files == {"research_formulas.py", "adapter/deterministic_replay.py"}
    assert formulas.STATUSES == ("consistent", "inconsistent", "not_checkable")
