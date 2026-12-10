"""Request/response schemas for the REST API.

Validation lives here (pydantic) so route handlers never face malformed
input — validation failures become a clean 422 via the global handler,
never an NPE-style crash.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field, field_validator


class AnalyzeRequest(BaseModel):
    drug: str = Field(min_length=1, max_length=200)
    reactions: list[str] = Field(default_factory=list, max_length=20)
    indication: str | None = Field(
        default=None,
        max_length=300,
        description=(
            "Optional. When given (live openFDA tier), every signal row also gets a "
            "same-indication 2x2: the drug set and the background are both restricted "
            "to reports listing this indication (report-level)."
        ),
    )
    language: Literal["zh", "en"] = Field(
        default="zh",
        description=(
            "Only 'zh' is implemented. 'en' is accepted by the schema but the report "
            "and the model prompts are still Chinese; it is NOT a working English mode."
        ),
    )

    @field_validator("drug")
    @classmethod
    def drug_not_blank(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("drug must not be blank")
        return cleaned

    @field_validator("reactions", mode="before")
    @classmethod
    def reactions_default_empty(cls, value: object) -> object:
        # null reactions are treated as "not provided", not an error
        return [] if value is None else value

    @field_validator("reactions")
    @classmethod
    def reactions_clean(cls, value: list[str]) -> list[str]:
        return [item.strip() for item in value if isinstance(item, str) and item.strip()][:20]


class AnalyzeAccepted(BaseModel):
    jobId: str


class ClassAnalyzeRequest(BaseModel):
    class_id: str = Field(min_length=1, max_length=100)
    reactions: list[str] = Field(default_factory=list, max_length=20)
    role_codes: list[Literal["PS", "SS", "C", "I"]] = Field(
        default_factory=lambda: ["PS"]
    )

    @field_validator("class_id")
    @classmethod
    def class_id_not_blank(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("class_id must not be blank")
        return cleaned

    @field_validator("reactions")
    @classmethod
    def class_reactions_clean(cls, value: list[str]) -> list[str]:
        cleaned = list(
            dict.fromkeys(
                item.strip()
                for item in value
                if isinstance(item, str) and item.strip()
            )
        )
        if any(len(item) > 200 for item in cleaned):
            raise ValueError("each reaction must be at most 200 characters")
        return cleaned[:20]

    @field_validator("role_codes")
    @classmethod
    def role_codes_not_empty(cls, value: list[str]) -> list[str]:
        if not value:
            raise ValueError("role_codes must not be empty")
        return list(dict.fromkeys(value))


class ErrorBody(BaseModel):
    code: int
    msg: str


class JobStatusResponse(BaseModel):
    status: Literal["queued", "running", "succeeded", "failed"]
    progress: int = Field(ge=0, le=100)
    stage: str
    error: str | None = None
    result: dict | None = None


class SignalRowOut(BaseModel):
    reaction: str
    pt_category: str = "reaction"
    #: is_signal (the statistical rule) and the PT is a reaction.
    clinical_signal: bool = False
    a: float
    b: float
    c: float
    d: float
    n: float
    ror: float
    ror_ci95_lower: float
    ror_ci95_upper: float
    prr: float
    prr_ci95_lower: float
    prr_ci95_upper: float
    chi2: float
    ic: float
    ic025: float
    ebgm: float
    eb05: float
    expected_count: float
    haldane_anscombe_applied: bool
    gps_prior_id: str | None = None
    is_signal: bool
    a_same_indication: float | None = None
    ror_same_indication: float | None = None
    ror_same_indication_ci95_lower: float | None = None
    ror_same_indication_ci95_upper: float | None = None
    ic025_same_indication: float | None = None
    is_signal_same_indication: bool | None = None


class SignalInput(BaseModel):
    """How one input reaction was understood."""

    query: str
    normalized: str
    method: str
    confidence: float
    duplicate_of_earlier_input: bool = False


class UnresolvedInput(BaseModel):
    query: str
    method: str
    confidence: float = 0.0
    candidates: list[str] = Field(default_factory=list)


class SignalsResponse(BaseModel):
    drug: str
    drug_normalized: str
    drug_field_used: Literal[
        "union", "openfda_generic", "activesubstance", "medicinalproduct", "frozen_normalized"
    ]
    drug_normalization: dict | None = None
    #: Live exposure-set coverage: reports per name field and their union.
    drug_coverage: dict | None = None
    indication: str | None = None
    indication_stratum: dict | None = None
    inputs: list[SignalInput] = Field(default_factory=list)
    unresolved: list[UnresolvedInput] = Field(default_factory=list)
    ps_only: bool
    data_source: Literal["openfda_live", "frozen_faers"]
    suspect_binding: Literal[
        "report_contains_suspect_approximation", "same_drug_object", "target_name_only"
    ]
    suspect_roles: list[str]
    administration_routes: list[str] = Field(default_factory=list)
    snapshot_id: str | None = None
    snapshot_source: str | None = None
    snapshot_sha256: str | None = None
    snapshot_extracted_at: str | None = None
    snapshot_deduplication: str | None = None
    study_date_from: str | None = None
    study_date_to: str | None = None
    background_date_from: str | None = None
    background_date_to: str | None = None
    statistics_version: str = "gps-v2"
    gps_prior_fitted: bool = False
    gps_prior_id: str | None = None
    rows: list[SignalRowOut]
    query_urls: dict[str, str]
