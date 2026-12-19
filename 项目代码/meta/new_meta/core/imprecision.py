"""One deterministic GRADE imprecision rule for every certainty path (W2-1).

GRADE rates imprecision in two steps (Guyatt et al. 2011, J Clin Epidemiol 64:1283, GRADE 6; Zeng et al. 2021-2022,
J Clin Epidemiol, minimally contextualised approach):

1. Does the confidence interval include the reference: no effect, or a declared decision threshold / minimal important
   difference when there is one?
2. Is the optimal information size (OIS) met? For a binary outcome the OIS is the two-group sample size that detects
   a relative risk reduction (25% unless stated) from the pooled control event rate with two-sided alpha 0.05 and
   power 0.8 (Guyatt 2011, figure 2). It is computed only when the control event rate is known; there is no fixed
   OIS constant for any measure, and no participant count is estimated from a variance.

The rating is a function of those two answers, with unknown kept distinct from negative:

- participants unknown, or no interval: ``not assessed`` (never a number made from 4 / variance);
- the interval includes the reference: ``serious``, and ``very serious`` when the OIS is also not met;
- the interval excludes the reference: ``no concern`` when the OIS is met, ``serious`` when it is not, and
  ``not assessed`` when the OIS cannot be computed (adequacy is then unconfirmed, not confirmed).

Ratings use the legacy GRADE vocabulary ("no concern", "serious", "very serious", "not assessed"); method_certainty
maps them onto its enum one to one.
"""
from __future__ import annotations

import math
from statistics import NormalDist
from typing import Any

RATIO_MEASURES = frozenset({"OR", "RR", "HR", "IRR"})
BINARY_MEASURES = frozenset({"OR", "RR", "RD"})
NOT_ASSESSED = "not assessed"
DEFAULT_RRR = 0.25


def optimal_information_size(control_event_rate: float, relative_risk_reduction: float = DEFAULT_RRR,
                             alpha: float = 0.05, power: float = 0.8) -> int:
    """Total participants (both groups) to detect a relative risk reduction from a control event rate.

    n per group = (z_{1-a/2} sqrt(2 p q) + z_{1-b} sqrt(p1 q1 + p2 q2))^2 / (p1 - p2)^2, p = (p1 + p2) / 2
    (two-proportion normal approximation, the calculation behind GRADE 6's OIS figure)."""
    if not 0 < control_event_rate < 1 or not 0 < relative_risk_reduction < 1:
        raise ValueError("the control event rate and the relative risk reduction must lie strictly between 0 and 1")
    p1 = control_event_rate
    p2 = control_event_rate * (1 - relative_risk_reduction)
    p = (p1 + p2) / 2
    z_a = NormalDist().inv_cdf(1 - alpha / 2)
    z_b = NormalDist().inv_cdf(power)
    per_group = (z_a * math.sqrt(2 * p * (1 - p)) + z_b * math.sqrt(p1 * (1 - p1) + p2 * (1 - p2))) ** 2 / (p1 - p2) ** 2
    return 2 * math.ceil(per_group - 1e-9)


def imprecision_assessment(
    *,
    effect_measure: str,
    ci_lower: float | None,
    ci_upper: float | None,
    total_participants: int | None,
    control_event_rate: float | None = None,
    decision_threshold: float | None = None,
    relative_risk_reduction: float = DEFAULT_RRR,
) -> dict[str, Any]:
    """The GRADE imprecision rating with the reason and every input it read.

    ``ci_lower``/``ci_upper`` and ``decision_threshold`` are on the reported scale (a ratio, not its log)."""
    measure = str(effect_measure or "").upper()
    details: dict[str, Any] = {
        "effect_measure": measure, "ci_lower": ci_lower, "ci_upper": ci_upper,
        "total_n": int(total_participants) if total_participants else None,
        "control_event_rate": control_event_rate, "decision_threshold": decision_threshold,
        "ois": None, "ois_status": "not_computed", "ois_assumptions": None, "crosses_reference": None,
        "reference": "threshold" if decision_threshold is not None else "null",
        "method": "GRADE 6 (Guyatt 2011): interval against the reference, then the optimal information size",
    }
    if ci_lower is None or ci_upper is None or not all(math.isfinite(float(v)) for v in (ci_lower, ci_upper)):
        return {"rating": NOT_ASSESSED, "reason": "ci_unavailable", "details": details}
    if not total_participants or int(total_participants) <= 0:
        return {"rating": NOT_ASSESSED, "reason": "participants_unknown", "details": details}
    reference = decision_threshold if decision_threshold is not None else (1.0 if measure in RATIO_MEASURES else 0.0)
    crosses = float(ci_lower) <= reference <= float(ci_upper)
    details["crosses_reference"] = crosses
    details["crosses_null"] = crosses if decision_threshold is None else None
    if measure in BINARY_MEASURES and control_event_rate is not None and 0 < control_event_rate < 1:
        ois = optimal_information_size(control_event_rate, relative_risk_reduction)
        details.update({"ois": ois, "ois_status": "met" if int(total_participants) >= ois else "not_met",
                        "ois_assumptions": {"relative_risk_reduction": relative_risk_reduction, "alpha": 0.05,
                                            "power": 0.8, "sided": 2}})
    elif measure in BINARY_MEASURES:
        details["ois_reason"] = "control_event_rate_unknown"
    else:
        details["ois_reason"] = "no_ois_rule_without_a_declared_minimal_important_difference"
    ois_status = details["ois_status"]
    if crosses:
        rating = "very serious" if ois_status == "not_met" else "serious"
        reason = "ci_includes_reference" + ("_and_ois_not_met" if ois_status == "not_met" else "")
    elif ois_status == "met":
        rating, reason = "no concern", "ci_excludes_reference_and_ois_met"
    elif ois_status == "not_met":
        rating, reason = "serious", "ois_not_met"
    else:
        rating, reason = NOT_ASSESSED, "ois_not_computable"
    return {"rating": rating, "reason": reason, "details": details}


def imprecision_rationale(assessment: dict[str, Any]) -> str:
    """One sentence that states the inputs and the reason, never a number nobody measured."""
    details = assessment["details"]
    reason = assessment["reason"]
    if reason == "ci_unavailable":
        return "Imprecision was not assessed: no confidence interval was available."
    if reason == "participants_unknown":
        return ("Imprecision was not assessed: the number of participants contributing to this outcome was not extracted, "
                "and no count is estimated from variances.")
    reference = ("the decision threshold %s" % details["decision_threshold"]) if details["reference"] == "threshold" else "no effect"
    ci = "the 95%% CI (%s to %s) %s %s" % (_short(details["ci_lower"]), _short(details["ci_upper"]),
                                           "includes" if details["crosses_reference"] else "excludes", reference)
    if details["ois_status"] == "not_computed":
        ois = "the optimal information size was not computed (%s)" % details.get("ois_reason", "no rule").replace("_", " ")
    else:
        ois = ("total N=%d %s the optimal information size of %d (control event rate %.3g, relative risk reduction %d%%, "
               "alpha 0.05, power 0.8)" % (details["total_n"], "meets" if details["ois_status"] == "met" else "is below",
                                          details["ois"], details["control_event_rate"],
                                          round(100 * details["ois_assumptions"]["relative_risk_reduction"])))
    return "Imprecision %s: %s; %s." % (assessment["rating"], ci, ois)


def _short(value: Any) -> str:
    try:
        return "%.3g" % float(value)
    except (TypeError, ValueError):
        return str(value)
