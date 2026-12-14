"""Deterministic compilers for EviMed drug evidence assessments.

The compilers validate traceability and decision boundaries. They do not
retrieve evidence, rate unobserved studies, or make clinical or procurement
decisions.
"""

import hashlib
import json
import math

from jurisdictions import same_jurisdiction


COMPILER_VERSION = "1.7.0"

SELECTION_DOMAINS = (
    "pharmaceutical_properties",
    "effectiveness",
    "safety",
    "economics",
    "appropriateness",
    "accessibility",
    "innovation",
    "other",
)
COMPREHENSIVE_DOMAINS = (
    "effectiveness",
    "safety",
    "applicability",
    "economics",
    "hta",
    "evidence_certainty",
    "innovation",
    "accessibility",
    "suitability",
    "equity",
    "other",
)
# The six dimensions of the national guidance for clinical comprehensive
# evaluation of drugs (国家卫生健康委 药品临床综合评价管理指南 2021年版试行):
# 安全性 / 有效性 / 经济性 / 创新性 / 适宜性 / 可及性, each as the domain that carries it.
GUIDANCE_DIMENSIONS = {
    "safety": "safety",
    "effectiveness": "effectiveness",
    "economics": "economics",
    "innovation": "innovation",
    "suitability": "suitability",
    "accessibility": "accessibility",
}
LABEL_DIMENSIONS = (
    "indication",
    "population",
    "dose",
    "route",
    "frequency",
    "duration",
    "formulation",
)
OFF_LABEL_EVIDENCE_TYPES = (
    "origin_country_label",
    "evidence_database",
    "clinical_guideline",
    "systematic_review",
    "randomized_trial",
    "nonrandomized_study",
    "case_report_or_series",
    "reference_work",
    "other",
)
QUALITY_APPRAISAL_TOOLS = (
    "agree_ii",
    "amstar_2",
    "jadad",
    "minors",
    "newcastle_ottawa_scale",
    "rob_2",
    "robins_i",
    "other",
)


class AssessmentInputError(ValueError):
    """Raised when an assessment cannot satisfy deterministic safety rules."""


def _has_value(arguments, field):
    value = arguments.get(field)
    if isinstance(value, str):
        return bool(value.strip())
    if isinstance(value, (list, dict)):
        return bool(value)
    return value is not None


def _gap(field, reason, blocking_for):
    return {"field": field, "reason": reason, "blockingFor": blocking_for}


def assess_requirements(tool_name, arguments):
    """Return deterministic, pre-retrieval input gaps for one drug workflow."""
    gaps = []
    if tool_name == "offlabel_evidence_packet":
        assessment_type = "off_label"
        checks = (
            ("product", "Exact product or manufacturer is needed to bind the correct label.", "exact_product_label_comparison"),
            ("jurisdiction", "Label status is jurisdiction-specific.", "label_classification"),
            ("population", "Population differences may independently make a proposed use off-label.", "population_comparison"),
            ("dose", "Dose must be compared independently with the label.", "dose_comparison"),
            ("route", "Route must be compared independently with the label.", "route_comparison"),
            ("frequency", "Frequency must be compared independently with the label.", "frequency_comparison"),
            ("duration", "Duration must be compared independently with the label.", "duration_comparison"),
            ("formulation", "Formulation must be compared independently with the label.", "formulation_comparison"),
            ("decisionDate", "A decision date is needed to freeze label and evidence versions.", "versioned_reproducibility"),
        )
    elif tool_name == "drug_selection_evaluation":
        assessment_type = "drug_selection"
        checks = (
            ("population", "Candidate comparability depends on the target population.", "candidate_comparability"),
            ("jurisdiction", "Labels, prices, access, and policy context vary by jurisdiction.", "candidate_comparability"),
            ("selectionDomains", "The scoring domains must be declared before evidence is converted into a scorecard.", "quantitative_scoring"),
            ("scoringRubric", "Item definitions, scales, weights, direction, and missing-data rules must come from a supplied rubric.", "quantitative_scoring"),
            ("scoringPolicyVersion", "A rubric or policy version is needed for reproducible scoring.", "quantitative_scoring"),
            ("decisionDate", "A decision date is needed to freeze evidence, label, and price versions.", "versioned_reproducibility"),
        )
        if "economics" in (arguments.get("selectionDomains") or []) and not _economic_context_complete(arguments.get("economicContext")):
            gaps.append(_gap(
                "economicContext",
                "Economic scoring requires currency, price date, dosage basis, duration, jurisdiction, and perspective.",
                "economic_scoring",
            ))
    elif tool_name == "comprehensive_drug_evaluation":
        assessment_type = "comprehensive_drug_evaluation"
        checks = (
            ("population", "Applicability cannot be assessed against an undefined population.", "applicability_assessment"),
            ("comparator", "Comparative value requires an explicit comparator or current standard of care.", "comparative_assessment"),
            ("outcomes", "Outcome priorities are needed to avoid post hoc evidence selection.", "effectiveness_and_safety_assessment"),
            ("jurisdiction", "Label, HTA, price, access, and policy context vary by jurisdiction.", "local_applicability"),
            ("timeHorizon", "Effectiveness, harms, and economics may change by time horizon.", "longitudinal_comparability"),
            ("decisionDate", "A decision date is needed to freeze evidence, label, and price versions.", "versioned_reproducibility"),
        )
        if arguments.get("quantitativeScoringRequested"):
            checks += (
                ("evaluationDomains", "Quantitative scoring requires declared evaluation domains.", "quantitative_scoring"),
                ("scoringRubric", "Item definitions, scales, weights, direction, and missing-data rules must come from a supplied rubric.", "quantitative_scoring"),
                ("scoringPolicyVersion", "A rubric or policy version is needed for reproducible scoring.", "quantitative_scoring"),
            )
            if "economics" in (arguments.get("evaluationDomains") or []) and not _economic_context_complete(arguments.get("economicContext")):
                gaps.append(_gap(
                    "economicContext",
                    "Economic scoring requires currency, price date, dosage basis, duration, jurisdiction, and perspective.",
                    "economic_scoring",
                ))
    else:
        raise AssessmentInputError("Unsupported assessment requirements tool %s." % tool_name)
    # The rubric may arrive as data (rubricDomains) instead of free text.
    gaps.extend(
        _gap(field, reason, blocking_for) for field, reason, blocking_for in checks
        if not _has_value(arguments, field) and not (field == "scoringRubric" and _has_value(arguments, "rubricDomains"))
    )
    fields = [item["field"] for item in gaps]
    return {
        "status": "warning" if gaps else "success",
        "summary": (
            "Identified %d user-supplied input gaps before evidence retrieval." % len(gaps)
            if gaps else "The declared decision scope is ready for evidence retrieval."
        ),
        "data": {
            "assessmentType": assessment_type,
            "readiness": "ready_with_declared_gaps" if gaps else "ready_for_retrieval",
            "canRetrieve": True,
            "missingUserInputs": gaps,
            "requestedFields": fields,
            "networkRetrievalDefault": "enabled_via_managed_gateway",
            "scoringRule": "Never convert a missing field or missing evidence item into zero.",
        },
        **({
            "warnings": ["Retrieval may continue, but the listed conclusions or scores must remain withheld until their inputs are supplied."],
            "next_actions": ["Ask the user once for the listed fields; if they decline, continue with explicit gaps and no fabricated score."],
        } if gaps else {}),
    }


def _canonical_hash(arguments):
    try:
        encoded = json.dumps(
            arguments,
            ensure_ascii=False,
            allow_nan=False,
            sort_keys=True,
            separators=(",", ":"),
        ).encode("utf-8")
    except (TypeError, ValueError) as error:
        raise AssessmentInputError("Assessment input must be finite canonical JSON.") from error
    return hashlib.sha256(encoded).hexdigest()


def _audit(arguments):
    return {
        "compiler": "evimed-drug-assessment",
        "compilerVersion": COMPILER_VERSION,
        "inputSha256": _canonical_hash(arguments),
        "automaticDecision": False,
        "humanReviewRequired": True,
    }


def _source_index(arguments):
    inventory = arguments.get("sourceInventory")
    if not isinstance(inventory, list) or not inventory:
        raise AssessmentInputError("sourceInventory is required for action=compile.")
    identifiers = set()
    for source in inventory:
        identifier = source.get("id", "").strip()
        if not identifier:
            raise AssessmentInputError("Every sourceInventory item requires an id.")
        if identifier in identifiers:
            raise AssessmentInputError("sourceInventory contains duplicate id %s." % identifier)
        identifiers.add(identifier)
    return identifiers


def _validate_rows(rows, allowed_domains, source_ids):
    if not isinstance(rows, list) or not rows:
        raise AssessmentInputError("At least one structured assessment row is required.")
    seen = set()
    for row in rows:
        domain = row["domain"]
        if domain not in allowed_domains:
            raise AssessmentInputError("Unsupported assessment domain %s." % domain)
        key = (row.get("candidate", ""), domain)
        if key in seen:
            raise AssessmentInputError("Duplicate assessment row for %s/%s." % key)
        seen.add(key)
        evidence_ids = row.get("evidenceIds", [])
        unknown = sorted(set(evidence_ids) - source_ids)
        if unknown:
            raise AssessmentInputError("Assessment references unknown evidence id %s." % unknown[0])
        if row["status"] not in ("unclear", "not_assessed") and not evidence_ids:
            raise AssessmentInputError(
                "Observed assessment %s requires at least one evidenceIds entry." % domain
            )
        for item in row.get("items", []):
            unknown = sorted(set(item.get("evidenceIds", [])) - source_ids)
            if unknown:
                raise AssessmentInputError("Assessment item references unknown evidence id %s." % unknown[0])


def _result(summary, data, arguments, warnings, next_actions):
    return {
        "status": "warning",
        "summary": summary,
        "data": {**data, "audit": _audit(arguments)},
        "sources": arguments["sourceInventory"],
        "warnings": list(dict.fromkeys(warnings)),
        "next_actions": next_actions,
    }


def _label_row_key(comparison):
    return (
        comparison["dimension"],
        _text(comparison.get("jurisdiction")),
        _text(comparison.get("product")),
        _text(comparison.get("labelVersion")),
    )


def _label_dimensions(comparisons, jurisdiction):
    """Each label axis's state for the target jurisdiction, with the rows behind it.

    Only a row of the target jurisdiction speaks for its label. A mismatch
    counts only when the label sections the axis rests on were read in full
    (labelCoverage complete): a missing page, a failed retrieval or an unstated
    coverage cannot show that the label lacks something. Rows of one axis from
    different versions or products that disagree are a conflict, shown side by
    side and never resolved by the compiler.
    """
    dimensions = {}
    for dimension in LABEL_DIMENSIONS:
        rows = [comparison for comparison in comparisons if comparison["dimension"] == dimension]
        local = [row for row in rows if jurisdiction and same_jurisdiction(row["jurisdiction"], jurisdiction)]
        foreign = [row for row in rows if row not in local]
        decided = {row["status"] for row in local if row["status"] in ("match", "mismatch")}
        unconfirmed = [
            row for row in local
            if row["status"] == "mismatch" and row.get("labelCoverage") != "complete"
        ]
        missing = []
        if not rows:
            state, reason = "not_compared", "No comparison row."
        elif not jurisdiction:
            state, reason = "no_target_jurisdiction", "No target jurisdiction was given, so no label speaks for it."
        elif not local:
            state, reason = "no_target_jurisdiction_label", (
                "Only labels of another jurisdiction were compared (%s); they do not establish the target jurisdiction's label."
                % ", ".join(sorted({row["jurisdiction"] for row in foreign}))
            )
        elif decided == {"match", "mismatch"}:
            state, reason = "conflicting", "Label versions or products of the target jurisdiction disagree on this axis."
        elif decided == {"mismatch"}:
            if len(unconfirmed) == len([row for row in local if row["status"] == "mismatch"]):
                state, reason = "mismatch_unconfirmed", (
                    "The mismatch rests on a label whose relevant sections were not read in full (labelCoverage %s); "
                    "a missing page or failed retrieval does not show the label lacks this use."
                    % ", ".join(sorted({row.get("labelCoverage") or "not stated" for row in unconfirmed}))
                )
                if any("labelCoverage" not in row for row in unconfirmed):
                    missing.append("labelCoverage")
                    reason += " Report labelCoverage as complete after reading the relevant sections in full to confirm a sourced mismatch."
            else:
                state, reason = "mismatch", None
        elif decided == {"match"}:
            state, reason = "match", None
        elif any(row["status"] == "unclear" for row in local):
            state, reason = "unclear", "The label comparison on this axis is unclear."
        else:
            state, reason = "not_assessed", None
        dimensions[dimension] = {
            "state": state,
            "reason": reason,
            "missing": missing,
            "targetJurisdictionRows": local,
            "otherJurisdictionRows": foreign,
        }
    return dimensions


def _compile_off_label(arguments):
    source_ids = _source_index(arguments)
    comparisons = arguments.get("labelComparisons")
    if not isinstance(comparisons, list) or not comparisons:
        raise AssessmentInputError("labelComparisons is required for an off-label compilation.")
    keys = set()
    for comparison in comparisons:
        key = _label_row_key(comparison)
        if key in keys:
            raise AssessmentInputError(
                "Duplicate label comparison for %s (same jurisdiction, product and label version)." % comparison["dimension"]
            )
        keys.add(key)
        evidence_ids = comparison.get("evidenceIds", [])
        unknown = sorted(set(evidence_ids) - source_ids)
        if unknown:
            raise AssessmentInputError("Label comparison references unknown evidence id %s." % unknown[0])
        if comparison["status"] in ("match", "mismatch") and not evidence_ids:
            raise AssessmentInputError("Label match or mismatch requires traceable label evidence.")
        if comparison["status"] in ("match", "mismatch") and comparison.get("labelCoverage") == "not_retrieved":
            raise AssessmentInputError(
                "A label that was not retrieved supports no match or mismatch; record the %s axis as unclear." % comparison["dimension"]
            )
    if not any(comparison["dimension"] == "indication" for comparison in comparisons):
        raise AssessmentInputError("The indication label dimension must be assessed.")

    jurisdiction = arguments.get("jurisdiction", "").strip()
    dimensions = _label_dimensions(comparisons, jurisdiction)
    states = {dimension: item["state"] for dimension, item in dimensions.items()}
    # A not_assessed axis with its rationale is a declared exclusion (listed,
    # not silently dropped); only the indication axis cannot be excluded.
    mismatches = sorted(dimension for dimension, state in states.items() if state == "mismatch")
    declared_exclusions = sorted(
        dimension for dimension, state in states.items()
        if state == "not_assessed" and dimension != "indication"
    )
    uncertain = sorted(
        dimension for dimension, state in states.items()
        if state not in ("match", "mismatch") and not (state == "not_assessed" and dimension != "indication")
    )
    conflicting = sorted(dimension for dimension, state in states.items() if state == "conflicting")
    unconfirmed = sorted(dimension for dimension, state in states.items() if state == "mismatch_unconfirmed")
    foreign_only = sorted(dimension for dimension, state in states.items() if state == "no_target_jurisdiction_label")
    if not jurisdiction:
        classification = "insufficient_for_label_classification"
    elif mismatches:
        classification = "potentially_off_label"
    elif not uncertain:
        classification = "label_concordant_preliminary"
    else:
        classification = "insufficient_for_label_classification"

    evidence_rows = arguments.get("evidenceSupportAssessments") or []
    seen_evidence_types = set()
    supporting_types = []
    mixed_types = []
    non_supporting_types = []
    unresolved_types = []
    for row in evidence_rows:
        evidence_type = row["evidenceType"]
        if evidence_type in seen_evidence_types:
            raise AssessmentInputError("Duplicate evidence-support row for %s." % evidence_type)
        seen_evidence_types.add(evidence_type)
        evidence_ids = row.get("evidenceIds", [])
        unknown = sorted(set(evidence_ids) - source_ids)
        if unknown:
            raise AssessmentInputError("Evidence-support row references unknown evidence id %s." % unknown[0])
        if row["status"] in ("supports", "mixed", "does_not_support") and not evidence_ids:
            raise AssessmentInputError("An observed evidence-support judgment requires traceable evidenceIds.")
        quality_tool = row.get("qualityAppraisalTool")
        quality_rating = row.get("qualityRating")
        if bool(quality_tool) != bool(quality_rating):
            raise AssessmentInputError("qualityAppraisalTool and qualityRating must be supplied together.")
        target = {
            "supports": supporting_types,
            "mixed": mixed_types,
            "does_not_support": non_supporting_types,
        }.get(row["status"], unresolved_types)
        target.append(evidence_type)

    evidence_support_status = "assessed_by_evidence_type" if evidence_rows else "not_assessed"
    warnings = [
        "Label status, evidence support, clinical appropriateness, and workflow authorization are independent conclusions.",
        "Workflow authorization is out of scope; this compilation cannot authorize prescribing or replace current jurisdictional label verification.",
    ]
    if not jurisdiction:
        warnings.append("Jurisdiction is unspecified; no country's label may be treated as universal.")
    if uncertain:
        warnings.append("One or more label dimensions have no comparison row or remain unclear; the label was not compared on them.")
    if foreign_only:
        warnings.append(
            "Only another jurisdiction's label was compared for %s; it is shown for reference and says nothing about the target jurisdiction's label."
            % ", ".join(foreign_only)
        )
    if unconfirmed:
        warnings.extend(
            "Label dimension %s: %s" % (dimension, dimensions[dimension]["reason"])
            for dimension in unconfirmed
        )
    if conflicting:
        warnings.append(
            "Label versions or products disagree on %s; the rows are shown side by side and no label status is concluded for those axes."
            % ", ".join(conflicting)
        )
    return _result(
        "Compiled a traceable preliminary label-dimension assessment.",
        {
            "assessmentType": "off_label",
            "classification": classification,
            "jurisdiction": jurisdiction or None,
            "mismatchDimensions": mismatches,
            "uncertainDimensions": uncertain,
            "declaredNotAssessedDimensions": declared_exclusions,
            "conflictingDimensions": conflicting,
            "unconfirmedMismatchDimensions": unconfirmed,
            "otherJurisdictionOnlyDimensions": foreign_only,
            "labelDimensions": dimensions,
            "labelComparisons": comparisons,
            "evidenceSupport": {
                "status": evidence_support_status,
                "assessments": evidence_rows,
                "supportingEvidenceTypes": sorted(supporting_types),
                "mixedEvidenceTypes": sorted(mixed_types),
                "nonSupportingEvidenceTypes": sorted(non_supporting_types),
                "unresolvedEvidenceTypes": sorted(unresolved_types),
                "overallGrade": "not_automatically_determined",
            },
            "independentAxes": {
                "regulatoryLabelStatus": classification,
                "evidenceSupport": evidence_support_status,
                "clinicalAppropriateness": "requires_clinical_review",
                "workflowAuthorization": "out_of_scope_for_scoring_agent",
            },
        },
        arguments,
        warnings,
        [
            "Verify the current official product label for the exact product and jurisdiction.",
            "Complete the evidence-support and clinical-appropriateness axes before any use decision.",
        ],
    )


def _economic_context_missing(context):
    required = (
        "currency",
        "priceDate",
        "dosageBasis",
        "treatmentDuration",
        "jurisdiction",
        "perspective",
    )
    if not isinstance(context, dict):
        return list(required)
    return [key for key in required if not str(context.get(key, "")).strip()]


def _economic_context_complete(context):
    return not _economic_context_missing(context)


def _price_date_problem(price_date, superseded_on, decision_date):
    """Why a dated price cannot stand for the decision date, or None.

    ISO dates compare as strings. A price first dated after the decision date
    did not exist then; a price that stopped applying on or before it (a
    supplier disqualified, a tender or listing replaced) no longer applied.
    Without a decision date neither can be checked, which is not a pass.
    """
    price_date = str(price_date or "").strip()
    superseded_on = str(superseded_on or "").strip()
    decision_date = str(decision_date or "").strip()
    if price_date and superseded_on and superseded_on <= price_date:
        return "price_validity_inconsistent"
    if not decision_date:
        return None
    if price_date and price_date > decision_date:
        return "price_dated_after_decision_date"
    if superseded_on and superseded_on <= decision_date:
        return "price_not_valid_at_decision_date"
    return None


PRICE_DATE_REASONS = {
    "price_validity_inconsistent": "the price stops applying on or before its own price date",
    "price_dated_after_decision_date": "the price is dated after the decision date",
    "price_not_valid_at_decision_date": "the price no longer applied on the decision date",
}


def _finite(*values):
    return all(
        isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
        for value in values
    )


def _text(value):
    return " ".join(str(value or "").casefold().split())


def _share(weight, total):
    return "%d%%" % round(100 * weight / total) if total > 0 else "0%"


# --- the rubric as data ------------------------------------------------------
# A composite score or ranking exists only over the domains a supplied rubric
# declares (rubricDomains: domain, weight, scale, direction). A free-text
# rubric alone still works, but the result then says that domain completeness
# could not be checked. Principle: a calculation without valid inputs is
# declined with its reason; the domain-by-domain result is always delivered.

def _rubric(arguments):
    """rubricDomains as ({domain: rule}, reasons); (None, []) for a free-text rubric."""
    entries = arguments.get("rubricDomains")
    if not entries:
        return None, []
    rules, reasons = {}, []
    for entry in entries:
        domain = entry["domain"]
        low, high, weight = entry["scaleMin"], entry["scaleMax"], entry["weight"]
        if domain in rules:
            reasons.append("rubricDomains lists domain %s more than once." % domain)
        elif not _finite(low, high, weight) or high <= low or weight < 0:
            reasons.append("rubricDomains entry %s has an invalid scale or weight." % domain)
        else:
            rules[domain] = {
                "scaleMin": low, "scaleMax": high, "direction": entry["direction"], "weight": weight,
            }
    if rules and sum(rule["weight"] for rule in rules.values()) <= 0:
        reasons.append("rubricDomains carries no positive weight.")
    return rules, reasons


def _rubric_label(arguments, rules):
    if rules is not None:
        return {"source": "rubricDomains", "domainCompleteness": "checked_against_rubricDomains"}
    if str(arguments.get("scoringRubric") or "").strip():
        return {"source": "free_text", "domainCompleteness": "could_not_be_checked"}
    return {"source": "none", "domainCompleteness": "not_applicable"}


def _unassessed_reason(rules, unassessed):
    total = sum(rule["weight"] for rule in rules.values())
    parts = ["%s (%s of the rubric weight)" % (domain, _share(rules[domain]["weight"], total)) for domain in unassessed]
    return (
        "Rubric domains not assessed: %s. A composite over fewer domains than the rubric is not computed."
        % ", ".join(parts)
    )


_RULE_FIELDS = ("scaleMin", "scaleMax", "direction", "weight")


def _row_rule(domain, row, rubric_rule, policy_version):
    """The scoring rule a row is scored under: (rule, None) or (None, reason)."""
    if rubric_rule is not None:
        for field in _RULE_FIELDS:
            if field in row and row[field] != rubric_rule[field]:
                return None, "Domain %s row carries %s=%s, which differs from rubricDomains (%s)." % (
                    domain, field, row[field], rubric_rule[field])
        if "ruleVersion" in row and policy_version and row["ruleVersion"] != policy_version:
            return None, "Domain %s does not use scoringPolicyVersion %s." % (domain, policy_version)
        return dict(rubric_rule), None
    if ("score" not in row and "items" not in row) or any(
        field not in row for field in (*_RULE_FIELDS, "scoreOrigin", "ruleVersion")
    ):
        return None, "Domain %s lacks an explicit score, scale, direction, weight, validated origin, or rule version." % domain
    if policy_version and row["ruleVersion"] != policy_version:
        return None, "Domain %s does not use scoringPolicyVersion %s." % (domain, policy_version)
    rule = {field: row[field] for field in _RULE_FIELDS}
    rule["scoreOrigin"], rule["ruleVersion"] = row["scoreOrigin"], row["ruleVersion"]
    if not _finite(rule["scaleMin"], rule["scaleMax"], rule["weight"]):
        return None, "Domain %s contains a non-finite scoring rule." % domain
    if rule["scaleMax"] <= rule["scaleMin"] or rule["weight"] < 0:
        return None, "Domain %s has an invalid scale or weight." % domain
    return rule, None


def _row_score(domain, row, rule):
    """The row's score on its scale: (score, None) or (None, reason).

    A row may give item points instead of (or beside) a score: the domain
    score is then their sum, and the items' maximum must be the scale's
    maximum on a 0-based scale (an item rubric scores 0..maxPoints).
    """
    if "items" in row:
        items = row["items"]
        if any(not _finite(item["points"], item["maxPoints"]) or not 0 <= item["points"] <= item["maxPoints"] for item in items):
            return None, "Domain %s has an item whose points are outside 0..maxPoints." % domain
        points = sum(item["points"] for item in items)
        capacity = sum(item["maxPoints"] for item in items)
        if rule["scaleMin"] != 0 or not math.isclose(capacity, rule["scaleMax"], rel_tol=1e-9, abs_tol=1e-9):
            return None, (
                "Domain %s item maxPoints sum to %s, not the scale maximum %s (item points are summed on a 0-based scale)."
                % (domain, capacity, rule["scaleMax"])
            )
        if "score" in row and not math.isclose(row["score"], points, rel_tol=1e-9, abs_tol=1e-9):
            return None, "Domain %s score differs from the sum of its item points." % domain
        score = points
    else:
        score = row.get("score")
    if score is None or not _finite(score):
        return None, "Domain %s lacks a finite score." % domain
    if not rule["scaleMin"] <= score <= rule["scaleMax"]:
        return None, "Domain %s contains a score outside its declared scale." % domain
    return score, None


def _normalized(score, rule):
    value = (score - rule["scaleMin"]) / (rule["scaleMax"] - rule["scaleMin"])
    return 1 - value if rule["direction"] == "lower_is_better" else value


def _weighted(normalized, weights):
    """{candidate: weighted mean of the normalised domain scores} (None when no weight)."""
    total = sum(weights.values())
    if total <= 0:
        return None
    return {
        candidate: sum(values[domain] * weights[domain] for domain in weights) / total
        for candidate, values in normalized.items()
    }


def _ordered(scores):
    return sorted(
        ({"candidate": candidate, "normalizedScore": round(value, 8)} for candidate, value in scores.items()),
        key=lambda item: (-item["normalizedScore"], item["candidate"].casefold()),
    )


PERTURBATION_FACTORS = (0.8, 1.2)


def _weight_perturbation(normalized, weights):
    """One-at-a-time weight perturbation (each weight x0.8 and x1.2, renormalised).

    Reports the rank range of every candidate, whether the top candidate is
    the same in every run and the smallest top-vs-second margin.
    """
    runs = []
    for domain in weights:
        for factor in PERTURBATION_FACTORS:
            scores = _weighted(normalized, {**weights, domain: weights[domain] * factor})
            if scores:
                runs.append(scores)
    base = _weighted(normalized, weights)
    if not runs or base is None:
        return None
    ranks = {candidate: [] for candidate in base}
    top_sets, margins = [], []
    for scores in [base, *runs]:
        rounded = {candidate: round(value, 8) for candidate, value in scores.items()}
        for candidate, value in rounded.items():
            ranks[candidate].append(1 + sum(1 for other in rounded.values() if other > value))
        best = max(rounded.values())
        top_sets.append(frozenset(candidate for candidate, value in rounded.items() if value == best))
        ordered = sorted(rounded.values(), reverse=True)
        if len(ordered) > 1:
            margins.append(round(ordered[0] - ordered[1], 8))
    return {
        "factors": list(PERTURBATION_FACTORS),
        "runs": len(runs),
        "rankRange": {candidate: [min(values), max(values)] for candidate, values in ranks.items()},
        "topCandidateStable": len(set(top_sets)) == 1,
        "minimumTopMargin": min(margins) if margins else None,
    }


# --- comparison basis (a favourable row is only as good as what it was compared with) ---
#
# Two observed rows of one domain may be ordered against each other only when
# what they were measured on is the same: the endpoint, the population and the
# time window, and - unless both come from one head-to-head comparison - the
# comparator. "The same" is decided by exact equality after folding case and
# whitespace (a format operation), or by a sourced conceptMappings entry that
# says two wordings name one concept. The compiler never reads the wording for
# meaning, and a comparableGroup label is the analyst's grouping, not a
# decision: rows that share a group but differ on a field are not comparable.
# An unrecorded or incomplete basis is unknown, and unknown is never ordered.

OBSERVED_SELECTION_STATUSES = ("favorable", "neutral", "unfavorable")
MAPPABLE_BASIS_FIELDS = ("comparator", "endpoint", "population", "timeWindow")
CLINICAL_BASIS_FIELDS = ("endpoint", "population", "timeWindow")


def _concept_mappings(arguments, source_ids, source_access):
    """Sourced term mappings: ({(field, folded term): concept}, report rows).

    A mapping is applied when it cites at least one source that is more than a
    bibliographic record and when none of its terms is mapped to a different
    concept by another applied mapping (conflicting mappings are both set
    aside, with the reason).
    """
    entries = arguments.get("conceptMappings") or []
    report, claims = [], {}
    for entry in entries:
        evidence = list(entry.get("evidenceIds") or [])
        unknown = sorted(set(evidence) - source_ids)
        if unknown:
            raise AssessmentInputError("conceptMappings references unknown evidence id %s." % unknown[0])
        concept = _text(entry["concept"])
        terms = sorted({_text(term) for term in entry["terms"]} | {concept})
        reason = None
        if not evidence:
            reason = "A concept mapping needs at least one source that states the terms name the same concept."
        elif all(source_access.get(identifier) == "bibliographic_only" for identifier in evidence):
            reason = "A bibliographic-only record cannot establish that these terms name the same concept."
        report.append({
            "field": entry["field"],
            "concept": entry["concept"],
            "terms": list(entry["terms"]),
            "evidenceIds": evidence,
            "rationale": entry.get("rationale"),
            "applied": reason is None,
            "reason": reason,
            "_folded": (concept, terms),
        })
        if reason is None:
            for term in terms:
                claims.setdefault((entry["field"], term), set()).add(concept)
    conflicting = {key for key, concepts in claims.items() if len(concepts) > 1}
    table = {}
    for item in report:
        concept, terms = item.pop("_folded")
        if not item["applied"]:
            continue
        clashes = sorted(term for term in terms if (item["field"], term) in conflicting)
        if clashes:
            item["applied"] = False
            item["reason"] = "The term %s is mapped to more than one %s concept; conflicting mappings are not applied." % (
                ", ".join(clashes), item["field"])
            continue
        for term in terms:
            table[(item["field"], term)] = concept
    return table, report


def _concept(mappings, field, value):
    """(comparison key, mapped concept or None) for one basis value."""
    folded = _text(value)
    concept = mappings.get((field, folded))
    if concept is None:
        return folded, None
    return "concept:" + concept, concept


def _basis_text(candidate, basis):
    return "%s: %s / %s / %s / %s (%s)" % (
        candidate,
        basis.get("comparator") or "no comparator",
        basis.get("endpoint") or "no endpoint",
        basis.get("population") or "no population",
        basis.get("timeWindow") or "no time window",
        basis.get("directness", "directness not stated"),
    )


def _verdict(comparable, state, reason=None, directness=None, mappings_used=(), missing=()):
    return {
        "comparable": comparable,
        "state": state,
        "reason": reason,
        "directness": directness,
        "missing": list(missing),
        "conceptMappingsUsed": sorted(set(mappings_used)),
    }


def _domain_comparability(rows, mappings):
    """Whether the observed rows of one domain may be ordered against each other.

    comparable True: label or product facts only, or comparisons on one
    endpoint, population and time window (and one comparator unless every row
    is head-to-head). False: the rows rest on a different basis, mix facts with
    comparisons, or were declared in different groups. None: a basis is not
    recorded or not complete, so the question could not be checked; unknown is
    never ordered.
    """
    observed = sorted(
        (row for row in rows if row["status"] in OBSERVED_SELECTION_STATUSES),
        key=lambda row: (_text(row.get("candidate")), str(row.get("candidate"))),
    )
    if len(observed) < 2:
        return _verdict(True, "fewer_than_two_observed_rows")
    missing = [row.get("candidate") for row in observed if not row.get("comparisonBasis")]
    if missing:
        return _verdict(None, "basis_not_recorded", (
            "No comparison basis (comparator, endpoint, population, time window, direct or indirect) is recorded for %s, "
            "so whether these rows can be ordered against each other is unknown and they are not ordered." % ", ".join(missing)
        ))
    bases = [(row.get("candidate"), row["comparisonBasis"]) for row in observed]
    listing = "; ".join(_basis_text(candidate, basis) for candidate, basis in bases)
    kinds = {basis.get("directness") for _, basis in bases}
    if "not_applicable" in kinds:
        if kinds == {"not_applicable"}:
            return _verdict(True, "facts_not_comparisons", directness="not_applicable")
        return _verdict(False, "mixed_facts_and_comparisons", (
            "Not comparable: some rows are label or product facts and others are comparisons (%s)." % listing
        ))
    direct = kinds == {"direct"}
    fields = CLINICAL_BASIS_FIELDS if direct else ("comparator",) + CLINICAL_BASIS_FIELDS
    basis_fields = (*fields, "studyId") if direct else fields
    incomplete = {
        field: [candidate for candidate, basis in bases if not _text(basis.get(field))]
        for field in basis_fields
    }
    incomplete = {field: candidates for field, candidates in incomplete.items() if candidates}
    if any(field in incomplete for field in fields):
        return _verdict(None, "basis_incomplete", (
            "The comparison basis is incomplete (%s). Supply the missing fields to check comparability for ranking."
            % "; ".join("%s for %s" % (field, ", ".join(candidates)) for field, candidates in incomplete.items())
        ), missing=incomplete)
    groups = {basis.get("comparableGroup") for _, basis in bases if basis.get("comparableGroup")}
    if len(groups) > 1:
        return _verdict(False, "declared_different_groups", (
            "Not comparable: the rows were declared in different comparable groups (%s)." % listing
        ))
    if direct:
        studies = {_text(basis.get("studyId")) for _, basis in bases}
        shared = set.intersection(*(set(row.get("evidenceIds") or []) for row in observed))
        if len(studies) != 1 or not all(studies) or not shared:
            missing_note = " Missing studyId for %s." % ", ".join(incomplete["studyId"]) if incomplete else ""
            return _verdict(None, "direct_study_unconfirmed", (
                "Supply a shared studyId and a common cited source to check whether the direct comparison supports ranking."
                + missing_note
            ), missing=incomplete)
    used, differing = set(), []
    for field in fields:
        keys = {}
        for candidate, basis in bases:
            key, concept = _concept(mappings, field, basis.get(field))
            if concept is not None:
                used.add("%s: %s" % (field, concept))
            keys.setdefault(key, []).append(candidate)
        if len(keys) > 1:
            differing.append(field)
    if differing:
        note = (
            " A shared comparableGroup label does not make different wordings the same; a sourced conceptMappings entry can."
            if groups else ""
        )
        return _verdict(False, "different_basis", (
            "Not comparable: the rows differ in %s and are not ordered against each other (%s).%s"
            % (", ".join(differing), listing, note)
        ), mappings_used=used)
    if direct:
        return _verdict(True, "direct_comparison", directness="direct", mappings_used=used)
    return _verdict(True, "indirect_common_comparator", directness="indirect", mappings_used=used)


def _comparability(rows, mappings):
    by_domain = {}
    for row in rows:
        by_domain.setdefault(row["domain"], []).append(row)
    return {domain: _domain_comparability(domain_rows, mappings) for domain, domain_rows in by_domain.items()}


def _comparison_table(rows, comparability):
    table = []
    for row in rows:
        basis = row.get("comparisonBasis") or {}
        verdict = comparability[row["domain"]]
        table.append({
            "candidate": row.get("candidate"),
            "domain": row["domain"],
            "status": row["status"],
            "comparator": basis.get("comparator"),
            "endpoint": basis.get("endpoint"),
            "population": basis.get("population"),
            "timeWindow": basis.get("timeWindow"),
            "studyId": basis.get("studyId"),
            "directness": basis.get("directness"),
            "comparable": verdict["comparable"],
            "comparabilityState": verdict["state"],
            "comparabilityNote": verdict["reason"],
        })
    return table


def _price_reasons(candidates, price_rows, context):
    """Per-candidate price rows: withheld unless unit, currency, date and source type agree."""
    if not price_rows:
        return []
    by_candidate, reasons = {}, []
    for row in price_rows:
        if row["candidate"] in by_candidate:
            reasons.append("Economics is not comparable: candidate %s has more than one price row." % row["candidate"])
        by_candidate[row["candidate"]] = row
    missing = [candidate for candidate in candidates if candidate not in by_candidate]
    if missing:
        reasons.append("Economics is not comparable: no price row for %s." % ", ".join(missing))
    default_currency = (context or {}).get("currency")
    for field in ("unit", "date", "sourceType", "currency"):
        values = {
            candidate: _text(by_candidate[candidate].get(field) or (default_currency if field == "currency" else ""))
            for candidate in candidates if candidate in by_candidate
        }
        if len(set(values.values())) > 1:
            reasons.append("Economics is not comparable: price %s differs across candidates (%s)." % (
                field, "; ".join("%s=%s" % (candidate, value or "unstated") for candidate, value in values.items())))
    return reasons


def _price_currency_reasons(arguments):
    """A price that did not apply on the decision date never enters a comparison."""
    reasons = []
    context = arguments.get("economicContext")
    if isinstance(context, dict):
        problem = _price_date_problem(context.get("priceDate"), context.get("priceSupersededOn"), arguments.get("decisionDate"))
        if problem:
            reasons.append("Economics is not comparable: %s." % PRICE_DATE_REASONS[problem])
    for row in arguments.get("priceRows") or []:
        problem = _price_date_problem(row.get("date"), row.get("supersededOn"), arguments.get("decisionDate"))
        if problem:
            reasons.append("Economics is not comparable: for %s %s." % (row.get("candidate"), PRICE_DATE_REASONS[problem]))
    return reasons


def _ranking(rows, candidates, arguments, declared_domains, comparability):
    policy_version = str(arguments.get("scoringPolicyVersion") or "").strip()
    rules, reasons = _rubric(arguments)
    reasons = list(reasons)
    if rules is None and not str(arguments.get("scoringRubric") or "").strip():
        reasons.append("A supplied scoringRubric (or rubricDomains) is required for a ranking; no rubric was supplied.")
    if not policy_version:
        reasons.append("A scoringPolicyVersion is required for a ranking.")
    by_candidate = {candidate: {} for candidate in candidates}
    for row in rows:
        candidate = row.get("candidate")
        if candidate not in by_candidate:
            reasons.append("Assessment row references an undeclared candidate.")
            continue
        by_candidate[candidate][row["domain"]] = row
    present = set().union(*(set(values) for values in by_candidate.values())) if by_candidate else set()

    def usable(candidate, domain):
        row = by_candidate[candidate].get(domain)
        return row is not None and row["status"] not in ("unclear", "not_assessed")

    if rules is not None:
        domains = list(rules)
        outside = sorted(set(declared_domains) - set(rules))
        if outside:
            reasons.append("selectionDomains %s have no entry in rubricDomains." % ", ".join(outside))
        unassessed = [domain for domain in domains if not all(usable(candidate, domain) for candidate in candidates)]
        if unassessed:
            reasons.append(_unassessed_reason(rules, unassessed))
        scored = [domain for domain in domains if domain not in unassessed]
    else:
        domain_sets = [set(values) for values in by_candidate.values()]
        domains = sorted(set.intersection(*domain_sets)) if domain_sets else []
        if not domains or any(value != domain_sets[0] for value in domain_sets):
            reasons.append("Candidates do not have the same complete domain set.")
        if set(domains) != set(declared_domains):
            reasons.append("Candidate domain rows do not exactly match selectionDomains.")
        scored = []
        for domain in domains:
            if all(usable(candidate, domain) for candidate in candidates):
                scored.append(domain)
            else:
                reasons.append("Domain %s contains unclear or unassessed data." % domain)
    if "economics" in present:
        if not _economic_context_complete(arguments.get("economicContext")):
            reasons.append("Economics is not comparable without currency, price date, dosage basis, duration, jurisdiction, and perspective.")
        reasons.extend(_price_reasons(candidates, arguments.get("priceRows"), arguments.get("economicContext")))
        reasons.extend(_price_currency_reasons(arguments))

    domain_rules, normalized = {}, {candidate: {} for candidate in candidates}
    for domain in scored:
        # A score is the institution's; an order between two scores also
        # needs the rows to rest on one comparison basis. Unknown is not one.
        verdict = comparability.get(domain) or {}
        orderable = verdict.get("comparable") is True
        if not orderable:
            reasons.append("Domain %s is not ordered across candidates. %s" % (
                domain, verdict.get("reason") or "Its comparability is unknown."))
        domain_rows = [by_candidate[candidate][domain] for candidate in candidates]
        resolved = [_row_rule(domain, row, rules[domain] if rules is not None else None, policy_version) for row in domain_rows]
        failures = sorted({reason for _, reason in resolved if reason})
        if failures:
            reasons.extend(failures)
            continue
        rule = resolved[0][0]
        if any(item[0] != rule for item in resolved):
            reasons.append("Domain %s uses incompatible scoring rules across candidates." % domain)
            continue
        scores = [_row_score(domain, row, rule) for row in domain_rows]
        failures = sorted({reason for _, reason in scores if reason})
        if failures:
            reasons.extend(failures)
            continue
        if not orderable:
            continue
        domain_rules[domain] = rule
        for candidate, (score, _) in zip(candidates, scores):
            normalized[candidate][domain] = _normalized(score, rule)
    if not reasons and (set(domain_rules) != set(scored) or not domain_rules or sum(r["weight"] for r in domain_rules.values()) <= 0):
        reasons.append("A positive, compatible weight is required for every ranked domain.")
    if reasons:
        return None, list(dict.fromkeys(reasons))

    weights = {domain: domain_rules[domain]["weight"] for domain in domain_rules}
    ranking = _ordered(_weighted(normalized, weights))
    sensitivity = []
    for domain in weights:
        rest = {key: value for key, value in weights.items() if key != domain}
        scores = _weighted(normalized, rest) if rest else None
        if scores:
            reranked = _ordered(scores)
            reranked_top = [item["candidate"] for item in reranked if item["normalizedScore"] == reranked[0]["normalizedScore"]]
            sensitivity.append({
                "excludedDomain": domain,
                "topCandidate": reranked_top[0] if len(reranked_top) == 1 else None,
                "topCandidates": reranked_top,
                "ranking": reranked,
            })
    top_candidates = [item["candidate"] for item in ranking if item["normalizedScore"] == ranking[0]["normalizedScore"]]
    stable = None
    if sensitivity:
        stable = all(set(item["topCandidates"]) == set(top_candidates) for item in sensitivity)
    return {
        "ranking": ranking,
        "method": "weighted_min_max_normalization",
        "domainBasis": {
            domain: {key: comparability[domain][key] for key in ("state", "directness", "conceptMappingsUsed")}
            for domain in weights if domain in comparability
        },
        "topCandidate": top_candidates[0] if len(top_candidates) == 1 else None,
        "topCandidates": top_candidates,
        "topRankStableUnderLeaveOneDomainOut": stable,
        "leaveOneDomainOutSensitivity": sensitivity,
        "weightPerturbation": _weight_perturbation(normalized, weights),
    }, []


def _conditional_scores(rows, candidates, arguments, comparability):
    """Each row's score under the supplied rubric, reviewable on its own basis.

    Delivered whether or not a ranking is produced: an institution's score of a
    candidate is kept, and `ordered` says whether the row's domain entered a
    cross-candidate ordering. Without any supplied rubric there is nothing to
    score against and the result is None.
    """
    rules, _ = _rubric(arguments)
    if rules is None and not str(arguments.get("scoringRubric") or "").strip():
        return None
    policy_version = str(arguments.get("scoringPolicyVersion") or "").strip()
    order = {candidate: index for index, candidate in enumerate(candidates)}
    entries = []
    for row in sorted(rows, key=lambda item: (order.get(item.get("candidate"), len(order)), item["domain"])):
        domain = row["domain"]
        if rules is not None and domain not in rules:
            continue
        if row["status"] in ("unclear", "not_assessed"):
            entries.append({"candidate": row.get("candidate"), "domain": domain, "score": None,
                            "reason": "Domain %s is %s for this candidate." % (domain, row["status"])})
            continue
        if rules is None and "score" not in row and "items" not in row:
            continue
        rule, reason = _row_rule(domain, row, rules.get(domain) if rules is not None else None, policy_version)
        score, reason = (None, reason) if reason else _row_score(domain, row, rule)
        verdict = comparability.get(domain) or {}
        entry = {
            "candidate": row.get("candidate"),
            "domain": domain,
            "score": score,
            "reason": reason,
            "comparabilityState": verdict.get("state"),
            "orderable": verdict.get("comparable") is True,
        }
        if score is not None:
            entry.update({
                "scaleMin": rule["scaleMin"], "scaleMax": rule["scaleMax"], "direction": rule["direction"],
                "weight": rule["weight"], "normalizedScore": round(_normalized(score, rule), 8),
                "ruleVersion": rule.get("ruleVersion") or policy_version or None,
            })
        entries.append(entry)
    return entries


def _compile_selection(arguments):
    source_ids = _source_index(arguments)
    rows = arguments.get("domainAssessments")
    _validate_rows(rows, SELECTION_DOMAINS, source_ids)
    candidates = arguments["candidateDrugs"]
    if len({candidate.strip().casefold() for candidate in candidates}) != len(candidates):
        raise AssessmentInputError("candidateDrugs must not contain duplicates.")
    declared_domains = arguments.get("selectionDomains")
    if not isinstance(declared_domains, list) or not declared_domains:
        raise AssessmentInputError("selectionDomains is required for an action=compile selection assessment.")
    if len(set(declared_domains)) != len(declared_domains):
        raise AssessmentInputError("selectionDomains must not contain duplicates.")
    source_access = {source["id"]: source.get("evidenceAccess") for source in arguments["sourceInventory"]}
    mappings, mapping_report = _concept_mappings(arguments, source_ids, source_access)
    comparability = _comparability(rows, mappings)
    ranking, reasons = _ranking(rows, candidates, arguments, declared_domains, comparability)
    rules, _ = _rubric(arguments)
    warnings = [
        "Evidence coverage counts and language-model judgments are not formulary scores.",
        "The compiler does not make a procurement, formulary, reimbursement, or patient-level treatment decision.",
    ]
    if reasons:
        warnings.append("No ranking was produced because comparability or scoring prerequisites were incomplete.")
    elif ranking and ranking["topCandidate"] is None:
        warnings.append("The highest normalized score is tied; no single top candidate was selected.")
    elif ranking and ranking["topRankStableUnderLeaveOneDomainOut"] is False:
        warnings.append("The top-ranked candidate changes when at least one domain is removed.")
    elif ranking and ranking["topRankStableUnderLeaveOneDomainOut"] is None:
        warnings.append("Leave-one-domain-out sensitivity is not assessable with only one ranked domain.")
    if ranking and ranking["weightPerturbation"] and not ranking["weightPerturbation"]["topCandidateStable"]:
        warnings.append("The top-ranked candidate changes when a single weight is perturbed by 20%.")
    if ranking:
        indirect = sorted(domain for domain, basis in ranking["domainBasis"].items() if basis["directness"] == "indirect")
        if indirect:
            warnings.append(
                "The order in %s rests on an indirect comparison through a common comparator, not a head-to-head trial."
                % ", ".join(indirect)
            )
    unapplied = [item for item in mapping_report if not item["applied"]]
    if unapplied:
        warnings.append("Concept mappings not applied: %s" % "; ".join(
            "%s (%s): %s" % (item["concept"], item["field"], item["reason"]) for item in unapplied))
    for domain, verdict in comparability.items():
        if verdict["comparable"] is False:
            warnings.append("Domain %s: %s" % (domain, verdict["reason"]))
        elif verdict["comparable"] is None and domain != "other":
            warnings.append("Domain %s: %s" % (domain, verdict["reason"]))
    ordering_reason = (
        "A ranking over the declared rubric domains was computed from the supplied rubric."
        if ranking else
        "No cross-candidate ordering or tally is produced (rankingWithheldReasons says why): favourable, neutral and unfavourable describe each candidate against its own recorded comparison basis only, and any conditional score is that candidate's score under the supplied rubric, not a position."
    )
    return _result(
        "Compiled a traceable formulary evidence assessment%s." % (
            " with a reproducible conditional ranking" if ranking else " without a ranking"
        ),
        {
            "assessmentType": "drug_selection",
            "domainAssessments": rows,
            "selectionDomains": declared_domains,
            "ranking": ranking,
            "rankingWithheldReasons": reasons,
            "rubric": _rubric_label(arguments, rules),
            "crossCandidateOrdering": {"produced": bool(ranking), "reason": ordering_reason},
            "domainComparability": comparability,
            "conceptMappings": mapping_report,
            "comparisonTable": _comparison_table(rows, comparability),
            "conditionalScores": _conditional_scores(rows, candidates, arguments, comparability),
            "economicContext": arguments.get("economicContext"),
            "priceRows": arguments.get("priceRows"),
            "economicsResolution": _economics_resolution(rows, arguments),
        },
        arguments,
        warnings,
        [
            "Resolve all missing or non-comparable domains and review sensitivity before using the assisted score.",
            "Keep the supplied rubric, item-level evidence, and calculation trace with the result.",
        ],
    )


def _economics_resolution(rows, arguments):
    """An economics judgement without its inputs, or on a price that did not
    apply on the decision date, is labelled unresolved with what it lacks."""
    if not any(row["domain"] == "economics" for row in rows):
        return None
    context = arguments.get("economicContext")
    context = context if isinstance(context, dict) else {}
    decision_date = arguments.get("decisionDate")
    prices = [(context.get("priceDate"), context.get("priceSupersededOn"))] + [
        (row.get("date"), row.get("supersededOn")) for row in arguments.get("priceRows") or []
    ]
    problems = list(dict.fromkeys(
        problem for problem in (_price_date_problem(date, until, decision_date) for date, until in prices) if problem
    ))
    missing = _economic_context_missing(arguments.get("economicContext"))
    if problems:
        check = "failed"
    elif not any(str(date or "").strip() for date, _ in prices):
        check = "no_price_date"
    elif not str(decision_date or "").strip():
        check = "not_checked_no_decision_date"
    else:
        check = "price_applies_on_decision_date"
    return {
        "status": "unresolved" if missing or problems else "resolved",
        "missingInputs": missing,
        "priceDateProblems": problems,
        "decisionDateCheck": check,
    }


def _guidance_coverage(by_domain):
    """The six dimensions of the 2021 national guidance, as a gap list and never a score."""
    coverage = {}
    for dimension, domain in GUIDANCE_DIMENSIONS.items():
        row = by_domain.get(domain)
        if row is None:
            coverage[dimension] = "missing"
        elif row["status"] in ("unclear", "not_assessed"):
            coverage[dimension] = "unresolved"
        else:
            coverage[dimension] = "assessed"
    return coverage


def _compile_comprehensive(arguments):
    source_ids = _source_index(arguments)
    source_access = {
        source["id"]: source.get("evidenceAccess")
        for source in arguments["sourceInventory"]
    }
    missing_access = sorted(identifier for identifier, access in source_access.items() if not access)
    if missing_access:
        raise AssessmentInputError(
            "Comprehensive assessment source %s requires evidenceAccess."
            % missing_access[0]
        )
    rows = arguments.get("domainAssessments")
    _validate_rows(rows, COMPREHENSIVE_DOMAINS, source_ids)
    for row in rows:
        if row["status"] in ("unclear", "not_assessed"):
            continue
        metadata_only = sorted(
            identifier
            for identifier in row.get("evidenceIds", [])
            if source_access[identifier] == "bibliographic_only"
        )
        if metadata_only:
            raise AssessmentInputError(
                "Bibliographic-only source %s cannot support an observed domain assessment."
                % metadata_only[0]
            )
    by_domain = {row["domain"]: row for row in rows}
    domains = set(by_domain)
    core = {"effectiveness", "safety", "applicability"}
    missing_core = sorted(core - domains)
    unresolved_core = sorted(
        domain
        for domain in core & domains
        if by_domain[domain]["status"] in ("unclear", "not_assessed")
    )
    for row in rows:
        certainty = row.get("certainty")
        if certainty and certainty != "not_rated":
            required_certainty_fields = (
                "certaintyBasis",
                "certaintyOrigin",
                "certaintyFramework",
                "certaintyJudgments",
                "fullTextEvidenceIds",
            )
            missing = [field for field in required_certainty_fields if not row.get(field)]
            if missing:
                raise AssessmentInputError(
                    "A formal certainty rating requires %s; otherwise use certainty=not_rated."
                    % ", ".join(missing)
                )
            full_text_ids = set(row["fullTextEvidenceIds"])
            unknown = sorted(full_text_ids - source_ids)
            if unknown:
                raise AssessmentInputError(
                    "Formal certainty rating references unknown full-text evidence id %s." % unknown[0]
                )
            unlinked = sorted(full_text_ids - set(row.get("evidenceIds", [])))
            if unlinked:
                raise AssessmentInputError(
                    "Formal certainty fullTextEvidenceIds must also appear in the row evidenceIds."
                )
            not_full_text = sorted(
                identifier
                for identifier in full_text_ids
                if source_access[identifier] not in {"full_text", "user_provided_full_text"}
            )
            if not_full_text:
                raise AssessmentInputError(
                    "Formal certainty source %s is not declared as full-text evidence."
                    % not_full_text[0]
                )
    quantitative_requested = bool(arguments.get("quantitativeScoringRequested")) or any(
        "score" in row or "items" in row for row in rows
    )
    composite_score = None
    score_withheld_reasons = []
    if quantitative_requested:
        composite_score, score_withheld_reasons = _comprehensive_score(arguments, rows)
    guidance = _guidance_coverage(by_domain)
    rules, _ = _rubric(arguments)

    warnings = [
        "Study design alone does not determine certainty, and certainty does not determine recommendation strength.",
        "No automatic clinical, HTA, reimbursement, or procurement recommendation was produced.",
    ]
    if missing_core:
        warnings.append("Core evaluation domains are missing: %s." % ", ".join(missing_core))
    if unresolved_core:
        warnings.append("Core evaluation domains remain unresolved: %s." % ", ".join(unresolved_core))
    missing_guidance = [dimension for dimension, state in guidance.items() if state != "assessed"]
    if missing_guidance:
        warnings.append("Guidance dimensions without an assessed row: %s." % ", ".join(missing_guidance))
    if score_withheld_reasons:
        warnings.append("The requested composite score was withheld because scoring prerequisites were incomplete.")
    return _result(
        "Compiled a traceable domain-by-domain comprehensive drug assessment.",
        {
            "assessmentType": "comprehensive_drug_evaluation",
            "domainAssessments": rows,
            "coreDomainCoverage": {
                "required": sorted(core),
                "missing": missing_core,
                "unresolved": unresolved_core,
                "complete": not missing_core and not unresolved_core,
            },
            "guidanceDimensionCoverage": guidance,
            "missingGuidanceDimensions": missing_guidance,
            "economicsResolution": _economics_resolution(rows, arguments),
            "evaluationDomains": arguments.get("evaluationDomains"),
            "rubric": _rubric_label(arguments, rules),
            "compositeScore": composite_score,
            "scoreStatus": (
                "computed" if composite_score else "withheld" if quantitative_requested else "not_requested"
            ),
            "scoreWithheldReasons": score_withheld_reasons,
            "recommendationStrength": "not_automatically_determined",
        },
        arguments,
        warnings,
        [
            "Complete missing core domains and resolve contradictory evidence.",
            "Review certainty, benefit-harm balance, economics, equity, and applicability before using the assisted assessment.",
        ],
    )


def _comprehensive_score(arguments, rows):
    declared_domains = arguments.get("evaluationDomains")
    if not isinstance(declared_domains, list) or not declared_domains:
        return None, ["evaluationDomains is required for quantitative scoring."]
    if len(set(declared_domains)) != len(declared_domains):
        return None, ["evaluationDomains must not contain duplicates."]
    by_domain = {row["domain"]: row for row in rows}
    rules, reasons = _rubric(arguments)
    reasons = list(reasons)
    policy_version = str(arguments.get("scoringPolicyVersion", "")).strip()
    if rules is None:
        scored = list(declared_domains)
        if set(by_domain) != set(declared_domains):
            reasons.append("Assessment rows do not exactly match evaluationDomains.")
        if not str(arguments.get("scoringRubric", "")).strip():
            reasons.append("A supplied scoringRubric (or rubricDomains) is required for quantitative scoring.")
    else:
        scored = list(rules)
        outside = sorted(set(declared_domains) - set(rules))
        if outside:
            reasons.append("evaluationDomains %s have no entry in rubricDomains." % ", ".join(outside))
    if not policy_version:
        reasons.append("A scoringPolicyVersion is required for quantitative scoring.")
    if "economics" in set(by_domain) and not _economic_context_complete(arguments.get("economicContext")):
        reasons.append("Economics is not scoreable without currency, price date, dosage basis, duration, jurisdiction, and perspective.")
    if "economics" in set(by_domain):
        reasons.extend(reason.replace("not comparable", "not scoreable") for reason in _price_currency_reasons(arguments))

    contributions, normalized, weights = [], {"composite": {}}, {}
    unassessed = []
    for domain in scored:
        row = by_domain.get(domain)
        if not row:
            unassessed.append(domain)
            continue
        if row["status"] in ("unclear", "not_assessed"):
            reasons.append("Domain %s is unclear or not assessed." % domain)
            unassessed.append(domain)
            continue
        rule, reason = _row_rule(domain, row, rules[domain] if rules is not None else None, policy_version)
        score, score_reason = (None, reason) if reason else _row_score(domain, row, rule)
        if score_reason:
            reasons.append(score_reason)
            continue
        normalized["composite"][domain] = _normalized(score, rule)
        weights[domain] = rule["weight"]
        contributions.append((domain, rule["weight"]))
    if rules is not None and unassessed:
        reasons.append(_unassessed_reason(rules, unassessed))
    total_weight = sum(weights.values())
    if not reasons and total_weight <= 0:
        reasons.append("A positive weight is required for at least one domain.")
    if reasons:
        return None, list(dict.fromkeys(reasons))
    score = _weighted(normalized, weights)["composite"]
    perturbed = [
        _weighted(normalized, {**weights, domain: weights[domain] * factor})
        for domain in weights for factor in PERTURBATION_FACTORS
    ]
    values = [item["composite"] for item in perturbed if item]
    return {
        "normalizedScore": round(score, 8),
        "percentageScore": round(score * 100, 4),
        "method": "weighted_min_max_normalization",
        "ruleVersion": policy_version,
        "domainContributions": [
            {
                "domain": domain,
                "normalizedScore": round(normalized["composite"][domain], 8),
                "weight": weight,
                "weightedContribution": round(normalized["composite"][domain] * weight, 8),
            }
            for domain, weight in contributions
        ],
        "weightPerturbation": {
            "factors": list(PERTURBATION_FACTORS),
            "runs": len(values),
            "normalizedScoreRange": [round(min(values), 8), round(max(values), 8)] if values else None,
        },
    }, []


def compile_assessment(tool_name, arguments):
    """Compile one of the three structured drug assessment workflows."""
    if tool_name == "offlabel_evidence_packet":
        return _compile_off_label(arguments)
    if tool_name == "drug_selection_evaluation":
        return _compile_selection(arguments)
    if tool_name == "comprehensive_drug_evaluation":
        return _compile_comprehensive(arguments)
    raise AssessmentInputError("Unsupported assessment compiler tool %s." % tool_name)
