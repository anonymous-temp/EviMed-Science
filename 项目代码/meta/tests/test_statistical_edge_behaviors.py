import math

import numpy as np
import pytest

from new_meta.engines.effect_size import odds_ratio
from new_meta.engines.meta_engine import random_effects_dl, random_effects_hksj, random_effects_reml
from new_meta.engines.publication_bias import pet_peese, run_all_tests, trim_and_fill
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


def test_pet_peese_uses_ordinary_least_squares_intercept_for_pet() -> None:
    studies = _studies(10)
    result = pet_peese(studies)
    yi = np.array([s.yi for s in studies])
    se = np.array([s.se for s in studies])
    expected_intercept = np.linalg.lstsq(
        np.column_stack([np.ones(len(studies)), se]),
        yi,
        rcond=None,
    )[0][0]

    assert math.isclose(result["pet_intercept"], float(expected_intercept), rel_tol=1e-12)


def test_trim_and_fill_accepts_auto_side() -> None:
    n_missing, adjusted, lower, upper = trim_and_fill(_studies(10), "MD", side="auto")

    assert n_missing >= 0
    assert math.isfinite(adjusted)
    assert lower <= adjusted <= upper
