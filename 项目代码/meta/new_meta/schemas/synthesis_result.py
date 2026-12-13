"""Review-family-neutral result contract for reporting, APIs, and packages."""
from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field

from new_meta.schemas.method_policy import MethodExecutionResult, MethodPlan, ReviewFamily
from new_meta.schemas.meta_result import PoolingMethod


class SynthesisEstimate(BaseModel):
    estimate_id: str = Field(min_length=1)
    label: str = Field(min_length=1)
    measure: str = Field(min_length=1)
    scale: str = Field(min_length=1)
    unit: str = ""  # unit of a continuous estimate when the studies state one
    estimate: float
    ci_lower: float | None = None
    ci_upper: float | None = None
    prediction_lower: float | None = None
    prediction_upper: float | None = None


class AdditionalSynthesis(BaseModel):
    """The synthesis of one more outcome of the review, beside the primary analysis (audit-1210 D5-5)."""

    estimate_id: str = Field(min_length=1)
    outcome_id: str = Field(min_length=1)
    outcome_label: str = Field(min_length=1)
    timepoint: str = ""
    effect_measure: str = ""
    result_ids: list[str] = Field(default_factory=list)
    n_studies: int = Field(default=0, ge=0)
    # "synthesized", or "declined" with the reason: an outcome that could not be pooled is reported as such.
    status: str = Field(pattern=r"^(synthesized|declined)$")
    reason: str = ""
    # Set when the protocol named the outcome but no analysis set was formed for it:
    # "no_study_reported" or "too_few_studies". Left out of dumps while empty.
    reason_code: str = Field(default="", exclude_if=lambda value: not value)
    estimator: str = ""
    executed_method: PoolingMethod | None = None
    estimate: SynthesisEstimate | None = None
    heterogeneity: dict[str, Any] = Field(default_factory=dict)
    study_effects: list[dict[str, Any]] = Field(default_factory=list)


class SynthesisResultEnvelope(BaseModel):
    schema_version: int = 1
    family: ReviewFamily
    policy_version: str
    method_plan_fingerprint: str = Field(min_length=1)
    route: str
    estimator: str
    planned_estimator: str | None = None
    executed_method: PoolingMethod | None = None
    n_studies: int = Field(ge=0)
    n_participants: int | None = Field(default=None, gt=0, exclude_if=lambda value: value is None)
    input_result_ids: list[str] = Field(default_factory=list)
    primary_estimates: list[SynthesisEstimate] = Field(min_length=1)
    heterogeneity: dict[str, Any] = Field(default_factory=dict)
    diagnostics: dict[str, Any] = Field(default_factory=dict)
    execution_converged: bool | None = None
    engine_payload: dict[str, Any] = Field(default_factory=dict)
    # Left out of dumps while empty, so a stored envelope without them keeps its fingerprint.
    additional_syntheses: list[AdditionalSynthesis] = Field(
        default_factory=list, exclude_if=lambda value: not value)

    @classmethod
    def from_pairwise_meta(
        cls,
        *,
        plan: MethodPlan,
        results,
        input_result_ids: list[str],
        n_participants: int | None = None,
    ) -> "SynthesisResultEnvelope":
        primary = results.primary_outcome
        prediction = primary.prediction_interval or (None, None)
        ratio_measures = {"OR", "RR", "HR", "IRR"}
        scale = (
            "ratio"
            if primary.effect_measure in ratio_measures
            else "correlation"
            if primary.effect_measure == "COR"
            else "difference"
        )
        return cls(
            family=plan.family,
            policy_version=plan.policy_version,
            method_plan_fingerprint=plan.plan_fingerprint,
            route="pairwise_aggregate",
            estimator=(primary.tau_estimator if primary.model == "random" else "INVERSE_VARIANCE_FIXED"),
            planned_estimator=plan.primary_estimator,
            executed_method=primary.execution_metadata(),
            n_studies=primary.n_studies,
            n_participants=n_participants,
            input_result_ids=input_result_ids,
            primary_estimates=[
                SynthesisEstimate(
                    estimate_id="primary_pooled_effect",
                    label=primary.outcome_name,
                    measure=primary.effect_measure,
                    scale=scale,
                    unit=primary.unit,
                    estimate=primary.pooled_effect,
                    ci_lower=primary.ci_lower,
                    ci_upper=primary.ci_upper,
                    prediction_lower=prediction[0],
                    prediction_upper=prediction[1],
                )
            ],
            heterogeneity={
                "q": primary.q_statistic,
                "q_p_value": primary.q_p_value,
                "i_squared": primary.i_squared,
                "tau_squared": primary.tau_squared,
                "h_squared": primary.h_squared,
            },
            diagnostics={
                "model": primary.model,
                "model_decision": results.model_decision,
                "sensitivity": results.model_sensitivity,
                "leave_one_out": _leave_one_out_summary(results, primary),
                "small_study_tests": _small_study_summary(results, primary),
            },
            execution_converged=True,
            engine_payload=results.model_dump(mode="json"),
        )

    @classmethod
    def from_method_execution(cls, result: MethodExecutionResult) -> "SynthesisResultEnvelope":
        payload = dict(result.payload)
        if result.family is ReviewFamily.PREVALENCE_INCIDENCE:
            prediction = payload.get("prediction_interval") or [None, None]
            if "pooled_rate" in payload:
                estimates = [
                    SynthesisEstimate(
                        estimate_id="pooled_incidence_rate",
                        label="Pooled incidence rate",
                        measure="IR",
                        scale="incidence_rate",
                        estimate=float(payload["pooled_rate"]),
                        ci_lower=float(payload["ci_lower"]),
                        ci_upper=float(payload["ci_upper"]),
                        prediction_lower=(float(prediction[0]) if prediction[0] is not None else None),
                        prediction_upper=(float(prediction[1]) if prediction[1] is not None else None),
                    )
                ]
                heterogeneity = {
                    "tau_squared": payload.get("tau_squared"),
                    "i_squared": payload.get("i_squared_log_rate"),
                    "scale": "log incidence rate",
                    "time_unit": payload.get("time_unit"),
                }
            else:
                estimates = [
                    SynthesisEstimate(
                        estimate_id="pooled_prevalence",
                        label="Pooled prevalence",
                        measure="PROP",
                        scale="proportion",
                        estimate=float(payload["pooled_proportion"]),
                        ci_lower=float(payload["ci_lower"]),
                        ci_upper=float(payload["ci_upper"]),
                        prediction_lower=(float(prediction[0]) if prediction[0] is not None else None),
                        prediction_upper=(float(prediction[1]) if prediction[1] is not None else None),
                    )
                ]
                heterogeneity = {
                    "tau_squared": payload.get("tau_squared"),
                    "i_squared": payload.get("i_squared_logit"),
                    "scale": "logit",
                }
        elif result.family is ReviewFamily.DIAGNOSTIC_ACCURACY:
            sens_ci = payload.get("sensitivity_ci") or [None, None]
            spec_ci = payload.get("specificity_ci") or [None, None]
            estimates = [
                SynthesisEstimate(
                    estimate_id="summary_sensitivity",
                    label="Summary sensitivity",
                    measure="SENS",
                    scale="proportion",
                    estimate=float(payload["summary_sensitivity"]),
                    ci_lower=float(sens_ci[0]),
                    ci_upper=float(sens_ci[1]),
                ),
                SynthesisEstimate(
                    estimate_id="summary_specificity",
                    label="Summary specificity",
                    measure="SPEC",
                    scale="proportion",
                    estimate=float(payload["summary_specificity"]),
                    ci_lower=float(spec_ci[0]),
                    ci_upper=float(spec_ci[1]),
                ),
            ]
            heterogeneity = {
                "between_variance_sensitivity": payload.get("between_variance_sensitivity"),
                "between_variance_specificity": payload.get("between_variance_specificity"),
                "between_correlation": payload.get("between_correlation"),
                "scale": "logit",
            }
        elif result.family is ReviewFamily.DOSE_RESPONSE:
            curve = list(payload["curve"])
            target = max(curve, key=lambda item: float(item["dose"]))
            measure = str(payload["measure"])
            estimates = [
                SynthesisEstimate(
                    estimate_id="dose_response_at_maximum_observed_dose",
                    label=(
                        f"Effect at {target['dose']:g} {payload['dose_unit']} versus "
                        f"{payload['reference_dose']:g} {payload['dose_unit']}"
                    ),
                    measure=measure,
                    scale=("ratio" if measure in {"OR", "RR", "HR"} else "difference"),
                    estimate=float(target["effect"]),
                    ci_lower=float(target["ci_lower"]),
                    ci_upper=float(target["ci_upper"]),
                )
            ]
            heterogeneity = {
                "between_study_covariance": payload.get("between_study_covariance"),
                "scale": payload.get("diagnostics", {}).get("analysis_scale"),
            }
        elif result.family is ReviewFamily.NETWORK_META:
            measure = str(payload["measure"])
            estimates = [
                SynthesisEstimate(
                    estimate_id=(
                        "network_" + str(item["treatment"]).lower().replace(" ", "_")
                        + "_vs_" + str(item["comparator"]).lower().replace(" ", "_")
                    ),
                    label=f"{item['treatment']} versus {item['comparator']}",
                    measure=measure,
                    scale=("ratio" if measure in {"OR", "RR", "HR"} else "difference"),
                    estimate=float(item["effect"]),
                    ci_lower=float(item["ci_lower"]),
                    ci_upper=float(item["ci_upper"]),
                )
                for item in payload["league_table"]
            ]
            heterogeneity = {
                "tau_squared": payload.get("tau_squared"),
                "inconsistency_p": payload.get("inconsistency_p"),
                "scale": payload.get("diagnostics", {}).get("analysis_scale"),
            }
        elif result.family is ReviewFamily.IPD_META:
            prediction = payload.get("prediction_interval") or [None, None]
            measure = str(payload["effect_measure"])
            estimates = [
                SynthesisEstimate(
                    estimate_id="pooled_participant_level_treatment_effect",
                    label="Pooled participant-level treatment effect",
                    measure=measure,
                    scale=("ratio" if measure in {"OR", "HR"} else "difference"),
                    estimate=float(payload["pooled_effect"]),
                    ci_lower=float(payload["ci_lower"]),
                    ci_upper=float(payload["ci_upper"]),
                    prediction_lower=(
                        float(prediction[0]) if prediction[0] is not None else None
                    ),
                    prediction_upper=(
                        float(prediction[1]) if prediction[1] is not None else None
                    ),
                )
            ]
            heterogeneity = {
                "tau_squared": payload.get("tau_squared"),
                "i_squared": payload.get("i_squared"),
                "scale": (
                    "log ratio" if measure in {"OR", "HR"} else "mean difference"
                ),
            }
        elif result.family is ReviewFamily.INTERVENTION_RCT:
            prediction = payload.get("prediction_interval") or [None, None]
            measure = str(payload["measure"])
            estimates = [
                SynthesisEstimate(
                    estimate_id="pooled_design_aware_effect",
                    label="Pooled design-aware treatment effect",
                    measure=measure,
                    scale=("ratio" if measure in {"OR", "RR", "HR", "IRR"} else "difference"),
                    estimate=float(payload["pooled_effect"]),
                    ci_lower=float(payload["ci_lower"]),
                    ci_upper=float(payload["ci_upper"]),
                    prediction_lower=(float(prediction[0]) if prediction[0] is not None else None),
                    prediction_upper=(float(prediction[1]) if prediction[1] is not None else None),
                )
            ]
            heterogeneity = {
                "tau_squared": payload.get("tau_squared"),
                "i_squared": payload.get("i_squared"),
                "q": payload.get("q"),
                "scale": payload.get("diagnostics", {}).get("analysis_scale"),
            }
        elif result.family in {
            ReviewFamily.INTERVENTION_NRSI,
            ReviewFamily.PROGNOSTIC_FACTOR,
        }:
            prediction = payload.get("prediction_interval") or [None, None]
            measure = str(payload["measure"])
            estimates = [
                SynthesisEstimate(
                    estimate_id="pooled_adjusted_effect",
                    label="Pooled adjusted association",
                    measure=measure,
                    scale=("ratio" if measure in {"OR", "RR", "HR", "IRR"} else "difference"),
                    estimate=float(payload["pooled_effect"]),
                    ci_lower=float(payload["ci_lower"]),
                    ci_upper=float(payload["ci_upper"]),
                    prediction_lower=(float(prediction[0]) if prediction[0] is not None else None),
                    prediction_upper=(float(prediction[1]) if prediction[1] is not None else None),
                )
            ]
            heterogeneity = {
                "tau_squared": payload.get("tau_squared"),
                "i_squared": payload.get("i_squared"),
                "q": payload.get("q"),
                "scale": payload.get("diagnostics", {}).get("analysis_scale"),
            }
        elif result.family is ReviewFamily.PREDICTION_MODEL:
            prediction = payload.get("prediction_interval") or [None, None]
            metric = str(payload.get("metric") or "C_STATISTIC").upper()
            is_oe = metric == "OE_RATIO"
            is_slope = metric == "CALIBRATION_SLOPE"
            estimates = [
                SynthesisEstimate(
                    estimate_id=(
                        "pooled_observed_expected_ratio"
                        if is_oe
                        else "pooled_calibration_slope"
                        if is_slope
                        else "pooled_external_c_statistic"
                    ),
                    label=(
                        "Pooled observed-to-expected ratio"
                        if is_oe
                        else "Pooled calibration slope"
                        if is_slope
                        else "Pooled external-validation c-statistic"
                    ),
                    measure=metric,
                    scale=(
                        "ratio"
                        if is_oe
                        else "calibration_slope"
                        if is_slope
                        else "c_statistic"
                    ),
                    estimate=float(payload["pooled_performance"]),
                    ci_lower=float(payload["ci_lower"]),
                    ci_upper=float(payload["ci_upper"]),
                    prediction_lower=float(prediction[0]),
                    prediction_upper=float(prediction[1]),
                )
            ]
            heterogeneity = {
                "tau_squared": payload.get("tau_squared"),
                "i_squared": payload.get("i_squared"),
                "q": payload.get("q"),
                "scale": (
                    "log_observed_expected_ratio"
                    if is_oe
                    else "original_calibration_slope"
                    if is_slope
                    else "logit_c_statistic"
                ),
            }
        else:
            raise ValueError(
                f"method result family {result.family.value} has no synthesis-envelope mapper"
            )
        return cls(
            family=result.family,
            policy_version=result.policy_version,
            method_plan_fingerprint=result.plan_fingerprint,
            route="method_plugin",
            estimator=result.estimator,
            planned_estimator=result.planned_estimator,
            executed_method=payload.get("executed_method"),
            n_studies=int(payload.get("n_studies") or len(result.input_result_ids)),
            n_participants=payload.get("n_participants"),
            input_result_ids=result.input_result_ids,
            primary_estimates=estimates,
            heterogeneity=heterogeneity,
            diagnostics=result.diagnostics,
            execution_converged=payload.get("converged"),
            engine_payload=payload,
        )


def _leave_one_out_summary(results, primary) -> dict[str, Any]:
    """What omitting each study does to the pooled estimate, ready to quote (audit-1210 D5-9)."""
    rows = list(results.leave_one_out or [])
    if not rows:
        return {"computed": False, "reason": "fewer than three studies, or the analysis was not run"}
    low, high = min(rows, key=lambda r: r.pooled_effect), max(rows, key=lambda r: r.pooled_effect)
    null = 1.0 if primary.effect_measure in {"OR", "RR", "HR", "IRR"} else 0.0
    return {
        "computed": True,
        "n_omissions": len(rows),
        "pooled_min": low.pooled_effect, "omitted_for_min": low.excluded_study_label,
        "pooled_max": high.pooled_effect, "omitted_for_max": high.excluded_study_label,
        "every_interval_excludes_null": all(not (r.ci_lower <= null <= r.ci_upper) for r in rows),
        "same_direction_as_primary": all((r.pooled_effect - null) * (primary.pooled_effect - null) > 0 for r in rows),
        "rows": [r.model_dump(mode="json") for r in rows],
    }


def _small_study_summary(results, primary) -> dict[str, Any]:
    """The small-study tests when the outcome has the ten studies they need, else why not."""
    bias = results.publication_bias
    if primary.n_studies < 10:
        return {"computed": False, "reason": "fewer than ten studies: small-study tests are not valid"}
    if bias is None:
        return {"computed": False, "reason": "the tests were not run"}
    return {"computed": True, "egger_p_value": bias.egger_p_value, "begg_p_value": bias.begg_p_value,
            "trim_fill_missing": bias.trim_fill_missing}


def unpooled_protocol_outcome(ref: str, label: str, *, n_studies: int, result_ids: list[str],
                              issues: list[str]) -> AdditionalSynthesis:
    """A prespecified outcome that reached no analysis set is still accounted for, with its count."""
    if n_studies == 0:
        code, reason = "no_study_reported", "no included study reported an extractable result for this prespecified outcome"
    elif n_studies == 1:
        code, reason = "too_few_studies", "one included study reported it; pooling needs at least two independent studies"
    else:
        code = "no_eligible_analysis_set"
        reason = (f"{n_studies} included studies reported it, but their results formed no eligible analysis set"
                  + (": " + "; ".join(sorted(set(issues))) if issues else ""))
    return AdditionalSynthesis(
        estimate_id="additional:protocol:" + ref,
        outcome_id="protocol:" + ref,
        outcome_label=label or ref,
        result_ids=list(result_ids),
        n_studies=n_studies,
        status="declined",
        reason=reason[:400],
        reason_code=code,
    )


def additional_synthesis_from(candidate, envelope: SynthesisResultEnvelope) -> AdditionalSynthesis:
    """Condense the envelope of one extra stratum's execution."""
    estimate = envelope.primary_estimates[0]
    return AdditionalSynthesis(
        estimate_id="additional:" + candidate.candidate_id[:16],
        outcome_id=candidate.outcome_id,
        outcome_label=candidate.outcome_name,
        timepoint=candidate.timepoint,
        effect_measure=candidate.effect_measure,
        result_ids=list(candidate.result_ids),
        n_studies=envelope.n_studies,
        status="synthesized",
        estimator=envelope.estimator,
        executed_method=envelope.executed_method,
        estimate=estimate.model_copy(update={"estimate_id": "additional:" + candidate.candidate_id[:16], "label": candidate.outcome_name}),
        heterogeneity=dict(envelope.heterogeneity),
        study_effects=list(envelope.engine_payload.get("study_effects") or []),
    )


def declined_synthesis(candidate, reason: str) -> AdditionalSynthesis:
    return AdditionalSynthesis(
        estimate_id="additional:" + candidate.candidate_id[:16],
        outcome_id=candidate.outcome_id,
        outcome_label=candidate.outcome_name,
        timepoint=candidate.timepoint,
        effect_measure=candidate.effect_measure,
        result_ids=list(candidate.result_ids),
        n_studies=len(set(candidate.study_ids)),
        status="declined",
        reason=reason,
    )
