"""Study characteristics and outcome data models."""
from __future__ import annotations

import re
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, RootModel, field_validator, model_validator
from pydantic.json_schema import SkipJsonSchema


#: What an arm of a comparison receives, judged against the review protocol.
ARM_REVIEW_ROLES = ("review_intervention", "review_comparator", "other")

#: The form of a closed subgroup variable id or value: a short snake_case
#: token (core/subgroup_vocabulary.py derives them from the protocol).
SUBGROUP_TOKEN = re.compile(r"^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$")
SUBGROUP_TOKEN_MAX_LENGTH = 48
#: The value every subgroup variable reserves for "the source does not say".
SUBGROUP_NOT_REPORTED = "not_reported"


def _subgroup_token(value) -> str:
    """The token's canonical form (case, and spaces or hyphens as underscores), or "" when malformed."""
    text = re.sub(r"[\s\-]+", "_", value.strip().casefold()) if isinstance(value, str) else ""
    return text if len(text) <= SUBGROUP_TOKEN_MAX_LENGTH and SUBGROUP_TOKEN.fullmatch(text) else ""


def _is_p_value_inequality(value: str) -> bool:
    normalized = str(value).strip().lower().replace("ｐ", "p").replace("＜", "<").replace("＞", ">").replace("＝", "=")
    return bool(re.match(r"^(?:p\s*)?(?:<=|>=|[<>≤≥])\s*[+\-−]?(?:\d|\.\d)", normalized))


def _parse_p_value_string(val: str) -> float | None:
    """Parse exact p-values only; a reported inequality is not a point estimate."""
    low = val.strip().lower().replace("ｐ", "p").replace("＜", "<").replace("＞", ">").replace("＝", "=")
    # Strip leading 'p' and whitespace: "p<0.01" → "<0.01", "p = 0.03" → "= 0.03"
    low = re.sub(r'^p\s*', '', low).strip()
    if low.startswith(("<", "≤", ">", "≥")):
        return None
    if low.startswith("="):
        low = low.lstrip("=").strip()
    try:
        return float(low)
    except ValueError:
        return None


def _coerce_llm_number(value, *, integer: bool = False):
    """Coerce common LLM numeric shapes into a scalar.

    LLMs sometimes return arm-specific mappings such as
    {"fixed-dose": 137, "shock-dependent": 146} for sample-size fields. For
    count-like schema fields this is recoverable: sum numeric leaves instead of
    failing validation and forcing a full extraction retry.
    """
    if value is None:
        return None
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        if integer and isinstance(value, float) and not value.is_integer():
            return None
        return int(value) if integer else float(value)
    if isinstance(value, dict):
        for key in ("exact_value", "value", "n", "total", "sample_size"):
            if key in value:
                coerced = _coerce_llm_number(value[key], integer=integer)
                if coerced is not None:
                    return coerced
        nums = [
            _coerce_llm_number(v, integer=integer)
            for v in value.values()
        ]
        nums = [n for n in nums if n is not None]
        if nums:
            total = sum(nums)
            return int(total) if integer else float(total)
        return None
    if isinstance(value, (list, tuple)):
        nums = [_coerce_llm_number(v, integer=integer) for v in value]
        nums = [n for n in nums if n is not None]
        if nums:
            total = sum(nums)
            return int(total) if integer else float(total)
        return None
    if isinstance(value, str):
        stripped = value.strip()
        if stripped.lower() in {
            "", "not reported", "nr", "n/a", "na", "unknown", "unclear",
            "none", "-", "not applicable", "ns", "not significant",
        }:
            return None
        if integer and "%" in stripped:
            return None
        try:
            num = float(stripped.replace(",", ""))
            if integer and not num.is_integer():
                return None
            return int(num) if integer else num
        except (ValueError, TypeError):
            return None
    return None


def _field_in(mapping: dict, keys: set[str]):
    for key, value in mapping.items():
        normalized = re.sub(r"[^a-z0-9]+", "_", str(key).strip().lower()).strip("_")
        if normalized in keys:
            return value
    return None


def _has_rate_like_key(mapping: dict) -> bool:
    return any(
        any(marker in re.sub(r"[^a-z0-9]+", "_", str(key).strip().lower()) for marker in (
            "percent", "percentage", "proportion", "rate", "risk", "ratio",
        ))
        for key in mapping
    )


def _coerce_event_count(value):
    """Coerce only explicit integer event counts, never percentages or rates."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float, str)):
        return _coerce_llm_number(value, integer=True)
    if isinstance(value, dict):
        event_value = _field_in(value, {
            "events", "event", "event_count", "n_events", "number_events", "count",
        })
        if event_value is not None:
            return _coerce_llm_number(event_value, integer=True)
        if _has_rate_like_key(value):
            return None
        nums = [_coerce_event_count(v) for v in value.values()]
        nums = [n for n in nums if n is not None]
        return sum(nums) if nums else None
    if isinstance(value, (list, tuple)):
        nums = [_coerce_event_count(v) for v in value]
        nums = [n for n in nums if n is not None]
        return sum(nums) if nums else None
    return None


def _coerce_total_count(value):
    """Coerce integer denominators/sample sizes, preserving summed arm mappings."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float, str)):
        return _coerce_llm_number(value, integer=True)
    if isinstance(value, dict):
        total_value = _field_in(value, {
            "n", "total", "total_n", "sample_size", "denominator", "participants",
        })
        if total_value is not None:
            return _coerce_llm_number(total_value, integer=True)
        if _has_rate_like_key(value):
            return None
        nums = [_coerce_total_count(v) for v in value.values()]
        nums = [n for n in nums if n is not None]
        return sum(nums) if nums else None
    if isinstance(value, (list, tuple)):
        nums = [_coerce_total_count(v) for v in value]
        nums = [n for n in nums if n is not None]
        return sum(nums) if nums else None
    return None


def _coerce_llm_scalar_number(value, *, integer: bool = False):
    """Coerce a single numeric value without summing unrelated list entries."""
    if isinstance(value, (list, tuple)):
        if len(value) != 1:
            return None
        return _coerce_llm_scalar_number(value[0], integer=integer)
    if isinstance(value, dict):
        for key in ("exact_value", "value", "n", "total", "sample_size"):
            if key in value:
                return _coerce_llm_scalar_number(value[key], integer=integer)
        return None
    return _coerce_llm_number(value, integer=integer)


def _coerce_llm_text(value) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    if isinstance(value, (list, tuple, set)):
        return "; ".join(str(v) for v in value if v is not None and str(v).strip())
    if isinstance(value, dict):
        parts = []
        for key, val in value.items():
            if val is None or str(val).strip() == "":
                continue
            parts.append(f"{key}: {val}")
        return "; ".join(parts)
    return str(value)


class StudyCharacteristics(BaseModel):
    """Characteristics of a single included study."""
    study_id: str = ""
    title: str = ""
    authors: list[str] = []
    year: int = 0
    journal: str = ""
    doi: str = ""
    pmid: str = ""
    study_design: str = ""
    country: str = ""
    sample_size_intervention: int | None = None
    sample_size_control: int | None = None
    total_sample_size: int | None = None
    population_description: str = ""
    intervention_description: str = ""
    control_description: str = ""
    follow_up_duration: str = ""
    funding: str | None = None
    source_type: str = ""        # e.g. pubmed, user_upload, internal_db
    pdf_path: str = ""
    metadata_source: str = ""    # e.g. pubmed, llm_extracted_from_pdf
    # Whether the trial's participants / its intervention are the protocol's, as the extraction model
    # judged it with the protocol and the paper in front of it (core/pico_judgement.py). Left out of
    # dumps while empty, so a study extracted before these fields existed keeps its digest.
    population_match: Literal["match", "mismatch", "uncertain", ""] = Field(
        "",
        exclude_if=lambda value: not value,
        description=(
            "Judged against the protocol's Population: match when the trial enrolled the review's "
            "population (any wording, language or abbreviation), mismatch when it enrolled a different "
            "population, uncertain when the paper does not allow a judgement. mismatch needs "
            "population_match_quote."
        ),
    )
    population_match_quote: str = Field(
        "",
        exclude_if=lambda value: not value,
        description="Verbatim passage of the paper that supports population_match; required for mismatch.",
    )
    population_match_verified: SkipJsonSchema[bool | None] = Field(None, exclude_if=lambda value: value is None)
    intervention_match: Literal["match", "mismatch", "uncertain", ""] = Field(
        "",
        exclude_if=lambda value: not value,
        description=(
            "Judged against the protocol's Intervention: match when the trial's experimental arm "
            "receives the review's intervention (a drug of the same class, a combination that contains "
            "it, any wording or language), mismatch when it tests something else, uncertain when the "
            "paper does not allow a judgement. mismatch needs intervention_match_quote."
        ),
    )
    intervention_match_quote: str = Field(
        "",
        exclude_if=lambda value: not value,
        description="Verbatim passage of the paper that supports intervention_match; required for mismatch.",
    )
    intervention_match_verified: SkipJsonSchema[bool | None] = Field(None, exclude_if=lambda value: value is None)

    @model_validator(mode="before")
    @classmethod
    def coerce_none_strings(cls, data):
        """Convert None to defaults for all fields; coerce non-numeric strings
        to None for numeric fields (LLM sometimes returns 'not reported')."""
        if not isinstance(data, dict):
            return data
        # list fields: None → []
        if "authors" in data and data["authors"] is None:
            data["authors"] = []
        # str fields: None → ""
        str_fields = {
            "study_id", "title", "journal", "doi", "pmid",
            "study_design", "country", "population_description",
            "intervention_description", "control_description", "follow_up_duration",
            "source_type", "pdf_path", "metadata_source",
            "population_match_quote", "intervention_match_quote",
        }
        for key in str_fields:
            if key in data:
                data[key] = _coerce_llm_text(data[key])
        # A judgement outside the three ids is no judgement ("" = not stated); it never fails the extraction.
        for key in ("population_match", "intervention_match"):
            if key in data:
                value = str(data[key] or "").strip().lower()
                data[key] = value if value in {"match", "mismatch", "uncertain"} else ""
        # year: None or non-numeric string → 0
        if "year" in data:
            v = data["year"]
            if v is None:
                data["year"] = 0
            elif isinstance(v, str):
                try:
                    data["year"] = int(float(v.strip()))
                except (ValueError, TypeError):
                    data["year"] = 0
        # Coerce non-numeric strings to None for numeric-optional fields
        _numeric_fields = {
            "sample_size_intervention", "sample_size_control", "total_sample_size",
        }
        for key in _numeric_fields:
            if key in data:
                data[key] = _coerce_total_count(data[key])
        return data

    @field_validator("year")
    @classmethod
    def year_reasonable(cls, v):
        if v != 0 and (v < 1900 or v > 2100):
            raise ValueError(f"Year {v} is out of reasonable range (1900-2100)")
        return v


class ConflictNote(BaseModel):
    """A review note for internally conflicting or uncertain extracted data."""
    field: str = ""
    message: str = ""
    severity: str = "warning"
    observed_values: dict[str, Any] = {}
    sources: list[str] = []


class AlignmentDimension(BaseModel):
    """Independent source-based judgment, not permission or runtime provenance."""
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    status: Literal["match", "mismatch", "uncertain"]
    rationale: str = Field(min_length=1)
    quote: str = ""
    source_location: str = ""


class VerificationSource(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    quote: str = ""
    source_location: str = ""


class NumericFieldVerification(VerificationSource):
    field: str = Field(min_length=1)
    status: Literal["match", "mismatch", "uncertain"]
    reported_value: float | None = Field(default=None, strict=True, allow_inf_nan=False)
    rationale: str = Field(min_length=1)


class ExtractionDataIssue(VerificationSource):
    """A source-backed defect in one supplied row, not a clinical-fit verdict."""
    outcome_index: int = Field(ge=0, strict=True)
    field: str = Field(min_length=1, max_length=128)
    kind: Literal["incorrect_value", "missing_value", "source_conflict", "incorrect_metadata"]
    rationale: str = Field(min_length=1, max_length=2000)


class ExtractionDataIssueEvidence(BaseModel):
    """Runtime-owned unresolved issue, bound to the versions where it arose."""
    model_config = ConfigDict(extra="forbid")
    issue: ExtractionDataIssue
    field_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    row_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    protocol_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    source_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    checked_source_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")


class EndpointComponentVerification(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    source_component: str = ""
    protocol_component: str = ""
    relation: Literal["match", "extra", "missing", "uncertain"]


class ConditioningVariableVerification(VerificationSource):
    name: str = Field(min_length=1)
    timing: Literal["baseline", "postrandomization", "uncertain"]


class ContributingTrialUnit(VerificationSource):
    registry_id: str = ""
    trial_name: str = ""
    role: Literal["contributing", "mentioned_only", "uncertain"]


class ExtractionRowVerification(BaseModel):
    model_config = ConfigDict(extra="forbid")
    numeric_status: Literal["verified", "incorrect", "uncertain", "not_applicable"]
    numeric_findings: list[NumericFieldVerification]
    endpoint_relation: Literal["equivalent", "source_broader", "source_narrower", "different", "uncertain"]
    source_endpoint_definition: VerificationSource
    components: list[EndpointComponentVerification]
    estimand_relation: Literal["match", "mismatch", "uncertain"]
    randomized_comparison: bool | None
    postrandomization_conditioning: bool | None
    selection_timing: Literal["baseline", "postrandomization", "uncertain", "not_applicable"]
    conditioning_variables: list[ConditioningVariableVerification]
    estimand_support: VerificationSource
    trial_coverage: Literal["complete", "uncertain", "not_applicable"]
    trial_units: list[ContributingTrialUnit]


class EndpointSourceRange(BaseModel):
    """Runtime-owned identity of an unchanged catalogue range, never model text."""
    model_config = ConfigDict(extra="forbid", strict=True)
    catalogue_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    checked_source_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    source_id: str = Field(min_length=1, max_length=128)
    end_source_id: str = Field(min_length=1, max_length=128)
    start: int = Field(ge=0)
    end: int = Field(gt=0)
    start_byte: int = Field(ge=0)
    end_byte: int = Field(gt=0)
    text_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")


class EndpointResultSource(VerificationSource):
    source_range: EndpointSourceRange | None


class EndpointComponentBinding(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    component_index: int = Field(ge=0, strict=True)
    source_membership: Literal["included_in_selected_endpoint", "absent_from_selected_endpoint",
                               "belongs_to_other_endpoint", "uncertain"]
    target_result: EndpointResultSource
    support: VerificationSource
    rationale: str = Field(min_length=1, max_length=2000)


class ExtractionRowVerificationV3(ExtractionRowVerification):
    """Explicit endpoint membership; legacy field sets remain byte-compatible."""
    schema_version: Literal[3]
    selected_endpoint_result: EndpointResultSource
    definition_scope: Literal["selected_endpoint", "other_endpoint", "uncertain"]
    component_bindings: list[EndpointComponentBinding] = Field(max_length=128)

    @field_validator("schema_version", mode="before")
    @classmethod
    def strict_schema_version(cls, value):
        if type(value) is not int:
            raise ValueError("Endpoint verification schema_version must be an integer")
        return value


class PrimaryAlignmentAssessment(BaseModel):
    model_config = ConfigDict(extra="forbid")
    outcome_index: int = Field(ge=0, strict=True)
    outcome: AlignmentDimension
    population: AlignmentDimension
    contrast: AlignmentDimension
    verification: ExtractionRowVerificationV3 | ExtractionRowVerification | None = None


class PrimaryAlignmentAssessmentV3(PrimaryAlignmentAssessment):
    verification: ExtractionRowVerificationV3


class ExtractionReferenceEnvelope(RootModel[dict[str, Any]]):
    """Observe the actual envelope before independently validating each support leaf."""


class ExtractionSourceReceipt(BaseModel):
    """Runtime-owned reference to an immutable replayable source-resolution record."""
    model_config = ConfigDict(extra="forbid", strict=True)
    path: str = Field(min_length=1)
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")


class PrimaryAnalysisAlignment(BaseModel):
    """Runtime-created proof; model-facing schemas omit this field entirely."""
    model_config = ConfigDict(extra="forbid")
    schema_version: Literal[1] = 1
    assessment: PrimaryAlignmentAssessment
    assessor: str
    assessor_id: str = ""
    protocol_sha256: str
    row_sha256: str
    source_path: str
    source_sha256: str
    checked_source_path: str
    checked_source_sha256: str
    unresolved_data_issues: list[ExtractionDataIssueEvidence] = Field(default_factory=list)
    issue_history_complete: bool = False
    current_checkpoint_path: str = ""
    proof_id: str
    source_reference: ExtractionSourceReceipt | None = None


class OutcomeData(BaseModel):
    primary_analysis_alignment: SkipJsonSchema[PrimaryAnalysisAlignment | None] = None

    @field_validator("primary_analysis_alignment", mode="before")
    @classmethod
    def _read_alignment_proof(cls, value):
        if value is None or isinstance(value, PrimaryAnalysisAlignment):
            return value
        try:
            return PrimaryAnalysisAlignment.model_validate(value)
        except (ValueError, TypeError):
            return None

    """Outcome data extracted from a study, supporting multiple outcome types."""
    outcome_name: str = ""
    outcome_type: str = ""  # "continuous" / "dichotomous" / "time-to-event" / "proportion" / "correlation"
    # Which protocol outcome this row reports, as the extractor judged it:
    # "primary", "secondary", "other", or "" (not stated, older rows).
    protocol_outcome_role: str = ""
    # The same judgement as a closed id of the protocol's outcome list: "primary",
    # "secondary_<n>" (the n-th Secondary Outcome) or "other". Left out of dumps
    # while empty so rows extracted before it keep their digests.
    protocol_outcome_ref: str = Field("", exclude_if=lambda value: not value)
    # Whom the row reports on, as the extractor judged it: "overall" (the whole analysed population),
    # "review_population" (a stratum that is the review's own population when the trial enrolled a
    # broader one), "other_subgroup", or "" (not stated, older rows). Left out of dumps while empty.
    population_scope: str = Field("", exclude_if=lambda value: not value)
    # Unit of a continuous outcome's mean/SD as the source states it ("mL", "mmHg", "points on a 0-10 scale").
    # Left out of dumps while empty, like subgroup_values: rows extracted before this field keep their
    # digests (verification proofs and selection receipts are bound to them).
    measurement_unit: str = Field("", exclude_if=lambda value: not value)
    # How the quantity was measured, in the source's words ("calculated from haemoglobin", "drain output over
    # 24 h"); lets a stratum that merges results show when their definitions differ.
    measurement_definition: str = Field("", exclude_if=lambda value: not value)

    @model_validator(mode="before")
    @classmethod
    def coerce_none_strings(cls, data):
        if not isinstance(data, dict):
            return data
        # An absent field must remain unset for explicit-field refinement patches.
        if "adjustment_covariates" in data and data["adjustment_covariates"] is None:
            data["adjustment_covariates"] = []
        if _is_p_value_inequality(data.get("p_value_inequality") or ""):
            data["p_value"] = None

        str_fields = {
            "outcome_name", "outcome_type", "source_location", "source_quote",
            "reported_effect_measure", "reported_effect_scale",
            "prediction_model_id", "prediction_model_version",
            "prediction_validation_type", "prediction_performance_measure",
            "comparative_design", "contrast_id", "estimand_id", "precision_basis",
            "dose_response_design", "dose_unit", "p_value_inequality", "measurement_unit", "protocol_outcome_ref", "population_scope",
            "measurement_definition",
        }
        for key in str_fields:
            if key in data and data[key] is None:
                data[key] = ""
        # Coerce non-numeric strings and recoverable count mappings to None/scalars.
        _numeric_fields = {
            "mean_intervention", "sd_intervention", "n_intervention",
            "mean_control", "sd_control", "n_control",
            "median_intervention", "q1_intervention", "q3_intervention",
            "min_intervention", "max_intervention",
            "median_control", "q1_control", "q3_control",
            "min_control", "max_control",
            "events_intervention", "total_intervention",
            "events_control", "total_control",
            "effect_size", "ci_lower", "ci_upper", "p_value",
            "source_page", "hazard_ratio", "hr_ci_lower", "hr_ci_upper", "hr_se",
            "events", "total_n", "correlation_r", "correlation_n",
            "pyears_intervention", "pyears_control",
            "true_positive", "false_negative", "false_positive", "true_negative",
            "person_time",
            "reported_effect_standard_error",
            "prediction_performance_estimate", "prediction_performance_se",
            "prediction_performance_ci_lower", "prediction_performance_ci_upper",
            "prediction_sample_size", "prediction_events", "prediction_expected_events",
            "intracluster_correlation", "mean_cluster_size",
            "dose_value", "reference_dose_value",
        }
        _nullish = {"", "not reported", "nr", "n/a", "na", "unknown", "unclear",
                     "none", "-", "not applicable", "ns", "not significant"}
        _event_fields = {
            "events_intervention", "events_control", "events",
            "true_positive", "false_negative", "false_positive", "true_negative",
            "prediction_events",
        }
        _total_fields = {
            "n_intervention", "n_control", "total_intervention", "total_control",
            "total_n", "correlation_n",
            "prediction_sample_size",
        }
        _integer_scalar_fields = {"source_page"}
        def _is_nullish_count_value(value) -> bool:
            if value is None:
                return True
            if isinstance(value, str):
                return value.strip().lower() in _nullish
            return False

        def _append_count_conflict(field: str, original_value) -> None:
            if _is_nullish_count_value(original_value):
                return
            conflicts = data.setdefault("conflicts", [])
            if isinstance(conflicts, list):
                conflicts.append({
                    "field": field,
                    "severity": "warning",
                    "message": (
                        "Count fields require explicit whole-number counts. "
                        "Percentages, rates, proportions, and fractional values were not used."
                    ),
                    "observed_values": {field: original_value},
                    "sources": ["schema_count_validation"],
                })

        for key in _numeric_fields:
            val = data.get(key)
            if val is None:
                continue
            if key in _event_fields:
                coerced = _coerce_event_count(val)
                data[key] = coerced
                if coerced is None:
                    _append_count_conflict(key, val)
                continue
            if key in _total_fields:
                coerced = _coerce_total_count(val)
                data[key] = coerced
                if coerced is None:
                    _append_count_conflict(key, val)
                continue
            if key in _integer_scalar_fields:
                data[key] = _coerce_llm_scalar_number(val, integer=True)
                continue
            if isinstance(val, (dict, list, tuple)):
                data[key] = _coerce_llm_scalar_number(val, integer=False)
                continue
            if not isinstance(val, str):
                continue
            stripped = val.strip()
            if not stripped:
                data[key] = None
                continue
            low = stripped.lower().replace("＜", "<").replace("＞", ">")
            # p_value: use dedicated parser for formats like "p<0.01", "<0.05", "P = 0.03"
            if key == "p_value":
                if _is_p_value_inequality(stripped):
                    data["p_value_inequality"] = stripped
                parsed = _parse_p_value_string(stripped)
                data[key] = parsed
                continue
            # Nullish strings → None
            if low in _nullish:
                data[key] = None
                continue
            # Try numeric conversion
            try:
                num = float(stripped)
                data[key] = int(num) if key.startswith(("n_", "events", "total_", "source_page", "correlation_n")) else num
            except (ValueError, TypeError):
                data[key] = None
        return data
    # Continuous outcome fields
    mean_intervention: float | None = None
    sd_intervention: float | None = None
    n_intervention: int | None = None
    mean_control: float | None = None
    sd_control: float | None = None
    n_control: int | None = None
    # Median/IQR or median/range fields for continuous outcomes
    median_intervention: float | None = None
    q1_intervention: float | None = None
    q3_intervention: float | None = None
    min_intervention: float | None = None
    max_intervention: float | None = None
    median_control: float | None = None
    q1_control: float | None = None
    q3_control: float | None = None
    min_control: float | None = None
    max_control: float | None = None
    # Dichotomous outcome fields
    events_intervention: int | None = None
    total_intervention: int | None = None
    events_control: int | None = None
    total_control: int | None = None
    # Pre-computed effect size (if reported directly)
    effect_size: float | None = None
    ci_lower: float | None = None
    ci_upper: float | None = None
    p_value: float | None = None
    p_value_inequality: str = Field(default="", max_length=200,
        description="Original bounded p-value expression, such as p<0.001. Keep p_value null; never use the bound as exact precision.")

    @field_validator("p_value_inequality")
    @classmethod
    def valid_p_value_inequality(cls, value):
        if value and not _is_p_value_inequality(value):
            raise ValueError("p_value_inequality must retain an inequality, or be empty when absent")
        return value
    reported_effect_measure: str = ""
    reported_effect_standard_error: float | None = None
    reported_effect_scale: str = "original"
    reported_effect_adjusted: bool = False
    adjustment_covariates: list[str] = []
    # Evidence traceability
    source_location: str = ""  # e.g. "Table 2, page 5"
    source_quote: str = ""     # verbatim quote from paper
    source_page: int | None = None       # From [PAGE N] markers
    source_section: str | None = None    # e.g. "Results", "Table 2"
    source_quote_verified: bool | None = None
    source_quote_match: str | None = None
    extraction_confidence: str | None = None
    conflicts: list[ConflictNote] = []
    user_override_applied: bool = False
    override_revision: int | None = None
    timepoint: str | None = None
    accepted_timepoint: str | None = None
    timepoint_adjudication: str | None = None
    timepoint_adjudication_note: str | None = None
    manual_adjudication: bool | None = None
    # Subgroup info
    subgroup: str | None = None
    # The extractor's closed value of each protocol subgroup variable for this
    # contrast: variable id -> one value of core/subgroup_vocabulary.py's
    # vocabulary. `subgroup` is open language ("Topical (intra-articular)
    # route", "Topical (intra-articular) TXA"); grouping on it split one route
    # into one-study labels on 2026-09-28 (ma-001). Only the form is handled
    # here (a token's case and separators; anything but text is dropped): the
    # vocabulary is the protocol's, so the extraction agent and the method
    # executor refuse - and count - an id or value outside it.
    # Left out of every dump while empty, so the fingerprints of rows
    # extracted before this field (their verification proofs, ledger
    # bindings, selection receipts) are unchanged.
    subgroup_values: dict[str, str] = Field(default_factory=dict, exclude_if=lambda value: not value)

    @field_validator("subgroup_values", mode="before")
    @classmethod
    def _canonical_subgroup_values(cls, value):
        if not isinstance(value, dict):
            return {}
        return {
            (_subgroup_token(key) or key.strip()): (_subgroup_token(item) or item.strip())
            for key, item in value.items()
            if isinstance(key, str) and isinstance(item, str) and key.strip() and item.strip()
        }
    # Time-to-event (HR) fields
    hazard_ratio: float | None = None
    hr_ci_lower: float | None = None
    hr_ci_upper: float | None = None
    hr_se: float | None = None
    # Proportion fields (single-arm)
    events: int | None = None
    total_n: int | None = None
    # Correlation fields
    correlation_r: float | None = None
    correlation_n: int | None = None
    # Incidence rate fields (person-years for IRR)
    pyears_intervention: float | None = None
    pyears_control: float | None = None
    # Single-arm incidence rate fields
    person_time: float | None = None
    person_time_unit: str = "person_years"
    # Diagnostic accuracy 2x2 table
    true_positive: int | None = None
    false_negative: int | None = None
    false_positive: int | None = None
    true_negative: int | None = None
    diagnostic_threshold: str = ""
    # Prediction-model external validation performance
    prediction_model_id: str = ""
    prediction_model_version: str = ""
    prediction_validation_type: str = ""
    prediction_performance_measure: str = ""
    prediction_performance_estimate: float | None = None
    prediction_performance_se: float | None = None
    prediction_performance_ci_lower: float | None = None
    prediction_performance_ci_upper: float | None = None
    prediction_sample_size: int | None = None
    prediction_events: int | None = None
    prediction_expected_events: float | None = None
    # NMA fields
    treatment_arm: str | None = None
    reference_arm: str | None = None
    # The extractor's judgment of what each arm receives, against the
    # protocol's own intervention and comparator (ARM_REVIEW_ROLES). Labels
    # are open language ("No TXA", "Saline", "Group 3"); the role is the
    # closed field deterministic code matches on. A value outside the
    # vocabulary is refused (stored empty), and an empty role falls back to
    # the older label matching, so saved extractions still replay.
    treatment_arm_role: str = ""
    reference_arm_role: str = ""

    @field_validator("treatment_arm_role", "reference_arm_role", mode="before")
    @classmethod
    def _refuse_unknown_arm_role(cls, value):
        text = str(value or "").strip().lower()
        return text if text in ARM_REVIEW_ROLES else ""
    # Design-aware comparative-effect fields for complex RCTs and NMA.
    comparative_design: str = ""
    contrast_id: str = ""
    estimand_id: str = ""
    precision_basis: str = ""
    covariance_with: dict[str, float] = {}
    # How a covariance entry was obtained, keyed like covariance_with. Two
    # exist, both written by reconciliation and re-derived by verification
    # instead of being looked for as a quotation they cannot be:
    # "derived:shared_control_arm_summaries" (this row's own verified
    # control-arm SD and size) and "derived:no_shared_arm" (exactly 0: the two
    # contrasts compare disjoint randomized groups).
    covariance_basis: dict[str, str] = {}
    paired_analysis: bool = False
    intracluster_correlation: float | None = None
    mean_cluster_size: float | None = None
    # Aggregate categorical dose-response fields.
    dose_response_design: str = ""
    dose_value: float | None = None
    reference_dose_value: float | None = None
    dose_unit: str = ""
    # Provenance for arm denominators when not quoted verbatim (e.g. recovered
    # deterministically from reported arm percentages). Empty when totals are
    # taken directly from the source text.
    denominator_source: str = ""

    @field_validator("sd_intervention", "sd_control")
    @classmethod
    def sd_non_negative(cls, v):
        if v is not None and v < 0:
            raise ValueError(f"Standard deviation must be non-negative, got {v}")
        return v

    @field_validator("n_intervention", "n_control", "total_intervention", "total_control")
    @classmethod
    def sample_size_positive(cls, v):
        if v is not None and v <= 0:
            raise ValueError(f"Sample size must be positive, got {v}")
        return v

    @field_validator("ci_upper")
    @classmethod
    def ci_order(cls, v, info):
        ci_lower = info.data.get("ci_lower")
        if v is not None and ci_lower is not None and v < ci_lower:
            raise ValueError(f"CI upper ({v}) must be >= CI lower ({ci_lower})")
        return v

    @field_validator("p_value")
    @classmethod
    def p_value_valid(cls, v):
        if v is not None and (v < 0 or v > 1):
            raise ValueError(f"p-value must be between 0 and 1, got {v}")
        return v

    @field_validator("correlation_r")
    @classmethod
    def correlation_range(cls, v):
        if v is not None and (v < -1 or v > 1):
            raise ValueError(f"Correlation must be between -1 and 1, got {v}")
        return v


class ExtractedStudy(BaseModel):
    """Complete extracted data for one study."""
    characteristics: StudyCharacteristics
    outcomes: list[OutcomeData] = []
    quality_notes: str = ""
