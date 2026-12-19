import json
import math
from pathlib import Path

import numpy as np
import pytest

from new_meta.engines.effect_size import odds_ratio
from new_meta.engines.meta_engine import random_effects_dl, random_effects_hksj, random_effects_reml
from new_meta.engines.publication_bias import pet_peese, peters_test, run_all_tests, trim_and_fill
from new_meta.schemas.meta_result import StudyEffect


def _studies(n: int) -> list[StudyEffect]:
    return [
        StudyEffect(
            study_id=f"s{i}",
            study_label=f"Study {i}",
            yi=float(0.1 * i),
            vi=float(0.04 + 0.005 * i),
            se=math.sqrt(0.04 + 0.005 * i),
        )
        for i in range(1, n + 1)
    ]


def test_continuity_correction_is_added_to_every_cell_of_a_table_with_a_zero() -> None:
    """Haldane-Anscombe at the study level, as metafor, RevMan and the Cochrane Handbook do it."""
    log_or, variance = odds_ratio(0, 10, 5, 20, correction=0.5)

    assert math.isclose(log_or, math.log((0.5 * 20.5) / (10.5 * 5.5)), rel_tol=1e-12)
    assert math.isclose(variance, 1 / 0.5 + 1 / 10.5 + 1 / 5.5 + 1 / 20.5, rel_tol=1e-12)
    # A table with no zero cell is left alone, and one study's correction never reaches another's.
    log_or, variance = odds_ratio(4, 16, 5, 15, correction=0.5)
    assert math.isclose(log_or, math.log((4 * 15) / (16 * 5)), rel_tol=1e-12)
    assert math.isclose(variance, 1 / 4 + 1 / 16 + 1 / 5 + 1 / 15, rel_tol=1e-12)


def test_random_effects_with_two_studies_keeps_its_own_tau2_and_withholds_only_the_prediction_interval() -> None:
    # Two studies: DL and REML both give tau^2 = max(0, (d^2 - (v1 + v2)) / 2) with d = y1 - y2.
    studies = _studies(2)
    d = studies[0].yi - studies[1].yi
    tau2 = max(0.0, (d ** 2 - (studies[0].vi + studies[1].vi)) / 2)
    for fn in (random_effects_dl, random_effects_reml, random_effects_hksj):
        result = fn(studies, "MD", "mortality")

        assert result.model == "random"
        assert result.tau_squared == pytest.approx(tau2, abs=1e-9)
        assert result.fallback_reason is None
        assert result.prediction_interval is None
        assert result.prediction_interval_withheld == "fewer_than_three_studies"


def test_publication_bias_tests_are_not_reported_for_sparse_meta_analyses() -> None:
    sparse = run_all_tests(_studies(7), "MD")

    assert sparse.egger_intercept is None
    assert sparse.begg_tau is None
    assert sparse.pet_intercept is None
    assert sparse.trim_fill_missing is None
    assert sparse.failsafe_n is not None


def _bcg_log_rr() -> tuple[list[StudyEffect], dict[str, int]]:
    """The 13 BCG trials of validation/corpora/metafor_bcg_rr_reml.json as log risk ratios (metafor escalc "RR")."""
    corpus = json.loads((Path(__file__).resolve().parents[1] / "validation" / "corpora" / "metafor_bcg_rr_reml.json").read_text())
    studies, sizes = [], {}
    for row in corpus["studies"]:
        a, b, c, d = row["tpos"], row["tneg"], row["cpos"], row["cneg"]
        yi = math.log((a / (a + b)) / (c / (c + d)))
        vi = 1 / a - 1 / (a + b) + 1 / c - 1 / (c + d)
        study_id = f"t{row['trial']}"
        studies.append(StudyEffect(study_id=study_id, study_label=row["author"], yi=yi, vi=vi, se=math.sqrt(vi)))
        sizes[study_id] = a + b + c + d
    return studies, sizes


# R 4.3.3, base lm with weights 1/vi on the BCG log risk ratios (the coefficients equal metafor's fixed-effect
# meta-regression rma(yi, vi, mods = ~ sqrt(vi), method = "FE"); the dispersion-scaled t tests are Stanley &
# Doucouliagos's):  summary(lm(yi ~ sei, weights = 1/vi)), summary(lm(yi ~ vi, weights = 1/vi)) and
# summary(lm(yi ~ I(1/n), weights = 1/vi)) (metafor regtest(model = "lm", predictor = "ninv")).
R_PET = (-0.19092864235982, 0.220084949548725, 0.404183981705599)
R_PEESE = (-0.37995350642827, 0.157255291682204, 0.0342391242720449)
R_PETERS_SLOPE = (-565.954254221396, 390.725680130224, 0.175384365444501)


def test_pet_peese_is_weighted_least_squares_as_r_lm_with_inverse_variance_weights() -> None:
    studies, _ = _bcg_log_rr()
    result = pet_peese(studies)
    assert (result["pet_intercept"], result["pet_se"], result["pet_p"]) == pytest.approx(R_PET, rel=1e-9)
    assert (result["peese_intercept"], result["peese_se"], result["peese_p"]) == pytest.approx(R_PEESE, rel=1e-9)
    # PET does not reject beta0 = 0 (p 0.40), so the conditional estimator is PET's intercept.
    assert result["selected"] == "PET" and result["estimate"] == result["pet_intercept"]


def test_unweighted_pet_is_not_what_runs() -> None:
    # Counterexample to the former behaviour: the unweighted OLS intercept differs from the WLS one on these data.
    studies, _ = _bcg_log_rr()
    yi = np.array([s.yi for s in studies])
    se = np.array([s.se for s in studies])
    ols = np.linalg.lstsq(np.column_stack([np.ones(len(studies)), se]), yi, rcond=None)[0][0]
    assert abs(float(ols) - pet_peese(studies)["pet_intercept"]) > 1e-3


def test_pet_peese_selects_peese_when_pet_rejects_no_effect() -> None:
    studies = [StudyEffect(study_id=f"s{i}", study_label=f"s{i}", yi=-0.5 + 0.01 * (i % 3), vi=0.01 + 0.002 * i,
                           se=math.sqrt(0.01 + 0.002 * i)) for i in range(12)]
    result = pet_peese(studies)
    assert result["pet_p"] < 0.05 and result["selected"] == "PEESE" and result["estimate"] == result["peese_intercept"]


def test_peters_test_matches_r_lm_on_inverse_sample_size() -> None:
    studies, sizes = _bcg_log_rr()
    result = peters_test(studies, sizes)
    assert (result["slope"], result["slope_se"], result["p"]) == pytest.approx(R_PETERS_SLOPE, rel=1e-9)
    assert result["df"] == 11
    # Runs only for odds and risk ratios with every sample size, and never on a guessed size.
    assert run_all_tests(studies, "RR", sizes).peters_p_value == pytest.approx(R_PETERS_SLOPE[2], rel=1e-9)
    assert run_all_tests(studies, "MD", sizes).peters_p_value is None
    partial = dict(sizes)
    partial.pop("t1")
    assert run_all_tests(studies, "RR", partial).peters_p_value is None
    assert peters_test(studies[:9], sizes) == {}


def test_trim_and_fill_accepts_auto_side() -> None:
    n_missing, adjusted, lower, upper = trim_and_fill(_studies(10), "MD", side="auto")

    assert n_missing >= 0
    assert math.isfinite(adjusted)
    assert lower <= adjusted <= upper
