"""The shared service context reads its scope and its GPS prior from the settings at construction.

The managed runner (``safety_agent.analysis.runner``) assembles every run through ``ServiceContext``;
these checks hold that assembly without any network.
"""

from __future__ import annotations

from pathlib import Path

from pydantic import SecretStr

from safety_agent.api.service import ServiceContext
from safety_agent.core.config import Settings
from safety_agent.evidence.evimed import EviMedEvidenceClient
from safety_agent.faers import FrozenFAERSSnapshot
from safety_agent.openfda.client import CountTerm
from safety_agent.signals import (
    MGPSFitResult,
    MGPSPrior,
    gps_prior_fit_id,
    gps_scope_fingerprint,
    write_gps_fit_artifact,
)

DATA = Path(__file__).parent / "data"


class StubOpenFDA:
    async def count_total(self, search: str | None = None) -> int:
        if search is None:
            return 2000
        drug = 'patient.drug.medicinalproduct:"atorvastatin"' in search
        reaction = "patient.reaction.reactionmeddrapt" in search
        if drug and reaction:
            return 10
        if drug:
            if "receivedate" in search:
                return 5
            if "patientonsetage" in search:
                return 20
            if "seriousness" in search:
                return 30
            return 100
        if reaction:
            return 30
        return 0

    async def count_terms(self, field: str, search: str | None = None, *, limit: int = 100):
        if field == "patient.reaction.reactionmeddrapt.exact":
            return [CountTerm("Myalgia", 35), CountTerm("Nausea", 40)]
        if field == "patient.drug.medicinalproduct.exact":
            return [CountTerm("ATORVASTATIN", 100)]
        if field == "patient.patientsex":
            return [CountTerm("1", 55), CountTerm("2", 45)]
        return [CountTerm("us", 80)]

    async def search_labels(self, drug=None, *, search=None, limit=3):
        return []

    async def aclose(self) -> None:
        return None


def test_service_loads_snapshot_bound_gps_prior_artifact(tmp_path):
    fingerprint = "b" * 64
    fit_id = gps_prior_fit_id(
        data_fingerprint=fingerprint,
        alpha1=0.3,
        beta1=0.2,
        alpha2=2.5,
        beta2=3.0,
        weight=0.4,
    )
    fit = MGPSFitResult(
        prior=MGPSPrior(
            0.3,
            0.2,
            2.5,
            3.0,
            0.4,
            fitted=True,
            fit_id=fit_id,
        ),
        negative_log_likelihood=10.0,
        converged=True,
        iterations=20,
        observations=100,
        data_fingerprint=fingerprint,
        message="converged",
        successful_starts=3,
        near_optimal_starts=3,
        parameter_agreement_starts=3,
    )
    prior_path = write_gps_fit_artifact(
        fit,
        tmp_path / "gps-prior.json",
        snapshot_id="synthetic-binding-v1",
        snapshot_sha256=FrozenFAERSSnapshot.from_path(
            DATA / "faers_report_binding.json"
        ).provenance.sha256,
        scope_fingerprint=gps_scope_fingerprint(
            date_from="2020-01-01", date_to="2020-12-31"
        ),
    )
    settings = Settings(
        deepseek_api_key=SecretStr(""),
        faers_snapshot_path=DATA / "faers_report_binding.json",
        faers_study_date_from="2020-01-01",
        faers_study_date_to="2020-12-31",
        gps_prior_artifact_path=prior_path,
    )
    service = ServiceContext(
        settings,
        openfda=StubOpenFDA(),
        llm=None,
        evidence=EviMedEvidenceClient("", ""),
        jobs_dir=tmp_path / "jobs",
    )
    assert service.gps_prior == fit.prior
    assert service.study_date_from.isoformat() == "2020-01-01"
    assert service.study_date_to.isoformat() == "2020-12-31"


def test_service_accepts_live_scope_controls_without_snapshot(tmp_path):
    settings = Settings(
        deepseek_api_key=SecretStr(""),
        faers_drug_aliases="lipitor,atorvastatin calcium",
        faers_suspect_roles="PS,SS",
        faers_administration_routes="048",
        faers_study_date_from="2020-01-01",
        faers_study_date_to="2020-12-31",
        faers_background_date_from="2019-01-01",
        faers_background_date_to="2021-12-31",
    )
    service = ServiceContext(
        settings,
        openfda=StubOpenFDA(),
        llm=None,
        evidence=EviMedEvidenceClient("", ""),
        jobs_dir=tmp_path,
    )
    assert service.drug_aliases == ("lipitor", "atorvastatin calcium")
    assert service.suspect_roles == frozenset({"PS", "SS"})
    assert service.drug_routes == ("048",)
    assert service.study_date_from.isoformat() == "2020-01-01"
    assert service.background_date_from.isoformat() == "2019-01-01"
