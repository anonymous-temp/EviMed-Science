"""Data model for one full analysis run.

Everything numeric in these models comes from the openFDA data layer and
the deterministic signals layer. LLM-produced fields are clearly separated
(:class:`Interpretation`) and may be absent when the run degraded.
"""

from __future__ import annotations

from datetime import datetime, timezone
import math
from typing import Literal

from pydantic import BaseModel, Field, computed_field

from safety_agent.evidence.label_check import LabelCheckReport
from safety_agent.evidence.models import EvidenceLayerResult
from safety_agent import number_display as shown
from safety_agent.signals.pt_categories import REACTION, pt_category


class CountBucket(BaseModel):
    """One count-query bucket, e.g. (2021, 1234) for a yearly trend."""

    term: str
    count: int


class CaseOverview(BaseModel):
    """FAERS case-profile aggregates for the target drug."""

    total_reports: int
    yearly: list[CountBucket] = Field(default_factory=list)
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


class SignalRow(BaseModel):
    """One drug-ADR pair: 2x2 cells plus the full metrics panel."""

    reaction: str
    source: Literal["user-specified", "top-pt"]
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
    ic: float
    ic025: float
    ebgm: float
    eb05: float
    #: The statistical rule only (safety_agent.signals.rules). Whether the PT is
    #: a reaction at all is ``pt_category``; read ``clinical_signal`` for both.
    is_signal: bool
    expected_count: float | None = None
    gps_prior_id: str | None = None
    #: ``reaction`` or one of the non-reaction categories of data/pt_categories.json.
    pt_category: str = REACTION
    #: Same-indication stratum (only when an indication was given): drug set and
    #: background both restricted to reports listing that indication. Report-level.
    a_same_indication: float | None = None
    ror_same_indication: float | None = None
    ror_same_indication_ci95_lower: float | None = None
    ror_same_indication_ci95_upper: float | None = None
    ic025_same_indication: float | None = None
    is_signal_same_indication: bool | None = None

    @computed_field
    @property
    def clinical_signal(self) -> bool:
        """``is_signal`` and the PT is a reaction, not a product issue, error,
        efficacy failure, outcome or the disease's own course."""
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
        same: dict[str, str | None] = {
            "ror_same_indication": None, "ror_same_indication_ci95": None,
            "ror_same_indication_ci95_lower": None, "ror_same_indication_ci95_upper": None,
            "ic025_same_indication": None,
        }
        if self.ror_same_indication is not None:
            stratum_ror = shown.interval(
                self.ror_same_indication,
                self.ror_same_indication_ci95_lower,
                self.ror_same_indication_ci95_upper,
                kind="ratio",
            )
            same["ror_same_indication"] = stratum_ror["estimate"]
            same["ror_same_indication_ci95"] = stratum_ror["interval"]
            same["ror_same_indication_ci95_lower"] = stratum_ror["lower"]
            same["ror_same_indication_ci95_upper"] = stratum_ror["upper"]
            same["ic025_same_indication"] = shown.estimate(self.ic025_same_indication)
        return {
            **same,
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


def signal_row_from_analysis(
    reaction: str,
    source: str,
    table,
    metrics,
    decision,
    *,
    gps_prior_id: str | None,
    stratum=None,
) -> SignalRow:
    """The one place a SignalRow is assembled from an analysed 2x2 table.

    ``stratum`` is an optional ``(table, metrics, decision)`` for the
    same-indication 2x2 of the same PT.
    """
    extra: dict = {}
    if stratum is not None:
        stratum_table, stratum_metrics, stratum_decision = stratum
        extra = {
            "a_same_indication": stratum_table.a,
            "ror_same_indication": stratum_metrics.ror.value,
            "ror_same_indication_ci95_lower": stratum_metrics.ror.ci95_lower,
            "ror_same_indication_ci95_upper": stratum_metrics.ror.ci95_upper,
            "ic025_same_indication": stratum_metrics.ic.ic025,
            "is_signal_same_indication": stratum_decision.is_signal,
        }
    return SignalRow(
        reaction=reaction,
        source=source,  # type: ignore[arg-type]
        a=table.a,
        b=table.b,
        c=table.c,
        d=table.d,
        n=table.n,
        haldane_anscombe_applied=metrics.haldane_anscombe_applied,
        ror=metrics.ror.value,
        ror_ci95_lower=metrics.ror.ci95_lower,
        ror_ci95_upper=metrics.ror.ci95_upper,
        prr=metrics.prr.value,
        prr_ci95_lower=metrics.prr.ci95_lower,
        prr_ci95_upper=metrics.prr.ci95_upper,
        chi2=metrics.chi2.value,
        ic=metrics.ic.value,
        ic025=metrics.ic.ic025,
        ebgm=metrics.ebgm.value,
        eb05=metrics.ebgm.eb05,
        is_signal=decision.is_signal,
        expected_count=metrics.ebgm.expected,
        gps_prior_id=gps_prior_id,
        pt_category=pt_category(reaction),
        **extra,
    )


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
    # Query conventions actually applied (transparency for the report):
    drug_field: str = "union"
    ps_only: bool = True
    drug_field_used: str | None = None  # the name field(s) the live exposure set used
    #: The aliases (brand and code names) the exposure set was searched with.
    drug_aliases: list[str] = Field(default_factory=list)
    #: Live exposure-set coverage: reports each name field caught and their
    #: union (the exposure set itself). None on a frozen snapshot.
    drug_coverage: dict | None = None
    #: The indication the same-indication stratum was restricted to, and its
    #: two margins; None when no indication was given.
    indication: str | None = None
    indication_stratum: dict | None = None
    data_source: Literal["openfda_live", "frozen_faers"] = "openfda_live"
    suspect_binding: Literal[
        "report_contains_suspect_approximation", "same_drug_object", "target_name_only"
    ] = "report_contains_suspect_approximation"
    suspect_roles: list[str] = Field(default_factory=lambda: ["PS", "SS"])
    administration_routes: list[str] = Field(default_factory=list)
    study_date_from: str | None = None
    study_date_to: str | None = None
    background_date_from: str | None = None
    background_date_to: str | None = None
    snapshot_id: str | None = None
    snapshot_source: str | None = None
    snapshot_sha256: str | None = None
    snapshot_extracted_at: str | None = None
    snapshot_deduplication: str | None = None
    #: The openFDA FAERS release(s) the live counts came from: each answer's
    #: meta.last_updated. One date unless a release check failed mid-cache.
    openfda_last_updated: list[str] = Field(default_factory=list)
    statistics_version: str = "gps-v2"
    gps_prior_fitted: bool = False
    gps_prior_id: str | None = None
    generated_at: datetime = Field(
        default_factory=lambda: datetime.now(timezone.utc)
    )
