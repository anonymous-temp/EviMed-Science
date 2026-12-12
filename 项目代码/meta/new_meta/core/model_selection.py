"""Deterministic meta-analysis model selection and sensitivity metadata."""
from __future__ import annotations

import math
from typing import Any

from new_meta.engines import meta_engine
from new_meta.schemas.meta_result import PooledEffect, StudyEffect
from new_meta.schemas.protocol import ResearchProtocol


def primary_pooling_choice(protocol: ResearchProtocol) -> tuple[str, str]:
    """The (model, tau^2 estimator) the primary result and every sensitivity analysis use.

    A generic review defaults to random-effects REML. ``protocol.tau_estimator``
    cannot tell the schema default ("DL") from a chosen DL, so a random-effects
    protocol that reads "DL" is run with REML; HKSJ and REML are honoured.
    """
    model = "fixed" if str(getattr(protocol, "model_preference", "") or "").strip().lower() == "fixed" else "random"
    tau = str(getattr(protocol, "tau_estimator", "") or "REML").strip().upper()
    if tau not in {"DL", "REML", "HKSJ"} or (model == "random" and tau == "DL"):
        tau = "REML"
    return model, tau


def primary_pooler(protocol: ResearchProtocol) -> meta_engine.Pooler:
    """The pooling function of the primary analysis, for leave-one-out, cumulative, subgroup and secondary pooling."""
    return meta_engine.pooling_function(*primary_pooling_choice(protocol))


def build_model_decision_and_sensitivity(
    *,
    study_effects: list[StudyEffect],
    protocol: ResearchProtocol,
) -> tuple[PooledEffect, dict[str, Any], dict[str, Any]]:
    """Return primary pooled result plus auditable model-selection metadata.

    Generic reviews default to random-effects REML. A fixed-effect primary model
    is honored only when the protocol requests it, and fixed/random estimates are
    always persisted side by side for sensitivity review. Two studies are pooled
    with their own tau^2; only the prediction interval waits for a third.
    """
    if len(study_effects) < 2:
        raise ValueError("Model selection requires at least two study effects.")

    requested_model, protocol_tau = primary_pooling_choice(protocol)
    outcome = protocol.pico.outcome_primary
    fixed = meta_engine.fixed_effect(study_effects, protocol.effect_measure, outcome)
    random = meta_engine.pooling_function("random", protocol_tau)(study_effects, protocol.effect_measure, outcome)

    if requested_model == "fixed":
        primary = fixed
        reason = "fixed model selected by protocol"
    else:
        primary = random
        reason = f"random-effects {protocol_tau} requested for the primary generic synthesis; {primary.tau_estimator} tau estimation executed"
        if primary.fallback_reason == "reml_optimizer_failed":
            reason += " after REML optimization failed"

    decision = {
        "schema_version": 1,
        "primary_model": primary.model,
        "primary_engine_model": primary.model,
        "requested_model": requested_model,
        "tau_estimator": primary.tau_estimator,
        "requested_method": primary.requested_method,
        "executed_method": primary.execution_metadata().model_dump(mode="json"),
        "reason": reason,
        "k": len(study_effects),
        "generic_default": "random_REML",
    }
    sensitivity = {
        "schema_version": 1,
        "fixed": _pooled_summary(fixed),
        "random": _pooled_summary(random),
        "direction_agreement": _direction_agreement(fixed, random),
        "absolute_log_difference": _abs_log_difference(fixed, random),
        "notes": _sensitivity_notes(fixed, random),
    }
    return primary, decision, sensitivity


def _pooled_summary(result: PooledEffect) -> dict[str, Any]:
    return {
        "model": result.model,
        "tau_estimator": result.tau_estimator,
        "executed_method": result.execution_metadata().model_dump(mode="json"),
        "n_studies": result.n_studies,
        "effect_measure": result.effect_measure,
        "pooled_effect": result.pooled_effect,
        "ci_lower": result.ci_lower,
        "ci_upper": result.ci_upper,
        "p_value": result.p_value,
        "pooled_log": result.pooled_log,
        "ci_lower_log": result.ci_lower_log,
        "ci_upper_log": result.ci_upper_log,
        "i_squared": result.i_squared,
        "tau_squared": result.tau_squared,
        "prediction_interval": list(result.prediction_interval) if result.prediction_interval else None,
    }


def _direction_agreement(left: PooledEffect, right: PooledEffect) -> bool:
    if left.pooled_log is not None and right.pooled_log is not None:
        return _sign(left.pooled_log) == _sign(right.pooled_log)
    return _sign(left.pooled_effect - 1.0) == _sign(right.pooled_effect - 1.0)


def _abs_log_difference(left: PooledEffect, right: PooledEffect) -> float | None:
    if left.pooled_log is None or right.pooled_log is None:
        return None
    diff = abs(float(left.pooled_log) - float(right.pooled_log))
    return diff if math.isfinite(diff) else None


def _sign(value: float | None) -> int:
    if value is None or not math.isfinite(float(value)):
        return 0
    value = float(value)
    if value > 0:
        return 1
    if value < 0:
        return -1
    return 0


def _sensitivity_notes(fixed: PooledEffect, random: PooledEffect) -> list[str]:
    notes: list[str] = []
    if fixed.n_studies < 3:
        notes.append("With fewer than three studies the between-study variance is imprecise and no prediction interval is computed.")
    if not _direction_agreement(fixed, random):
        notes.append("Fixed-effect and random-effects point estimates differ in direction; clinical interpretation requires review.")
    elif fixed.pooled_effect and random.pooled_effect:
        notes.append("Fixed-effect and random-effects point estimates are directionally consistent.")
    return notes
