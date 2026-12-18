"""Deterministic draft plus human adjudication for method-specific certainty."""
from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import json
import math
import threading

from new_meta.core.imprecision import imprecision_assessment, imprecision_rationale
from new_meta.engines.meta_engine import Z_975
from new_meta.core.result_rob import load_effective_rob_assessments
from new_meta.core.rob_policy import normalize_rob_judgment
from new_meta.schemas.method_certainty import (
    CertaintyDomainRating,
    MethodCertaintyAssessment,
    MethodCertaintyDomain,
    MethodCertaintyOutcome,
    MethodCertaintyStatus,
)
from new_meta.schemas.method_policy import MethodPlan, ReviewFamily
from new_meta.schemas.phase_result import NextAction
from new_meta.schemas.risk_of_bias import RoBAssessmentStatus
from new_meta.schemas.synthesis_result import SynthesisResultEnvelope


class MethodCertaintyConflictError(RuntimeError):
    pass


_LOCK = threading.RLock()


def build_method_certainty_draft(project) -> MethodCertaintyAssessment:
    plan = MethodPlan.model_validate(project.load_json("method_plan.json", subdir="analysis"))
    synthesis_payload = project.load_json("synthesis_result.json", subdir="analysis")
    synthesis = SynthesisResultEnvelope.model_validate(synthesis_payload)
    synthesis_fingerprint = synthesis_result_fingerprint(synthesis_payload)
    method_result = project.load_json("method_result.json", subdir="analysis") or {}
    ledger_head_hash = str(method_result.get("input_ledger_head_hash") or "")
    assessments = load_effective_rob_assessments(project, [])
    completed = {
        item.result_id: item
        for item in assessments
        if getattr(item, "is_result_specific", False)
        and getattr(item, "assessment_status", None) in {
            RoBAssessmentStatus.COMPLETE,
            RoBAssessmentStatus.ADJUDICATED,
        }
    }
    risk_of_bias_fingerprint = _risk_of_bias_fingerprint(
        completed,
        synthesis.input_result_ids,
    )
    existing_payload = project.load_json("method_certainty.json", subdir="analysis")
    if existing_payload:
        existing = MethodCertaintyAssessment.model_validate(existing_payload)
        if (
            existing.status is MethodCertaintyStatus.COMPLETED
            and existing.plan_fingerprint == plan.plan_fingerprint
            and existing.input_result_ids == synthesis.input_result_ids
            and existing.synthesis_fingerprint == synthesis_fingerprint
            and existing.input_ledger_head_hash == ledger_head_hash
            and existing.risk_of_bias_fingerprint == risk_of_bias_fingerprint
        ):
            return existing
    judgments = [
        str(completed[result_id].overall_judgment or "")
        for result_id in synthesis.input_result_ids
        if result_id in completed
    ]
    risk_rating = _risk_of_bias_rating(judgments, required=len(synthesis.input_result_ids))
    if plan.family is ReviewFamily.INTERVENTION_RCT:
        draft = _build_rct_certainty(
            plan=plan,
            synthesis=synthesis,
            completed=completed,
            judgments=judgments,
            risk_rating=risk_rating,
        )
    elif plan.family is ReviewFamily.NETWORK_META:
        draft = _build_network_certainty(
            plan=plan,
            synthesis=synthesis,
            completed=completed,
            judgments=judgments,
            risk_rating=risk_rating,
        )
    elif plan.family is ReviewFamily.DOSE_RESPONSE:
        draft = _build_dose_response_certainty(
            plan=plan,
            synthesis=synthesis,
            completed=completed,
            judgments=judgments,
            risk_rating=risk_rating,
        )
    elif plan.family is ReviewFamily.IPD_META:
        draft = _build_ipd_certainty(
            plan=plan,
            synthesis=synthesis,
            completed=completed,
            judgments=judgments,
            risk_rating=risk_rating,
        )
    elif plan.family is ReviewFamily.PREVALENCE_INCIDENCE:
        draft = _build_prevalence_certainty(
            plan=plan,
            synthesis=synthesis,
            completed=completed,
            judgments=judgments,
            risk_rating=risk_rating,
        )
    elif plan.family is ReviewFamily.DIAGNOSTIC_ACCURACY:
        draft = _build_dta_certainty(
            plan=plan,
            synthesis=synthesis,
            completed=completed,
            judgments=judgments,
            risk_rating=risk_rating,
        )
    elif plan.family is ReviewFamily.INTERVENTION_NRSI:
        draft = _build_nrsi_certainty(
            plan=plan,
            synthesis=synthesis,
            completed=completed,
            judgments=judgments,
            risk_rating=risk_rating,
        )
    elif plan.family is ReviewFamily.PROGNOSTIC_FACTOR:
        draft = _build_prognostic_certainty(
            plan=plan,
            synthesis=synthesis,
            completed=completed,
            judgments=judgments,
            risk_rating=risk_rating,
        )
    elif plan.family is ReviewFamily.PREDICTION_MODEL:
        draft = _build_prediction_certainty(
            plan=plan,
            synthesis=synthesis,
            completed=completed,
            judgments=judgments,
            risk_rating=risk_rating,
        )
    else:
        raise ValueError(f"certainty compiler is not implemented for {plan.family.value}")
    draft = draft.model_copy(update={
        "revision": 0,
        "synthesis_fingerprint": synthesis_fingerprint,
        "input_ledger_head_hash": ledger_head_hash,
        "risk_of_bias_fingerprint": risk_of_bias_fingerprint,
        "adjudicated_by": "",
        "adjudication_reason": "",
    })
    project.save_json("method_certainty.json", draft, subdir="analysis")
    return draft


def synthesis_result_fingerprint(payload: dict) -> str:
    """Return a stable content identity for the exact synthesis being graded."""
    return hashlib.sha256(
        json.dumps(
            payload,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        ).encode("utf-8")
    ).hexdigest()


def _risk_of_bias_fingerprint(completed: dict, input_result_ids: list[str]) -> str:
    payload = [
        (
            completed[result_id].model_dump(mode="json")
            if result_id in completed
            else {"result_id": result_id, "status": "missing"}
        )
        for result_id in input_result_ids
    ]
    return hashlib.sha256(
        json.dumps(
            payload,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        ).encode("utf-8")
    ).hexdigest()


def current_result_risk_of_bias_fingerprint(project, input_result_ids: list[str]) -> str:
    """Return the identity of the currently effective result-level RoB set."""
    assessments = load_effective_rob_assessments(project, [])
    completed = {
        item.result_id: item
        for item in assessments
        if getattr(item, "is_result_specific", False)
        and getattr(item, "assessment_status", None) in {
            RoBAssessmentStatus.COMPLETE,
            RoBAssessmentStatus.ADJUDICATED,
        }
    }
    return _risk_of_bias_fingerprint(completed, input_result_ids)


def complete_method_certainty_unattended(
    project,
    assessment: MethodCertaintyAssessment | None = None,
) -> MethodCertaintyAssessment:
    """Finish an unattended run's certainty without inventing a judgement.

    A domain the code cannot compute (indirectness, a minimal important effect, the
    context of reporting bias) is recorded as *not assessed* and costs no level: a
    default downgrade is a rating nobody made, and it moved a delivered certainty by
    one to two levels in the audited run (audit-1210 W1-4a, D5-10..12). The
    outcome's certainty is then taken from the domains that were rated only, labelled
    ``assessed_domains_only`` with the unrated domains listed, so the report can say
    it is partial. Interactive runs keep presenting the choices.
    """
    current = assessment or build_method_certainty_draft(project)
    if current.status is MethodCertaintyStatus.COMPLETED:
        return current
    outcomes = []
    for outcome in current.outcomes:
        domains = []
        unrated = []
        for domain in outcome.domains:
            if domain.rating is CertaintyDomainRating.NOT_ASSESSED or domain.requires_human_judgment:
                unrated.append(domain.domain)
                domains.append(domain.model_copy(update={
                    "rating": CertaintyDomainRating.NOT_ASSESSED,
                    "rationale": (
                        "Not assessed: an unattended run has no judgement to make this rating, and no "
                        "downgrade was applied. " + domain.rationale
                    ),
                    "requires_human_judgment": False,
                }))
            else:
                domains.append(domain)
        outcomes.append(outcome.model_copy(update={
            "certainty": _final_certainty(
                domains,
                starting_certainty=outcome.starting_certainty,
            ),
            "certainty_basis": "assessed_domains_only" if unrated else "all_domains",
            "domains_not_assessed": unrated,
            "domains": domains,
        }))
    completed = current.model_copy(update={
        "status": MethodCertaintyStatus.COMPLETED,
        "outcomes": outcomes,
        "next_actions": [],
        "adjudicated_by": "automatic:not-assessed-no-downgrade",
        "adjudication_reason": (
            "Unattended execution: domains that need a judgement were recorded as not assessed "
            "without a downgrade; certainty counts the assessed domains only."
        ),
    })
    project.save_json("method_certainty.json", completed, subdir="analysis")
    return completed


def build_method_certainty_option_payload(
    assessment: MethodCertaintyAssessment,
) -> dict:
    """Present uncertainty as three understandable choices, not a raw form."""
    unresolved = [
        (outcome, domain)
        for outcome in assessment.outcomes
        for domain in outcome.domains
        if domain.requires_human_judgment
        or domain.rating is CertaintyDomainRating.NOT_ASSESSED
    ]
    multiple_outcomes = len(assessment.outcomes) > 1
    return {
        "decision_type": "method_certainty",
        "question": (
            "How should the context-dependent certainty domains be handled for this article?"
        ),
        "recommended_option_id": "conservative",
        "unresolved_domain_ids": [
            _certainty_override_key(outcome.outcome_id, domain.domain, multiple_outcomes)
            for outcome, domain in unresolved
        ],
        "unresolved_domains": [
            {
                "outcome_id": outcome.outcome_id,
                "outcome_label": outcome.outcome_label,
                "domain": domain.domain,
                "why_uncertain": domain.rationale,
            }
            for outcome, domain in unresolved
        ],
        "options": [
            {
                "option_id": "conservative",
                "label": "Conservative (recommended)",
                "description": (
                    "Rate unresolved domains as serious and continue; the article will state "
                    "that a conservative assumption was used."
                ),
            },
            {
                "option_id": "very_conservative",
                "label": "Very conservative",
                "description": (
                    "Rate unresolved domains as very serious, yielding the lowest defensible certainty."
                ),
            },
            {
                "option_id": "custom",
                "label": "Review each domain",
                "description": "Choose and explain a rating for every unresolved domain.",
            },
        ],
    }


def apply_method_certainty_option(
    project,
    *,
    option_id: str,
    selected_by: str,
    custom_overrides: dict | None = None,
) -> MethodCertaintyAssessment:
    """Apply one presented certainty option through the versioned adjudication path."""
    current_payload = project.load_json("method_certainty.json", subdir="analysis")
    current = (
        MethodCertaintyAssessment.model_validate(current_payload)
        if current_payload
        else build_method_certainty_draft(project)
    )
    multiple_outcomes = len(current.outcomes) > 1
    unresolved = {
        _certainty_override_key(outcome.outcome_id, item.domain, multiple_outcomes): item
        for outcome in current.outcomes
        for item in outcome.domains
        if item.requires_human_judgment
        or item.rating is CertaintyDomainRating.NOT_ASSESSED
    }
    option_id = str(option_id or "").strip().lower()
    if option_id not in {"conservative", "very_conservative", "custom"}:
        raise ValueError("unknown method certainty option")
    if option_id == "custom":
        overrides = dict(custom_overrides or {})
        reason = "User reviewed each unresolved certainty domain."
    else:
        rating = (
            CertaintyDomainRating.SERIOUS
            if option_id == "conservative"
            else CertaintyDomainRating.VERY_SERIOUS
        )
        overrides = {
            name: {
                "rating": rating.value,
                "rationale": (
                    f"User selected the {option_id.replace('_', ' ')} option because "
                    f"the decision context was not otherwise specified. {domain.rationale}"
                ),
            }
            for name, domain in unresolved.items()
        }
        reason = f"User selected the {option_id.replace('_', ' ')} certainty option."
    return save_method_certainty_adjudication(
        project,
        expected_revision=current.revision,
        adjudicated_by=str(selected_by or "user").strip() or "user",
        reason=reason,
        domain_overrides=overrides,
    )


def _build_rct_certainty(
    *, plan, synthesis, completed, judgments, risk_rating
) -> MethodCertaintyAssessment:
    estimate = synthesis.primary_estimates[0]
    if estimate.measure not in {"OR", "RR", "RD", "MD", "SMD", "HR", "IRR"}:
        raise ValueError("randomized-intervention certainty received an unsupported effect measure")
    inconsistency = _comparative_inconsistency_domain(synthesis)
    domains = [
        _risk_domain(
            risk_rating=risk_rating,
            judgments=judgments,
            required=len(synthesis.input_result_ids),
            completed=completed,
            tool="RoB 2",
        ),
        inconsistency,
        MethodCertaintyDomain(
            domain="indirectness",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale=(
                "Population, intervention variant and dose, comparator, outcome definition, and "
                "follow-up must be compared with the prespecified review question."
            ),
            requires_human_judgment=True,
        ),
        _comparative_imprecision_domain(estimate, synthesis.engine_payload),
        _publication_bias_domain(
            "Trial registration, unavailable results, selective outcome reporting, and small-study "
            "patterns require contextual assessment.",
            synthesis,
        ),
    ]
    return _certainty_assessment(
        plan=plan,
        synthesis=synthesis,
        framework="GRADE certainty for randomized intervention evidence",
        framework_note=(
            "Randomized evidence starts at high certainty. Design-aware cluster, crossover, and "
            "multi-arm handling changes the valid precision calculation but does not bypass the "
            "standard GRADE domains."
        ),
        outcomes=[_certainty_outcome(estimate, domains, starting_certainty="high")]
        + _additional_outcome_certainty(synthesis),
        action_prefix="randomized evidence",
    )


def _additional_outcome_certainty(synthesis) -> list[MethodCertaintyOutcome]:
    """A certainty row for every other outcome the review synthesized, with the domains code can rate.

    Inconsistency comes from the outcome's own studies; the domains that need the review question or a
    result-level assessment nobody prepared for this outcome are recorded as not assessed, never defaulted
    (audit-1210 D5-5, with the unattended rule of W1-4a).
    """
    from types import SimpleNamespace

    rows = []
    for extra in getattr(synthesis, "additional_syntheses", None) or []:
        if extra.status != "synthesized" or extra.estimate is None:
            continue
        evidence = SimpleNamespace(
            heterogeneity=extra.heterogeneity, n_studies=extra.n_studies,
            engine_payload={"study_effects": extra.study_effects})
        domains = [
            MethodCertaintyDomain(
                domain="risk_of_bias",
                rating=CertaintyDomainRating.NOT_ASSESSED,
                rationale="Result-level risk of bias was assessed for the primary outcome only; none was prepared for this outcome.",
                requires_human_judgment=True,
            ),
            _comparative_inconsistency_domain(evidence),
            MethodCertaintyDomain(
                domain="indirectness",
                rating=CertaintyDomainRating.NOT_ASSESSED,
                rationale=(
                    "Population, intervention variant, comparator, outcome definition and follow-up must be "
                    "compared with the prespecified review question."
                ),
                requires_human_judgment=True,
            ),
            _comparative_imprecision_domain(extra.estimate, evidence.engine_payload),
            _publication_bias_domain("Reporting bias for this outcome needs contextual assessment.", evidence),
        ]
        rows.append(_certainty_outcome(extra.estimate, domains, starting_certainty="high"))
    return rows


def _build_network_certainty(
    *, plan, synthesis, completed, judgments, risk_rating
) -> MethodCertaintyAssessment:
    if not synthesis.primary_estimates:
        raise ValueError("network certainty requires at least one network comparison")
    risk = _risk_domain(
        risk_rating=risk_rating,
        judgments=judgments,
        required=len(synthesis.input_result_ids),
        completed=completed,
        tool="RoB 2",
    )
    transitivity = synthesis.engine_payload.get("transitivity_assessment") or {}
    status = str(transitivity.get("status") or "").lower()
    if status == "adequate":
        indirectness = MethodCertaintyDomain(
            domain="indirectness_transitivity",
            rating=CertaintyDomainRating.NO_CONCERN,
            rationale=(
                "The prespecified transitivity assessment was adequate for the recorded effect "
                "modifiers; comparison-specific applicability still follows the recorded network."
            ),
            evidence=transitivity,
        )
    else:
        indirectness = MethodCertaintyDomain(
            domain="indirectness_transitivity",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale="Transitivity and comparison-specific applicability were not established.",
            evidence=transitivity,
            requires_human_judgment=True,
        )
    incoherence = _network_incoherence_domain(synthesis)
    heterogeneity = MethodCertaintyDomain(
        domain="heterogeneity",
        rating=CertaintyDomainRating.NOT_ASSESSED,
        rationale=(
            "The common between-study variance must be interpreted against clinically important "
            "effect differences for each network comparison."
        ),
        evidence=synthesis.heterogeneity,
        requires_human_judgment=True,
    )
    outcomes = []
    for estimate in synthesis.primary_estimates:
        domains = [
            risk.model_copy(deep=True),
            heterogeneity.model_copy(deep=True),
            indirectness.model_copy(deep=True),
            _comparative_imprecision_domain(estimate, synthesis.engine_payload),
            incoherence.model_copy(deep=True),
            _publication_bias_domain(
                "Across-network reporting bias and unavailable treatment comparisons require "
                "registry, missing-study, and small-study assessment."
            ),
        ]
        outcomes.append(_certainty_outcome(estimate, domains, starting_certainty="high"))
    return _certainty_assessment(
        plan=plan,
        synthesis=synthesis,
        framework="GRADE/CINeMA certainty for network meta-analysis",
        framework_note=(
            "Certainty is assessed separately for every network comparison using within-study "
            "bias, heterogeneity, indirectness/transitivity, imprecision, incoherence, and "
            "reporting-bias domains. Rankings are not certainty ratings."
        ),
        outcomes=outcomes,
        action_prefix="network evidence",
    )


def _build_dose_response_certainty(
    *, plan, synthesis, completed, judgments, risk_rating
) -> MethodCertaintyAssessment:
    estimate = synthesis.primary_estimates[0]
    randomized = bool(plan.study_designs) and all(
        "rct" in str(design).lower() or "random" in str(design).lower()
        for design in plan.study_designs
    )
    starting = "high" if randomized else "low"
    diagnostics = synthesis.engine_payload.get("diagnostics") or {}
    model_valid = bool(
        synthesis.execution_converged is not False
        and diagnostics.get("within_study_covariance") == "explicit"
        and diagnostics.get("dose_harmonization")
    )
    domains = [
        _risk_domain(
            risk_rating=risk_rating,
            judgments=judgments,
            required=len(synthesis.input_result_ids),
            completed=completed,
            tool=("RoB 2" if randomized else "design-specific risk-of-bias tool"),
        ),
        MethodCertaintyDomain(
            domain="inconsistency",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale=(
                "Between-study differences across the fitted dose-response curves require "
                "clinical interpretation on the harmonized dose scale."
            ),
            evidence={"between_study_covariance": synthesis.engine_payload.get("between_study_covariance")},
            requires_human_judgment=True,
        ),
        MethodCertaintyDomain(
            domain="indirectness",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale=(
                "Exposure definition, dose unit, reference category, population, outcome, and "
                "follow-up applicability require comparison with the protocol."
            ),
            requires_human_judgment=True,
        ),
        _comparative_imprecision_domain(estimate, synthesis.engine_payload),
        _publication_bias_domain(
            "Selective publication of dose categories, curve shapes, or adjusted models requires "
            "registry and missing-result assessment."
        ),
        MethodCertaintyDomain(
            domain="dose_model",
            rating=(
                CertaintyDomainRating.NO_CONCERN
                if model_valid
                else CertaintyDomainRating.VERY_SERIOUS
            ),
            rationale=(
                "Dose units were harmonized, within-study covariance was explicit, and the "
                "multivariate model converged."
                if model_valid
                else "The dose model lacked convergence, harmonized units, or explicit covariance."
            ),
            evidence=diagnostics,
        ),
    ]
    return _certainty_assessment(
        plan=plan,
        synthesis=synthesis,
        framework="GRADE certainty for dose-response evidence",
        framework_note=(
            f"Evidence starts at {starting} certainty according to the underlying study designs. "
            "The curve-specific appraisal adds an explicit dose-model domain without treating "
            "model fit as proof of causal certainty."
        ),
        outcomes=[_certainty_outcome(estimate, domains, starting_certainty=starting)],
        action_prefix="dose-response evidence",
    )


def _build_ipd_certainty(
    *, plan, synthesis, completed, judgments, risk_rating
) -> MethodCertaintyAssessment:
    estimate = synthesis.primary_estimates[0]
    domains = [
        _risk_domain(
            risk_rating=risk_rating,
            judgments=judgments,
            required=len(synthesis.input_result_ids),
            completed=completed,
            tool="RoB 2",
        ),
        _comparative_inconsistency_domain(synthesis),
        MethodCertaintyDomain(
            domain="indirectness",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale=(
                "Participant eligibility, treatment implementation, outcome definition, follow-up, "
                "and covariate availability require comparison with the review question."
            ),
            requires_human_judgment=True,
        ),
        _comparative_imprecision_domain(estimate, synthesis.engine_payload),
        _publication_bias_domain(
            "Unavailable trials, unavailable participant datasets, and selective provision of IPD "
            "require assessment across all eligible studies."
        ),
        MethodCertaintyDomain(
            domain="ipd_availability",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale=(
                "The analysis verifies the supplied participant rows but cannot determine whether "
                "IPD were unavailable for otherwise eligible studies."
            ),
            evidence={"n_participants": synthesis.engine_payload.get("n_participants")},
            requires_human_judgment=True,
        ),
    ]
    return _certainty_assessment(
        plan=plan,
        synthesis=synthesis,
        framework="GRADE certainty for randomized IPD meta-analysis",
        framework_note=(
            "Randomized IPD evidence starts at high certainty. Participant-level modeling can "
            "improve adjustment and interaction assessment but does not remove study bias, "
            "missing-IPD bias, indirectness, or imprecision."
        ),
        outcomes=[_certainty_outcome(estimate, domains, starting_certainty="high")],
        action_prefix="IPD evidence",
    )


def _certainty_override_key(outcome_id: str, domain: str, multiple_outcomes: bool) -> str:
    return f"{outcome_id}::{domain}" if multiple_outcomes else domain


def _risk_domain(
    *, risk_rating, judgments, required: int, completed: dict, tool: str
) -> MethodCertaintyDomain:
    unresolved = risk_rating is CertaintyDomainRating.NOT_ASSESSED
    return MethodCertaintyDomain(
        domain="risk_of_bias",
        rating=risk_rating,
        rationale=(
            f"Completed result-level {tool} assessments={len(judgments)}/{required}; "
            f"judgments={judgments or ['missing']}."
        ),
        evidence={
            "completed_result_ids": sorted(completed),
            "required_result_count": required,
            "judgments": list(judgments),
            "tool": tool,
        },
        requires_human_judgment=unresolved,
    )


def _study_effects(synthesis) -> list[tuple[float, float]] | None:
    """(effect, variance) of each pooled study on the analysis scale (null = 0), when the payload carries them."""
    payload = synthesis.engine_payload or {}
    rows: list[tuple[float, float]] = []
    studies = (payload.get("primary_outcome") or {}).get("studies")
    if isinstance(studies, list):
        rows = [(float(s["yi"]), float(s["vi"])) for s in studies if isinstance(s, dict) and s.get("vi")]
    elif isinstance(payload.get("study_effects"), list):
        rows = [
            (float(s["analysis_effect"]), float(s["variance"]))
            for s in payload["study_effects"]
            if isinstance(s, dict) and s.get("variance")
        ]
    return rows if len(rows) >= 2 else None


def _comparative_inconsistency_domain(synthesis) -> MethodCertaintyDomain:
    """Inconsistency from I-squared, the direction of the study estimates and the overlap of their intervals.

    GRADE (Guyatt et al. 2011, J Clin Epidemiol 64:1294; Cochrane Handbook 14.2.2) asks for
    widely varying point estimates, poorly overlapping confidence intervals and a large
    I-squared together; I-squared alone overstates inconsistency when every study points the
    same way (it grows with precision). The I-squared band (<= 40 / <= 75 / above) is capped at
    "serious" when all study estimates are on one side of the null, and at "no concern" when,
    in addition, the 95% intervals of all studies share a common region (audit-1210 D5-13).
    """
    i_squared = synthesis.heterogeneity.get("i_squared")
    if i_squared is None or synthesis.n_studies < 2:
        return MethodCertaintyDomain(
            domain="inconsistency",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale="Between-study inconsistency was not estimable from fewer than two studies.",
            evidence=synthesis.heterogeneity,
            requires_human_judgment=True,
        )
    value = float(i_squared)
    rating = (
        CertaintyDomainRating.NO_CONCERN
        if value <= 40.0
        else CertaintyDomainRating.SERIOUS
        if value <= 75.0
        else CertaintyDomainRating.VERY_SERIOUS
    )
    evidence = {**synthesis.heterogeneity, "n_studies": synthesis.n_studies}
    note = ""
    rows = _study_effects(synthesis)
    if rows is not None and rating is not CertaintyDomainRating.NO_CONCERN:
        same_direction = all(y > 0 for y, _ in rows) or all(y < 0 for y, _ in rows)
        common_region = max(y - Z_975 * v ** 0.5 for y, v in rows) <= min(y + Z_975 * v ** 0.5 for y, v in rows)
        evidence.update({"same_direction": same_direction, "intervals_share_common_region": common_region})
        if same_direction and common_region:
            rating, note = CertaintyDomainRating.NO_CONCERN, (
                " All study estimates point the same way and their intervals overlap, so the I-squared alone "
                "is not read as inconsistency."
            )
        elif same_direction:
            capped = CertaintyDomainRating.SERIOUS
            if rating is CertaintyDomainRating.VERY_SERIOUS:
                rating, note = capped, " All study estimates point the same way, so at most one level."
    return MethodCertaintyDomain(
        domain="inconsistency",
        rating=rating,
        rationale=(
            f"I-squared was {value:.1f}% across {synthesis.n_studies} independent study units; "
            "the rating reflects statistical inconsistency, with clinical sources described separately." + note
        ),
        evidence=evidence,
    )


_RATING_ENUM = {
    "no concern": CertaintyDomainRating.NO_CONCERN, "serious": CertaintyDomainRating.SERIOUS,
    "very serious": CertaintyDomainRating.VERY_SERIOUS, "not assessed": CertaintyDomainRating.NOT_ASSESSED,
}


def _comparative_imprecision_domain(estimate, payload=None) -> MethodCertaintyDomain:
    """The shared GRADE imprecision rule (core/imprecision.py), the same one the pairwise GRADE profile uses.

    It needs the contributing participants (and, for an OIS, the control event rate) from the engine payload; without
    them the domain stays not assessed and says why. A comparison with a minimal important effect remains the
    reviewer's judgment."""
    payload = payload if isinstance(payload, dict) else {}
    assessment = imprecision_assessment(
        effect_measure=estimate.measure, ci_lower=estimate.ci_lower, ci_upper=estimate.ci_upper,
        total_participants=payload.get("total_participants"),
        control_event_rate=payload.get("control_event_rate"),
        decision_threshold=payload.get("decision_threshold"),
    )
    return MethodCertaintyDomain(
        domain="imprecision",
        rating=_RATING_ENUM[assessment["rating"]],
        rationale=imprecision_rationale(assessment) + (
            " Comparing the interval with a prespecified minimal important effect or decision threshold "
            "remains the reviewer's judgment."),
        evidence={
            "measure": estimate.measure,
            "ci": [estimate.ci_lower, estimate.ci_upper],
            "prediction_interval": [estimate.prediction_lower, estimate.prediction_upper],
            "reason": assessment["reason"],
            "total_participants": assessment["details"]["total_n"],
            "ois": assessment["details"]["ois"],
            "ois_status": assessment["details"]["ois_status"],
        },
        requires_human_judgment=True,
    )


def _publication_bias_domain(rationale: str, synthesis=None) -> MethodCertaintyDomain:
    """Reporting bias: the Egger test when the pooled outcome has at least ten studies, else not assessed.

    The small-study test is the one part of this domain code can compute (Cochrane Handbook
    13.3.5.4: funnel-plot tests need ten or more studies); registration, unavailable results and
    selective reporting still need a reader. A test below p = 0.10 is a signal of small-study
    effects and costs one level; otherwise the domain stays not assessed or, with a test that did
    not signal, is reported as no concern *from the test only* (audit-1210 D5-10).
    """
    bias = ((synthesis.engine_payload or {}).get("publication_bias") if synthesis is not None else None) or {}
    egger_p = bias.get("egger_p_value")
    if synthesis is not None and synthesis.n_studies >= 10 and egger_p is not None and math.isfinite(float(egger_p)):
        signalled = float(egger_p) < 0.10
        return MethodCertaintyDomain(
            domain="publication_bias",
            rating=CertaintyDomainRating.SERIOUS if signalled else CertaintyDomainRating.NO_CONCERN,
            rationale=(
                f"Egger's regression test over {synthesis.n_studies} studies gave p = {float(egger_p):.4f}"
                + (" (a small-study effect signal). " if signalled else " (no small-study signal). ")
                + "Registration, unavailable results and selective outcome reporting were not assessed by code."
            ),
            evidence={"egger_p_value": float(egger_p), "n_studies": synthesis.n_studies},
        )
    return MethodCertaintyDomain(
        domain="publication_bias",
        rating=CertaintyDomainRating.NOT_ASSESSED,
        rationale=rationale + (
            " Fewer than ten studies: a small-study test is not valid."
            if synthesis is not None and synthesis.n_studies < 10 else ""
        ),
        requires_human_judgment=True,
    )


def _network_incoherence_domain(synthesis) -> MethodCertaintyDomain:
    payload = synthesis.engine_payload
    global_test = (payload.get("diagnostics") or {}).get("design_by_treatment") or {}
    global_p = global_test.get("p_value")
    splits = payload.get("node_splitting") or {}
    split_p = [
        float(item["p_value"])
        for item in splits.values()
        if isinstance(item, dict) and item.get("p_value") is not None
    ]
    evidence = {"design_by_treatment": global_test, "node_splitting": splits}
    if (global_p is not None and float(global_p) < 0.05) or any(p < 0.05 for p in split_p):
        return MethodCertaintyDomain(
            domain="incoherence",
            rating=CertaintyDomainRating.SERIOUS,
            rationale="A global or local direct-versus-indirect inconsistency test was below 0.05.",
            evidence=evidence,
        )
    if global_p is not None or split_p:
        return MethodCertaintyDomain(
            domain="incoherence",
            rating=CertaintyDomainRating.NO_CONCERN,
            rationale=(
                "No global or estimable local inconsistency test was below 0.05; sparse networks "
                "may still have low power, which remains visible in the diagnostics."
            ),
            evidence=evidence,
        )
    return MethodCertaintyDomain(
        domain="incoherence",
        rating=CertaintyDomainRating.NOT_ASSESSED,
        rationale="Direct-versus-indirect incoherence was not estimable for this network geometry.",
        evidence=evidence,
        requires_human_judgment=True,
    )


def _certainty_outcome(estimate, domains, *, starting_certainty: str):
    return MethodCertaintyOutcome(
        outcome_id=estimate.estimate_id,
        outcome_label=estimate.label,
        starting_certainty=starting_certainty,
        certainty="not_assessed",
        domains=domains,
    )


def _certainty_assessment(
    *, plan, synthesis, framework: str, framework_note: str, outcomes, action_prefix: str
) -> MethodCertaintyAssessment:
    unresolved = [
        (outcome, domain)
        for outcome in outcomes
        for domain in outcome.domains
        if domain.requires_human_judgment
        or domain.rating is CertaintyDomainRating.NOT_ASSESSED
    ]
    return MethodCertaintyAssessment(
        status=(
            MethodCertaintyStatus.NEEDS_INPUT
            if unresolved
            else MethodCertaintyStatus.COMPLETED
        ),
        family=plan.family,
        framework=framework,
        framework_note=framework_note,
        plan_fingerprint=plan.plan_fingerprint,
        input_result_ids=synthesis.input_result_ids,
        outcomes=outcomes,
        next_actions=[
            NextAction(
                action_id=(
                    f"adjudicate_{outcome.outcome_id}_{domain.domain}"
                    .replace(":", "_")
                    .replace(" ", "_")
                    .lower()
                ),
                title=f"Resolve {action_prefix} {domain.domain.replace('_', ' ')}",
                description=(
                    f"{outcome.outcome_label}: {domain.rationale}"
                    if len(outcomes) > 1
                    else domain.rationale
                ),
            )
            for outcome, domain in unresolved
        ],
    )


def _build_prevalence_certainty(
    *, plan, synthesis, completed, judgments, risk_rating
) -> MethodCertaintyAssessment:
    measure = synthesis.primary_estimates[0].measure
    if measure not in {"PROP", "IR"}:
        raise ValueError("prevalence/incidence certainty requires a PROP or IR result")
    is_incidence = measure == "IR"
    estimate = synthesis.primary_estimates[0]
    if is_incidence:
        inconsistency_rating = CertaintyDomainRating.NOT_ASSESSED
        inconsistency_rationale = (
            "Clinical meaning of between-study variation in incidence rates depends on the "
            "common time unit, follow-up process, competing events, and target setting."
        )
        imprecision_rating = CertaintyDomainRating.NOT_ASSESSED
        imprecision_rationale = (
            "Confidence and prediction limits for an incidence rate require a prespecified "
            "decision context; no context-free rate-width threshold is valid."
        )
    else:
        inconsistency_rating, inconsistency_rationale = _inconsistency_rating(synthesis)
        imprecision_rating, imprecision_rationale = _imprecision_rating(synthesis)
    domains = [
        MethodCertaintyDomain(
            domain="risk_of_bias",
            rating=risk_rating,
            rationale=(
                f"Completed result-level assessments={len(judgments)}/{len(synthesis.input_result_ids)}; "
                f"judgments={judgments or ['missing']}."
            ),
            evidence={"completed_result_ids": sorted(completed)},
        ),
        MethodCertaintyDomain(
            domain="inconsistency",
            rating=inconsistency_rating,
            rationale=inconsistency_rationale,
            evidence=synthesis.heterogeneity,
            requires_human_judgment=is_incidence,
        ),
        MethodCertaintyDomain(
            domain="indirectness",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale=(
                "Applicability of populations, sampling frames, settings, outcome definitions, "
                "time periods, and person-time ascertainment requires protocol-level human judgment."
            ),
            requires_human_judgment=True,
        ),
        MethodCertaintyDomain(
            domain="imprecision",
            rating=imprecision_rating,
            rationale=imprecision_rationale,
            evidence={
                "ci_lower": estimate.ci_lower,
                "ci_upper": estimate.ci_upper,
                "total_participants": synthesis.engine_payload.get("total_participants"),
                "total_person_time": synthesis.engine_payload.get("total_person_time"),
                "time_unit": synthesis.engine_payload.get("time_unit"),
            },
            requires_human_judgment=is_incidence,
        ),
        MethodCertaintyDomain(
            domain="publication_bias",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale=(
                "Selective non-publication and missing prevalence or incidence estimates cannot be resolved "
                "from statistical asymmetry tests alone."
            ),
            requires_human_judgment=True,
        ),
    ]
    return MethodCertaintyAssessment(
        status=MethodCertaintyStatus.NEEDS_INPUT,
        family=plan.family,
        framework=(
            "GRADE-adapted certainty for incidence-rate estimates"
            if is_incidence
            else "GRADE-adapted certainty for prevalence estimates"
        ),
        framework_note=(
            "Transparent adaptation for prevalence/incidence questions; this is not intervention GRADE. "
            "Context-dependent domains remain human-adjudicated."
        ),
        plan_fingerprint=plan.plan_fingerprint,
        input_result_ids=synthesis.input_result_ids,
        outcomes=[
            MethodCertaintyOutcome(
                outcome_id=estimate.estimate_id,
                outcome_label=estimate.label,
                certainty="not_assessed",
                domains=domains,
            )
        ],
        next_actions=(
            [
                NextAction(
                    action_id=f"adjudicate_{domain.domain}",
                    title=f"Adjudicate incidence {domain.domain.replace('_', ' ')}",
                    description=domain.rationale,
                )
                for domain in domains
                if domain.requires_human_judgment
            ]
            if is_incidence
            else [
                NextAction(
                    action_id="adjudicate_indirectness",
                    title="Adjudicate prevalence indirectness",
                    description="Compare population, setting, sampling frame, definition, and time period with the protocol.",
                ),
                NextAction(
                    action_id="adjudicate_publication_bias",
                    title="Adjudicate publication bias",
                    description="Review registries, missing estimates, small studies, and selective reporting evidence.",
                ),
            ]
        ),
    )


def _build_dta_certainty(
    *, plan, synthesis, completed, judgments, risk_rating
) -> MethodCertaintyAssessment:
    estimates = {item.measure: item for item in synthesis.primary_estimates}
    if not {"SENS", "SPEC"} <= set(estimates):
        raise ValueError("diagnostic certainty requires joint SENS and SPEC results")
    sensitivity = estimates["SENS"]
    specificity = estimates["SPEC"]
    human_domains = [
        MethodCertaintyDomain(
            domain="inconsistency",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale=(
                "Joint heterogeneity in sensitivity and false-positive rate must be judged "
                "against clinically meaningful consequences; no universal numerical cutoff applies."
            ),
            evidence=synthesis.heterogeneity,
            requires_human_judgment=True,
        ),
        MethodCertaintyDomain(
            domain="indirectness",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale=(
                "Applicability of patient spectrum, index-test conduct, reference standard, "
                "setting, and the common threshold requires protocol-level human judgment."
            ),
            evidence={
                "threshold": synthesis.engine_payload.get("diagnostics", {}).get("common_threshold"),
            },
            requires_human_judgment=True,
        ),
        MethodCertaintyDomain(
            domain="imprecision",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale=(
                "Sensitivity and specificity confidence limits must be compared jointly with "
                "clinical decision thresholds and the consequences of false results."
            ),
            evidence={
                "sensitivity_ci": [sensitivity.ci_lower, sensitivity.ci_upper],
                "specificity_ci": [specificity.ci_lower, specificity.ci_upper],
            },
            requires_human_judgment=True,
        ),
        MethodCertaintyDomain(
            domain="publication_bias",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale=(
                "Selective publication, threshold reporting, and omission of unusable 2x2 data "
                "cannot be resolved from an asymmetry test alone."
            ),
            requires_human_judgment=True,
        ),
    ]
    domains = [
        MethodCertaintyDomain(
            domain="risk_of_bias",
            rating=risk_rating,
            rationale=(
                f"Completed result-level QUADAS-2 assessments={len(judgments)}/"
                f"{len(synthesis.input_result_ids)}; judgments={judgments or ['missing']}."
            ),
            evidence={"completed_result_ids": sorted(completed)},
        ),
        *human_domains,
    ]
    actions = [
        NextAction(
            action_id=f"adjudicate_{domain.domain}",
            title=f"Adjudicate diagnostic-accuracy {domain.domain.replace('_', ' ')}",
            description=domain.rationale,
        )
        for domain in human_domains
    ]
    return MethodCertaintyAssessment(
        status=MethodCertaintyStatus.NEEDS_INPUT,
        family=plan.family,
        framework="GRADE certainty for diagnostic test accuracy",
        framework_note=(
            "Sensitivity and specificity are interpreted jointly. Applicability, heterogeneity, "
            "precision, and reporting-bias judgments are decision-context dependent and cannot "
            "be replaced by fixed automated thresholds."
        ),
        plan_fingerprint=plan.plan_fingerprint,
        input_result_ids=synthesis.input_result_ids,
        outcomes=[
            MethodCertaintyOutcome(
                outcome_id="summary_diagnostic_accuracy",
                outcome_label="Summary sensitivity and specificity",
                certainty="not_assessed",
                domains=domains,
            )
        ],
        next_actions=actions,
    )


def _build_nrsi_certainty(
    *, plan, synthesis, completed, judgments, risk_rating
) -> MethodCertaintyAssessment:
    estimate = synthesis.primary_estimates[0]
    if estimate.measure not in {"OR", "RR", "HR", "IRR"}:
        raise ValueError("released NRSI certainty requires an adjusted ratio measure")
    human_domains = [
        MethodCertaintyDomain(
            domain="inconsistency",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale=(
                "Statistical heterogeneity, design context, exposure definitions, and residual "
                "confounding patterns require joint human interpretation."
            ),
            evidence=synthesis.heterogeneity,
            requires_human_judgment=True,
        ),
        MethodCertaintyDomain(
            domain="indirectness",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale=(
                "Population, exposure, comparator, outcome, follow-up horizon, and adjusted "
                "estimand applicability require protocol-level human judgment."
            ),
            requires_human_judgment=True,
        ),
        MethodCertaintyDomain(
            domain="imprecision",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale=(
                "The confidence and prediction intervals must be compared with a prespecified "
                "decision threshold; no context-free ratio-width cutoff is valid."
            ),
            evidence={
                "ci": [estimate.ci_lower, estimate.ci_upper],
                "prediction_interval": [estimate.prediction_lower, estimate.prediction_upper],
            },
            requires_human_judgment=True,
        ),
        MethodCertaintyDomain(
            domain="publication_bias",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale=(
                "Selective publication and selective choice among adjusted models require review "
                "of protocols, analysis plans, registries, and missing estimates."
            ),
            requires_human_judgment=True,
        ),
    ]
    domains = [
        MethodCertaintyDomain(
            domain="risk_of_bias",
            rating=risk_rating,
            rationale=(
                f"Completed result-level ROBINS-I assessments={len(judgments)}/"
                f"{len(synthesis.input_result_ids)}; judgments={judgments or ['missing']}."
            ),
            evidence={"completed_result_ids": sorted(completed)},
        ),
        *human_domains,
    ]
    return MethodCertaintyAssessment(
        status=MethodCertaintyStatus.NEEDS_INPUT,
        family=plan.family,
        framework="GRADE certainty for adjusted non-randomized intervention evidence",
        framework_note=(
            "The draft starts at low certainty for observational evidence. ROBINS-I and GRADE "
            "address different judgments; pooling adjusted estimates does not eliminate residual confounding."
        ),
        plan_fingerprint=plan.plan_fingerprint,
        input_result_ids=synthesis.input_result_ids,
        outcomes=[
            MethodCertaintyOutcome(
                outcome_id=estimate.estimate_id,
                outcome_label=estimate.label,
                starting_certainty="low",
                certainty="not_assessed",
                domains=domains,
            )
        ],
        next_actions=[
            NextAction(
                action_id=f"adjudicate_{domain.domain}",
                title=f"Adjudicate adjusted-evidence {domain.domain.replace('_', ' ')}",
                description=domain.rationale,
            )
            for domain in human_domains
        ],
    )


def _build_prognostic_certainty(
    *, plan, synthesis, completed, judgments, risk_rating
) -> MethodCertaintyAssessment:
    estimate = synthesis.primary_estimates[0]
    if estimate.measure not in {"OR", "RR", "HR"}:
        raise ValueError("released prognostic certainty requires an adjusted ratio measure")
    human_domains = [
        MethodCertaintyDomain(
            domain="inconsistency",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale=(
                "Heterogeneity in factor measurement, clinical case mix, model specification, "
                "and association magnitude requires human interpretation at the common horizon."
            ),
            evidence=synthesis.heterogeneity,
            requires_human_judgment=True,
        ),
        MethodCertaintyDomain(
            domain="indirectness",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale=(
                "Population, prognostic-factor definition, outcome, treatment context, and time "
                "horizon must be compared with the protocol."
            ),
            requires_human_judgment=True,
        ),
        MethodCertaintyDomain(
            domain="imprecision",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale=(
                "Confidence and prediction limits require a prespecified prognostic decision "
                "context; a context-free ratio-width cutoff is not valid."
            ),
            evidence={
                "ci": [estimate.ci_lower, estimate.ci_upper],
                "prediction_interval": [estimate.prediction_lower, estimate.prediction_upper],
            },
            requires_human_judgment=True,
        ),
        MethodCertaintyDomain(
            domain="publication_bias",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale=(
                "Selective publication and selective reporting among prognostic models require "
                "protocol, registry, and missing-estimate review."
            ),
            requires_human_judgment=True,
        ),
    ]
    domains = [
        MethodCertaintyDomain(
            domain="risk_of_bias",
            rating=risk_rating,
            rationale=(
                f"Completed result-level QUIPS assessments={len(judgments)}/"
                f"{len(synthesis.input_result_ids)}; judgments={judgments or ['missing']}."
            ),
            evidence={"completed_result_ids": sorted(completed)},
        ),
        *human_domains,
    ]
    return MethodCertaintyAssessment(
        status=MethodCertaintyStatus.NEEDS_INPUT,
        family=plan.family,
        framework="GRADE certainty for prognostic-factor evidence",
        framework_note=(
            "The draft starts at low certainty and complements, but does not replace, QUIPS. "
            "The pooled association is not a prediction model and not a randomized treatment effect."
        ),
        plan_fingerprint=plan.plan_fingerprint,
        input_result_ids=synthesis.input_result_ids,
        outcomes=[
            MethodCertaintyOutcome(
                outcome_id=estimate.estimate_id,
                outcome_label=estimate.label,
                starting_certainty="low",
                certainty="not_assessed",
                domains=domains,
            )
        ],
        next_actions=[
            NextAction(
                action_id=f"adjudicate_{domain.domain}",
                title=f"Adjudicate prognostic {domain.domain.replace('_', ' ')}",
                description=domain.rationale,
            )
            for domain in human_domains
        ],
    )


def _build_prediction_certainty(
    *, plan, synthesis, completed, judgments, risk_rating
) -> MethodCertaintyAssessment:
    estimate = synthesis.primary_estimates[0]
    if estimate.measure not in {"C_STATISTIC", "OE_RATIO", "CALIBRATION_SLOPE"}:
        raise ValueError(
            "released prediction certainty requires a C_STATISTIC, OE_RATIO, or "
            "CALIBRATION_SLOPE result"
        )
    is_oe = estimate.measure == "OE_RATIO"
    is_slope = estimate.measure == "CALIBRATION_SLOPE"
    human_domains = [
        MethodCertaintyDomain(
            domain="inconsistency",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale=(
                (
                    "Variation in calibration-in-the-large, baseline outcome risk, case mix, "
                    "and validation conduct must be interpreted for transportability."
                )
                if is_oe
                else (
                    "Variation in calibration slope, case mix, predictor effects, and validation "
                    "conduct must be interpreted for transportability."
                )
                if is_slope
                else (
                    "Variation in discrimination, case mix, outcome incidence, and validation "
                    "conduct must be interpreted for transportability."
                )
            ),
            evidence=synthesis.heterogeneity,
            requires_human_judgment=True,
        ),
        MethodCertaintyDomain(
            domain="indirectness",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale=(
                "Population, setting, exact model version, predictor measurement, outcome, and "
                "time horizon require applicability judgment."
            ),
            requires_human_judgment=True,
        ),
        MethodCertaintyDomain(
            domain="imprecision",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale=(
                "Confidence and prediction intervals must be judged against a prespecified "
                + (
                    "clinically acceptable departure from the ideal O:E ratio of 1 and intended use."
                    if is_oe
                    else (
                        "clinically acceptable departure from the ideal calibration slope of 1 "
                        "and intended use."
                    )
                    if is_slope
                    else "discrimination threshold and intended use."
                )
            ),
            evidence={
                "ci": [estimate.ci_lower, estimate.ci_upper],
                "prediction_interval": [estimate.prediction_lower, estimate.prediction_upper],
            },
            requires_human_judgment=True,
        ),
        MethodCertaintyDomain(
            domain="publication_bias",
            rating=CertaintyDomainRating.NOT_ASSESSED,
            rationale=(
                "Unpublished validations and selective reporting of favorable performance metrics "
                "require registry and missing-study review."
            ),
            requires_human_judgment=True,
        ),
    ]
    domains = [
        MethodCertaintyDomain(
            domain="risk_of_bias",
            rating=risk_rating,
            rationale=(
                f"Completed result-level PROBAST assessments={len(judgments)}/"
                f"{len(synthesis.input_result_ids)}; judgments={judgments or ['missing']}."
            ),
            evidence={"completed_result_ids": sorted(completed)},
        ),
        *human_domains,
        MethodCertaintyDomain(
            domain="performance_completeness",
            rating=CertaintyDomainRating.VERY_SERIOUS,
            rationale=(
                (
                    "Only calibration-in-the-large was synthesized. Calibration slope or curves, "
                    "discrimination, and clinical utility were not synthesized, so the result "
                    "cannot support a deployment recommendation."
                )
                if is_oe
                else (
                    "Only calibration slope was synthesized. Calibration-in-the-large, "
                    "discrimination, and clinical utility were not synthesized, so the result "
                    "cannot support a deployment recommendation."
                )
                if is_slope
                else (
                    "Only discrimination was synthesized. Calibration and clinical utility were "
                    "not synthesized, so the result cannot support a deployment recommendation."
                )
            ),
            evidence={"synthesized_metrics": [estimate.measure]},
        ),
    ]
    return MethodCertaintyAssessment(
        status=MethodCertaintyStatus.NEEDS_INPUT,
        family=plan.family,
        framework="PROBAST-informed certainty appraisal for prediction performance",
        framework_note=(
            "This transparent appraisal is not GRADE and is not a validated replacement for a "
            "prediction-model-specific certainty instrument. It separates bias, applicability, "
            "uncertainty, reporting bias, and performance completeness."
        ),
        plan_fingerprint=plan.plan_fingerprint,
        input_result_ids=synthesis.input_result_ids,
        outcomes=[
            MethodCertaintyOutcome(
                outcome_id=estimate.estimate_id,
                outcome_label=estimate.label,
                starting_certainty="low",
                certainty="not_assessed",
                domains=domains,
            )
        ],
        next_actions=[
            NextAction(
                action_id=f"adjudicate_{domain.domain}",
                title=f"Adjudicate prediction {domain.domain.replace('_', ' ')}",
                description=domain.rationale,
            )
            for domain in human_domains
        ],
    )


def save_method_certainty_adjudication(
    project,
    *,
    expected_revision: int,
    adjudicated_by: str,
    reason: str,
    domain_overrides: dict,
) -> MethodCertaintyAssessment:
    if not str(adjudicated_by or "").strip():
        raise ValueError("adjudicated_by is required")
    if not str(reason or "").strip():
        raise ValueError("adjudication reason is required")
    lock_path = project.get_path("method_certainty_adjudications.json.lock", subdir="analysis")
    with _locked(lock_path):
        current_payload = project.load_json("method_certainty.json", subdir="analysis")
        current = (
            MethodCertaintyAssessment.model_validate(current_payload)
            if current_payload
            else build_method_certainty_draft(project)
        )
        if current.revision != int(expected_revision):
            raise MethodCertaintyConflictError(
                f"stale method certainty revision: expected {expected_revision}, current {current.revision}"
            )
        multiple_outcomes = len(current.outcomes) > 1
        normalized_overrides = {}
        required = set()
        for outcome in current.outcomes:
            for domain in outcome.domains:
                key = _certainty_override_key(
                    outcome.outcome_id,
                    domain.domain,
                    multiple_outcomes,
                )
                if (
                    domain.requires_human_judgment
                    or domain.rating is CertaintyDomainRating.NOT_ASSESSED
                ):
                    required.add(key)
                override = domain_overrides.get(key)
                if override is None:
                    # A plain domain key intentionally applies the same decision to
                    # every network comparison; comparison-specific keys take priority.
                    override = domain_overrides.get(domain.domain)
                if override is not None:
                    normalized_overrides[key] = override
        if not required <= set(normalized_overrides):
            missing = sorted(required - set(normalized_overrides))
            raise ValueError(
                "certainty decisions are required for: " + ", ".join(missing)
            )
        outcomes = []
        for outcome in current.outcomes:
            domains = []
            for domain in outcome.domains:
                key = _certainty_override_key(
                    outcome.outcome_id,
                    domain.domain,
                    multiple_outcomes,
                )
                override = normalized_overrides.get(key)
                if not override:
                    domains.append(domain)
                    continue
                rating = CertaintyDomainRating(str(override.get("rating") or ""))
                rationale = str(override.get("rationale") or "").strip()
                if rating is CertaintyDomainRating.NOT_ASSESSED or not rationale:
                    raise ValueError(
                        f"completed {key} decision requires rating and rationale"
                    )
                domains.append(domain.model_copy(update={
                    "rating": rating,
                    "rationale": rationale,
                    "requires_human_judgment": False,
                }))
            if any(item.rating is CertaintyDomainRating.NOT_ASSESSED for item in domains):
                raise ValueError("all certainty domains must be assessed before completion")
            outcomes.append(outcome.model_copy(update={
                "certainty": _final_certainty(
                    domains,
                    starting_certainty=outcome.starting_certainty,
                ),
                "domains": domains,
            }))
        completed = current.model_copy(update={
            "revision": current.revision + 1,
            "status": MethodCertaintyStatus.COMPLETED,
            "outcomes": outcomes,
            "next_actions": [],
            "adjudicated_by": str(adjudicated_by).strip(),
            "adjudication_reason": str(reason).strip(),
        })
        manifest = project.load_json("method_certainty_adjudications.json", subdir="analysis") or {
            "schema_version": 1,
            "current_revision": 0,
            "history": [],
        }
        manifest["current_revision"] = completed.revision
        manifest.setdefault("history", []).append({
            "revision": completed.revision,
            "adjudicated_by": completed.adjudicated_by,
            "reason": completed.adjudication_reason,
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "assessment": completed.model_dump(mode="json"),
        })
        project.save_json("method_certainty.json", completed, subdir="analysis")
        project.save_json("method_certainty_adjudications.json", manifest, subdir="analysis")
        return completed


def _risk_of_bias_rating(judgments: list[str], *, required: int) -> CertaintyDomainRating:
    """Risk-of-bias rating from the result-level overall judgments.

    A result judged high risk is known whether or not the others are assessed yet, so
    one high judgment rates the domain very serious (the rating can only get worse, never
    better, with the missing ones); otherwise a missing or unrated judgment leaves it not
    assessed instead of guessing (audit-1210 W1-1, D5-11).
    """
    levels = {normalize_rob_judgment(item) for item in judgments}
    if "high" in levels:
        return CertaintyDomainRating.VERY_SERIOUS
    if len(judgments) != required or "unknown" in levels:
        return CertaintyDomainRating.NOT_ASSESSED
    if "some_concerns" in levels:
        return CertaintyDomainRating.SERIOUS
    return CertaintyDomainRating.NO_CONCERN


def _inconsistency_rating(synthesis) -> tuple[CertaintyDomainRating, str]:
    estimate = synthesis.primary_estimates[0]
    if estimate.prediction_lower is None or estimate.prediction_upper is None:
        return CertaintyDomainRating.NOT_ASSESSED, "A prediction interval was not estimable."
    width = estimate.prediction_upper - estimate.prediction_lower
    rating = (
        CertaintyDomainRating.VERY_SERIOUS if width > 0.75
        else CertaintyDomainRating.SERIOUS if width > 0.40
        else CertaintyDomainRating.NO_CONCERN
    )
    return rating, f"Prediction-interval width on the proportion scale={width:.4f}."


def _imprecision_rating(synthesis) -> tuple[CertaintyDomainRating, str]:
    """A proportion's imprecision against a declared decision threshold, or not assessed.

    The former context-free cut-offs (interval width above 0.15 / 0.30, fewer than 100 / 300 participants) had no
    source: a 2% prevalence with an interval 0.10 wide passed as "no concern". Without a declared threshold the
    domain is not assessed (W2-1)."""
    estimate = synthesis.primary_estimates[0]
    payload = synthesis.engine_payload if isinstance(synthesis.engine_payload, dict) else {}
    threshold = payload.get("decision_threshold")
    if threshold is None:
        return CertaintyDomainRating.NOT_ASSESSED, (
            "No decision threshold was declared for this proportion; imprecision needs one and no context-free "
            "interval width or sample-size cut-off is used.")
    assessment = imprecision_assessment(
        effect_measure="PROP", ci_lower=estimate.ci_lower, ci_upper=estimate.ci_upper,
        total_participants=payload.get("total_participants"), decision_threshold=threshold,
    )
    if assessment["reason"] == "ois_not_computable":
        # For a proportion against a threshold, an interval that excludes it is the whole criterion.
        return CertaintyDomainRating.NO_CONCERN, imprecision_rationale({**assessment, "rating": "no concern"})
    return _RATING_ENUM[assessment["rating"]], imprecision_rationale(assessment)


def _final_certainty(
    domains: list[MethodCertaintyDomain], *, starting_certainty: str = "high"
) -> str:
    penalty = sum(
        2 if item.rating is CertaintyDomainRating.VERY_SERIOUS
        else 1 if item.rating is CertaintyDomainRating.SERIOUS
        else 0
        for item in domains
    )
    levels = {4: "high", 3: "moderate", 2: "low", 1: "very_low"}
    start = {value: key for key, value in levels.items()}.get(starting_certainty, 4)
    return levels[max(1, start - penalty)]


@contextmanager
def _locked(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with _LOCK:
        with path.open("a+") as handle:
            try:
                import fcntl

                fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
            except (ImportError, OSError):
                fcntl = None
            try:
                yield
            finally:
                if fcntl is not None:
                    try:
                        fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
                    except OSError:
                        pass
