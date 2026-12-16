"""Data model for one full analysis run.

Everything numeric in these models comes from the openFDA data layer and
the deterministic signals layer. LLM-produced fields are clearly separated
(:class:`Interpretation`) and may be absent when the run degraded.
"""

from __future__ import annotations

from datetime import datetime, timezone
import math
from typing import Any, Literal

from pydantic import BaseModel, Field, computed_field

from safety_agent.evidence.label_check import LabelCheckReport
from safety_agent.evidence.models import EvidenceLayerResult
from safety_agent import number_display as shown
from safety_agent.analysis.top_pt_filter import REACTION


class CountBucket(BaseModel):
    """One count-query bucket, e.g. (2021, 1234) for a yearly trend."""

    term: str
    count: int


class CaseOverview(BaseModel):
    """FAERS case-profile aggregates for the target drug."""

    total_reports: int
    yearly: list[CountBucket] = Field(default_factory=list)
    #: The same yearly counts without the role and route filters (live only):
    #: a year the filters nearly empty is visible against it.
    yearly_unfiltered: list[CountBucket] = Field(default_factory=list)
    sex: list[CountBucket] = Field(default_factory=list)
    age_buckets: list[CountBucket] = Field(default_factory=list)
    outcomes: list[CountBucket] = Field(default_factory=list)
    countries: list[CountBucket] = Field(default_factory=list)
    concomitant_drugs: list[CountBucket] = Field(default_factory=list)
    indications: list[CountBucket] = Field(default_factory=list)

    @property
    def yearly_count_interpretation(self) -> dict[str, str]:
        """Annual count aggregation does not measure individual reporting delays."""
        return {
            "scope": "reported_counts", "reporting_lag_analysis": "not_performed",
            "causal_explanations": "hypotheses_only",
        }


class NormalizedReaction(BaseModel):
    query: str
    normalized: str | None
    method: str
    confidence: float


class UnresolvedReaction(BaseModel):
    """A requested ADR term no rule, vocabulary or confirmation could map."""

    query: str
    method: str
    candidates: list[str] = Field(default_factory=list)


class EventOverlap(BaseModel):
    """Reports that carry two of the requested events together, for the drug."""

    reactions: list[str]
    reports: int


class IndicationStratumEstimate(BaseModel):
    """One PT inside the same-indication stratum (``U ∩ I``), or why it has none.

    Computed only when the caller named an indication. ``ok`` carries the
    stratum 2x2 and its metrics under the same signal rule as the main row;
    ``not_estimable`` means no report in the stratum carries the PT;
    ``inconsistent`` means the live counts could not form a stratum table
    contained in the main one; ``failed`` means its counts could not be read.
    The main row stands in every case.
    """

    status: Literal["ok", "not_estimable", "inconsistent", "failed"]
    reason: str = ""
    a: float | None = None
    b: float | None = None
    c: float | None = None
    d: float | None = None
    n: float | None = None
    haldane_anscombe_applied: bool | None = None
    ror: float | None = None
    ror_ci95_lower: float | None = None
    ror_ci95_upper: float | None = None
    prr: float | None = None
    ic025: float | None = None
    is_signal: bool | None = None


class SignalRow(BaseModel):
    """One drug-ADR pair: 2x2 cells plus the full metrics panel.

    ``user-pooled`` is the report-level endpoint of all requested PTs together
    (a report counts once however many of them it carries).
    """

    reaction: str
    source: Literal["user-specified", "user-pooled", "top-pt"]
    a: float
    b: float
    c: float
    d: float
    n: float
    haldane_anscombe_applied: bool
    ror: float
    ror_ci95_lower: float
    ror_ci95_upper: float
    prr: float
    prr_ci95_lower: float
    prr_ci95_upper: float
    chi2: float
    #: The Yates-corrected chi2 the PRR criterion of Evans et al. (2001) reads.
    chi2_yates: float | None = None
    ic: float
    ic025: float
    ebgm: float
    eb05: float
    #: The statistical rule only (safety_agent.signals.rules). Whether the PT is
    #: a reaction at all is ``pt_category``; ``clinical_signal`` reads both.
    is_signal: bool
    expected_count: float | None = None
    gps_prior_id: str | None = None
    #: ``reaction`` or a non-reaction category of data/pt_categories.json.
    pt_category: str = REACTION
    #: The same PT inside the same-indication stratum; None when no indication
    #: was requested or the stratum as a whole could not be computed.
    indication_stratum: IndicationStratumEstimate | None = None

    @computed_field
    @property
    def clinical_signal(self) -> bool:
        """``is_signal`` and the PT is a reaction, not a product issue, error,
        use circumstance, efficacy failure, outcome or the disease's own course."""
        return bool(self.is_signal and self.pt_category == REACTION)

    @computed_field
    @property
    def expected_count_calculation(self) -> dict[str, object]:
        """Expose raw margins with the engine's recorded E, not ratio pseudocounts."""
        raw_cells = {key: value if math.isfinite(value) else None
                     for key, value in {"a": self.a, "b": self.b, "c": self.c, "d": self.d, "n": self.n}.items()}
        drug_margin, event_margin = self.a + self.b, self.a + self.c
        drug_margin = drug_margin if math.isfinite(drug_margin) else None
        event_margin = event_margin if math.isfinite(event_margin) else None
        expected = self.expected_count
        expected = expected if expected is not None and math.isfinite(expected) else None
        expected_display = shown.estimate(expected)
        worked = None
        if expected_display is not None and drug_margin is not None and event_margin is not None and math.isfinite(self.n) and self.n > 0:
            worked = ("E = (a+b) × (a+c) / N = "
                      f"{shown.count(drug_margin)} × {shown.count(event_margin)} / "
                      f"{shown.count(self.n)} ≈ {expected_display}")
        return {
            "raw_cells": raw_cells,
            "drug_margin": drug_margin, "event_margin": event_margin,
            "expected_count": expected, "worked_example": worked,
            "cell_basis": "observed_without_continuity_correction",
        }

    @computed_field
    @property
    def display(self) -> dict[str, str | None]:
        """What a report states for this row (safety_agent.number_display).

        The raw values stay for machines; the report-writing model copies these.
        IC025 and EB05 share their estimate's decimals, and gain one where a
        bound that excludes the null would otherwise round onto it.
        """
        ror = shown.interval(self.ror, self.ror_ci95_lower, self.ror_ci95_upper, kind="ratio")
        prr = shown.interval(self.prr, self.prr_ci95_lower, self.prr_ci95_upper, kind="ratio")
        ic = shown.interval(self.ic, self.ic025, None, kind="estimate")
        ebgm = shown.interval(self.ebgm, self.eb05, None, kind="ratio")
        return {
            "a": shown.count(self.a), "b": shown.count(self.b), "c": shown.count(self.c),
            "d": shown.count(self.d), "n": shown.count(self.n),
            "ror": ror["estimate"], "ror_ci95_lower": ror["lower"], "ror_ci95_upper": ror["upper"],
            "ror_ci95": ror["interval"],
            "prr": prr["estimate"], "prr_ci95_lower": prr["lower"], "prr_ci95_upper": prr["upper"],
            "prr_ci95": prr["interval"],
            "chi2": shown.estimate(self.chi2),
            "ic": ic["estimate"], "ic025": ic["lower"],
            "ebgm": ebgm["estimate"], "eb05": ebgm["lower"],
            "expected_count": shown.estimate(self.expected_count),
        }


class FocusAdrInterpretation(BaseModel):
    reaction: str
    text: str


class Interpretation(BaseModel):
    """LLM narrative over the finished statistics (never new numbers)."""

    overview: str = ""
    demographics: str = ""
    outcomes: str = ""
    signal_commentary: str = ""
    label_commentary: str = ""
    focus_adrs: list[FocusAdrInterpretation] = Field(default_factory=list)


class AnalysisResult(BaseModel):
    """Full pipeline output; the report layer renders exactly this."""

    drug_query: str
    drug_normalized: str
    drug_candidates: list[str] = Field(default_factory=list)
    reactions: list[NormalizedReaction]
    language: str = "zh"
    overview: CaseOverview
    signals: list[SignalRow]
    label_check: LabelCheckReport | None = None
    evidence: EvidenceLayerResult | None = None
    interpretation: Interpretation | None = None
    llm_status: Literal["ok", "degraded", "not_configured"] = "ok"
    degradation_notes: list[str] = Field(default_factory=list)
    #: Reaction terms with zero FAERS reports. Named here rather than turned
    #: into a zero-cell-corrected row whose ROR is d/b.
    unmatched_reactions: list[str] = Field(default_factory=list)
    #: Requested terms that were not normalized to a MedDRA PT; each was left
    #: out of the target-ADR statistics, named here with its candidates.
    unresolved_reactions: list[UnresolvedReaction] = Field(default_factory=list)
    query_urls: dict[str, str] = Field(default_factory=dict)
    #: Reports carrying each pair of the requested events together (drug-scoped).
    event_overlaps: list[EventOverlap] = Field(default_factory=list)
    #: The openFDA generic names the drug predicate matched (live), so a
    #: combination product counted as exposure is visible.
    matched_product_names: list[CountBucket] = Field(default_factory=list)
    #: Terms the automatic panel skipped as not adverse reactions (closed list).
    top_pt_excluded: list[str] = Field(default_factory=list)
    # Query conventions actually applied (transparency for the report):
    drug_field: str = "union"
    ps_only: bool = True
    drug_field_used: str | None = None  # the name field(s) the live exposure set used
    #: Live exposure-set coverage: reports each drug-name field caught alone and
    #: their union (the exposure set itself). None on a frozen snapshot.
    drug_coverage: dict | None = None
    data_source: Literal["openfda_live", "frozen_faers"] = "openfda_live"
    suspect_binding: Literal[
        "report_contains_suspect_approximation", "same_drug_object", "target_name_only"
    ] = "report_contains_suspect_approximation"
    suspect_roles: list[str] = Field(default_factory=lambda: ["PS", "SS"])
    administration_routes: list[str] = Field(default_factory=list)
    route_binding: Literal[
        "none", "same_drug_object", "report_contains_route_approximation"
    ] = "none"
    #: Machine-readable requested vs applied vs unsupported scope record per source.
    scope_audit: dict[str, Any] = Field(default_factory=dict)
    study_date_from: str | None = None
    study_date_to: str | None = None
    background_date_from: str | None = None
    background_date_to: str | None = None
    snapshot_id: str | None = None
    snapshot_source: str | None = None
    snapshot_sha256: str | None = None
    snapshot_extracted_at: str | None = None
    snapshot_deduplication: str | None = None
    #: Case versions received and dropped by the deduplication (None when the
    #: snapshot was built elsewhere and does not say).
    snapshot_reports_received: int | None = None
    snapshot_duplicates_removed: int | None = None
    #: The openFDA FAERS release(s) the live counts came from: each answer's
    #: meta.last_updated. One date unless a release check failed mid-cache.
    openfda_last_updated: list[str] = Field(default_factory=list)
    statistics_version: str = "gps-v2"
    gps_prior_fitted: bool = False
    gps_prior_id: str | None = None
    #: The indication the caller asked to stratify by (None: not requested,
    #: and no stratum query was sent).
    indication: str | None = None
    #: The stratum as a whole: status (computed | empty | no_comparators |
    #: inconsistent | failed | not_searchable | not_computed_frozen_tier),
    #: reason, basis, its margins and searches. None when not requested.
    indication_stratum: dict | None = None
    generated_at: datetime = Field(
        default_factory=lambda: datetime.now(timezone.utc)
    )
