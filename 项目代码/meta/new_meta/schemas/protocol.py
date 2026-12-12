"""Research protocol and PICO data models."""
from __future__ import annotations

import re
from typing import Any, Literal

from pydantic import PrivateAttr, BaseModel, Field, RootModel, field_validator, model_validator


class PICO(BaseModel):
    """Population, Intervention, Comparator, Outcome framework."""
    population: str
    intervention: str
    comparator: str
    outcome_primary: str
    outcomes_secondary: list[str] = []


class ResearchProtocol(BaseModel):
    """Full research protocol derived from PICO and user input."""
    _scope_receipt: dict = PrivateAttr(default_factory=dict)
    research_question: str
    pico: PICO
    study_design: str = "RCT"  # "RCT" / "observational" / "both" — kept for backward compat
    study_designs: list[str] = []  # ["RCT", "cohort", "case-control", "cross-sectional", "case-series"]

    @model_validator(mode="after")
    def _sync_study_design(self):
        if self.study_designs and len(self.study_designs) > 1 or (
            self.study_designs and self.study_design == "RCT" and "RCT" not in self.study_designs
        ):
            object.__setattr__(self, "study_design", " / ".join(self.study_designs))
        elif self.study_designs and len(self.study_designs) == 1:
            object.__setattr__(self, "study_design", self.study_designs[0])
        return self
    inclusion_criteria: list[str] = []
    exclusion_criteria: list[str] = []
    databases: list[str] = ["PubMed"]
    date_range: str = ""  # e.g. "2010-2025"
    language: str = Field(
        "No language restriction",
        description=(
            "A publication-language restriction only when the question states one (for example "
            "'English-language trials only'); otherwise exactly 'No language restriction'."
        ),
    )
    effect_measure: str = Field(
        "MD",
        description=(
            "One of OR, RR, RD, MD, SMD, HR, PROP, COR, IRR: the measure the primary outcome's "
            "source trials report. HR for a time-to-event outcome analysed with censoring "
            "(overall or event-free survival, time to first event); RR or OR for a binary outcome "
            "at a fixed time point (alive or dead at day 28); MD or SMD for a continuous outcome."
        ),
    )
    model_preference: str = "random"  # "fixed" / "random"
    tau_estimator: str = "DL"  # "DL" / "REML" / "HKSJ"
    outcome_direction: Literal["lower", "higher", "unspecified"] = Field(
        default="unspecified",
        # Left out of dumps while unspecified, so protocols written before the field keep their fingerprints
        # (scope-source ids and primary-alignment bindings are hashed from the dump).
        exclude_if=lambda value: value == "unspecified",
        description=(
            "Which direction of the primary outcome is desirable, for ranking treatments in a network "
            "meta-analysis: 'lower' when a smaller value is better (mortality, events, pain, bleeding), "
            "'higher' when a larger value is better (response, remission, survival). Leave 'unspecified' "
            "when the question does not say; no ranking is then computed."
        ),
    )
    subgroup_variables: list[str] = []
    # Versioned method-planning fields. Empty review_family retains deterministic
    # backward-compatible inference for legacy protocols.
    review_family: str = ""
    primary_outcome_type: Literal[
        "", "dichotomous", "continuous", "time_to_event", "count", "proportion",
        "incidence_rate", "diagnostic_accuracy", "discrimination", "calibration",
        "overall_performance", "any",
    ] = Field(
        default="",
        description=(
            "Statistical outcome type: choose exactly one canonical enum value. "
            "Keep disease names, composite endpoint components and time horizons in "
            "pico.outcome_primary, never append them to this type. Empty is reserved "
            "for legacy protocols whose type is inferred from the method fields."
        ),
    )

    @field_validator("primary_outcome_type", mode="before")
    @classmethod
    def _normalize_primary_outcome_type(cls, value):
        """Preserve the method normalizer's exact aliases; never infer from prose."""
        if not isinstance(value, str):
            return value
        if not value.strip():
            return ""
        normalized = re.sub(r"[^a-z0-9]+", "_", value.strip().lower()).strip("_")
        aliases = {
            "binary": "dichotomous",
            "categorical": "dichotomous",
            "survival": "time_to_event",
            "time_event": "time_to_event",
            "incidence": "incidence_rate",
            "overall": "overall_performance",
        }
        return aliases.get(normalized, normalized) if normalized else value

    protocol_version: str = "1.0"
    # NMA support
    interventions: list[str] = []  # Multiple interventions for network meta-analysis
    analysis_type: str = "pairwise"  # "pairwise" / "network"


class ProtocolScopeField(BaseModel):
    field: str
    status: Literal["match", "mismatch", "uncertain"]
    basis: Literal["explicit", "not_explicit"]
    original_quote: str
    rationale: str


class ProtocolScopeAssessment(BaseModel):
    fields: list[ProtocolScopeField]


class ProtocolScopeReferenceField(BaseModel):
    """Internal transport; the runtime resolves source_id into the public quote."""
    model_config = {"extra": "forbid"}
    field: str
    status: Literal["match", "mismatch", "uncertain"]
    basis: Literal["explicit", "not_explicit"]
    source_id: str
    rationale: str


class ProtocolScopeReferenceAssessment(BaseModel):
    model_config = {"extra": "forbid"}
    fields: list[ProtocolScopeReferenceField]


class ProtocolScopeReferenceEnvelope(RootModel[dict[str, Any]]):
    """Observe original row data before strict per-field scope validation."""
