"""Property tests for F3: same-drug-object role/route enforcement and scope audit.

Covers:
1. Same-drug-object binding on FrozenFAERSSnapshot and SQLiteFAERSSnapshot:
   - Pinned counterexample: target drug is SS while another drug is PS -> excluded from PS-only cohort.
   - Pinned counterexample: target drug is IV while another drug is ORAL -> excluded from ORAL cohort.
   - Positive control: target drug is PS and ORAL (label or ICH E2B code 048) -> included.
2. Sources without role or route support report those filters under ``unsupported``,
   never under ``applied``.
3. Live openFDA reports PS-only widening (PS -> PS+SS), report-level role/route
   approximations, and non-Latin aliases under ``scope.unsupported``.
4. ``evimed_runner`` persists its own request payload as an auditable work file
   (``job-request.json``) and writes structured ``scope.{requested,applied,unsupported}``.
"""

from __future__ import annotations

import asyncio
import json
from datetime import date
from pathlib import Path

import httpx
import pytest
import respx
from hypothesis import example, given, settings, strategies as st

import evimed_runner
from safety_agent.analysis.pipeline import AnalysisPipeline
from safety_agent.analysis.runner import effective_scope, module_ledger
from safety_agent.analysis.scope import (
    ALL_FAERS_ROLES,
    SourceCapabilities,
    build_scope_audit,
    frozen_faers_capabilities,
    openfda_live_capabilities,
)
from safety_agent.faers import (
    DrugEntry,
    DrugScope,
    FrozenFAERSSnapshot,
    ReportRecord,
    SnapshotProvenance,
    SQLiteFAERSSnapshot,
    write_sqlite_snapshot,
)
from safety_agent.normalize.routes import resolve_route, route_match_forms
from safety_agent.openfda.client import EVENT_ENDPOINT, OpenFDAClient

SETTINGS = settings(max_examples=120, deadline=None)
FEW = settings(max_examples=50, deadline=None)

_ROLES = ("PS", "SS", "C", "I")
_ROUTES = ("Oral", "048", "PO", "Intravenous", "IV", "042", "Nasal", "045", None)
_DRUG_NAMES = (
    ("OSIMERTINIB", ("osimertinib",)),
    ("TAGRISSO", ("osimertinib", "tagrisso")),
    ("AZD9291", ("osimertinib", "azd9291")),
    ("ASPIRIN", ("aspirin",)),
    ("CISPLATIN", ("cisplatin",)),
)
_REACTIONS = ("cardiac failure", "ejection fraction decreased", "nausea")

_drug_spec = st.tuples(
    st.sampled_from(_DRUG_NAMES),
    st.sampled_from(_ROLES),
    st.sampled_from(_ROUTES),
)
_report_spec = st.tuples(
    st.lists(_drug_spec, min_size=1, max_size=4),
    st.sets(st.sampled_from(_REACTIONS), min_size=1, max_size=3),
    st.integers(2016, 2025),
    st.integers(1, 12),
    st.integers(1, 28),
)
_table_strategy = st.lists(_report_spec, min_size=2, max_size=25)


def _build_records(specs) -> list[ReportRecord]:
    records: list[ReportRecord] = []
    for idx, (drug_specs, reactions, year, month, day) in enumerate(specs, start=1):
        drugs = tuple(
            DrugEntry(
                medicinal_product=prod,
                normalized_names=norm_names,
                role_code=role,
                route=route,
            )
            for (prod, norm_names), role, route in drug_specs
        )
        records.append(
            ReportRecord(
                primary_id=f"p{idx}",
                case_id=f"c{idx}",
                case_version=1,
                received_date=date(year, month, day),
                drugs=drugs,
                reactions=tuple(sorted(reactions)),
            )
        )
    return records


def _same_drug_matches(drug: DrugEntry, names: set[str], roles: set[str], route_forms: set[str]) -> bool:
    candidates = {drug.medicinal_product.casefold(), *(n.casefold() for n in drug.normalized_names)}
    if not (candidates & names):
        return False
    if drug.role_code not in roles:
        return False
    if route_forms:
        if drug.route is None or drug.route.strip().casefold() not in route_forms:
            return False
    return True


def _brute_same_object_cells(
    records: list[ReportRecord],
    *,
    names: set[str],
    roles: set[str],
    route_forms: set[str],
    reaction: str,
    study_from: date,
    study_to: date,
    bg_from: date,
    bg_to: date,
) -> tuple[int, int, int, int]:
    exposed = []
    comparator = []
    for rec in records:
        if not (bg_from <= rec.received_date <= bg_to):
            continue
        is_target = any(_same_drug_matches(d, names, roles, route_forms) for d in rec.drugs)
        if is_target:
            if study_from <= rec.received_date <= study_to:
                exposed.append(rec)
        else:
            comparator.append(rec)
    has_rx = lambda r: any(rx.casefold() == reaction for rx in r.reactions)  # noqa: E731
    a = sum(has_rx(r) for r in exposed)
    b = len(exposed) - a
    c = sum(has_rx(r) for r in comparator)
    d = len(comparator) - c
    return a, b, c, d


# Pinned counterexamples + positive control for F3:
#   r1: osimertinib is SS+Oral while aspirin is PS+Oral -> MUST be excluded from PS-only ORAL cohort
#   r2: osimertinib is PS+IV while aspirin is C+Oral   -> MUST be excluded from PS-only ORAL cohort
#   r3: osimertinib (TAGRISSO) is PS+Oral              -> positive control, MUST be included
#   r4: cisplatin PS+IV comparator report              -> background comparator
_PINNED_F3_TABLE = [
    (
        [(("OSIMERTINIB", ("osimertinib",)), "SS", "Oral"), (("ASPIRIN", ("aspirin",)), "PS", "Oral")],
        {"cardiac failure"},
        2024,
        5,
        10,
    ),
    (
        [(("OSIMERTINIB", ("osimertinib",)), "PS", "IV"), (("ASPIRIN", ("aspirin",)), "C", "Oral")],
        {"cardiac failure"},
        2024,
        6,
        15,
    ),
    (
        [(("TAGRISSO", ("osimertinib", "tagrisso")), "PS", "048")],
        {"cardiac failure"},
        2024,
        7,
        20,
    ),
    (
        [(("CISPLATIN", ("cisplatin",)), "PS", "Intravenous")],
        {"nausea"},
        2020,
        3,
        1,
    ),
]


@FEW
@given(table=_table_strategy)
@example(table=_PINNED_F3_TABLE)
def test_F3_same_drug_object_role_and_route_binding_matches_exact_cohort(table, tmp_path_factory):
    """Role and route must bind to the SAME drug object that matched the drug name.

    A report where the target drug is SS and another drug is PS, or where the
    target drug is IV and another drug is oral, must never enter a PS-only ORAL
    cohort on either the JSON or SQLite FAERS backend.
    """
    records = _build_records(table)
    provenance = SnapshotProvenance(
        snapshot_id="f3-prop-v1",
        source="synthetic",
        extracted_at="2026-12-14",
        deduplication="latest_case_version",
    )
    in_memory = FrozenFAERSSnapshot(records, provenance)
    sqlite_path = write_sqlite_snapshot(
        records, provenance, tmp_path_factory.mktemp("f3sq") / "faers.sqlite"
    )
    on_disk = SQLiteFAERSSnapshot.from_path(sqlite_path)

    scope = DrugScope(
        names=("osimertinib", "azd9291", "tagrisso"),
        role_codes=frozenset({"PS"}),
        routes=("ORAL",),
        date_from="2023-01-01",
        date_to="2025-12-31",
        background_date_from="2016-01-01",
        background_date_to="2025-12-31",
    )
    expected_a, expected_b, expected_c, expected_d = _brute_same_object_cells(
        records,
        names={"osimertinib", "azd9291", "tagrisso"},
        roles={"PS"},
        route_forms=set(route_match_forms("ORAL")),
        reaction="cardiac failure",
        study_from=date(2023, 1, 1),
        study_to=date(2025, 12, 31),
        bg_from=date(2016, 1, 1),
        bg_to=date(2025, 12, 31),
    )

    for backend in (in_memory, on_disk):
        counts = backend.contingency(scope, "cardiac failure")
        a = counts.joint
        b = counts.drug_total - counts.joint
        c = counts.event_total - counts.joint
        d = counts.grand_total - counts.drug_total - c
        assert (a, b, c, d) == (expected_a, expected_b, expected_c, expected_d)
        assert backend.overview(scope).total_reports == expected_a + expected_b


def test_F3_pinned_counterexamples_and_positive_control(tmp_path):
    """Explicit check on the pinned counterexamples + positive control."""
    records = _build_records(_PINNED_F3_TABLE)
    provenance = SnapshotProvenance(
        snapshot_id="f3-pinned-v1",
        source="synthetic",
        extracted_at="2026-12-14",
        deduplication="latest_case_version",
    )
    in_memory = FrozenFAERSSnapshot(records, provenance)
    on_disk = SQLiteFAERSSnapshot.from_path(
        write_sqlite_snapshot(records, provenance, tmp_path / "pinned.sqlite")
    )
    scope = DrugScope(
        names=("osimertinib", "azd9291", "tagrisso"),
        role_codes=frozenset({"PS"}),
        routes=("ORAL",),
        date_from="2023-01-01",
        date_to="2025-12-31",
        background_date_from="2016-01-01",
        background_date_to="2025-12-31",
    )
    for backend in (in_memory, on_disk):
        counts = backend.contingency(scope, "cardiac failure")
        # Only r3 (PS + 048/oral) is exposed; r1 (SS+oral, other PS) and r2 (PS+IV, other oral) are excluded.
        assert counts.drug_total == 1
        assert counts.joint == 1
        # r1 and r2 are excluded from exposed cohort and remain in background (2 cardiac failure comparators, 1 nausea).
        assert counts.event_total == 3
        assert counts.grand_total == 4

    # Positive control through full AnalysisPipeline on frozen snapshot:
    class NormalizationOnlyOpenFDA:
        async def count_total(self, search=None):
            if search and any(
                token in search
                for token in ("drugcharacterization", "drugadministrationroute", "reactionmeddrapt")
            ):
                raise AssertionError(f"frozen tier must not query openFDA for counts: {search}")
            return 100

        async def count_terms(self, *_args, **_kwargs):
            return []

        async def search_labels(self, *_args, **_kwargs):
            return []

    pipeline = AnalysisPipeline(
        openfda=NormalizationOnlyOpenFDA(),
        faers_snapshot=on_disk,
        drug_aliases=("AZD9291", "泰瑞沙", "TAGRISSO"),
        suspect_roles=frozenset({"PS"}),
        drug_routes=("ORAL",),
        study_date_from="2023-01-01",
        study_date_to="2025-12-31",
        background_date_from="2016-01-01",
        background_date_to="2025-12-31",
        top_pt_count=0,
    )
    result = asyncio.run(pipeline.run("osimertinib", ["cardiac failure"]))
    assert result.overview.total_reports == 1
    assert result.signals[0].a == 1
    assert result.suspect_binding == "same_drug_object"
    assert result.route_binding == "same_drug_object"
    assert result.scope_audit["exact"] is True
    assert result.scope_audit["unsupported"] == []
    assert result.scope_audit["applied"]["suspectRoles"] == ["PS"]
    assert result.scope_audit["applied"]["administrationRoutes"] == ["oral"]
    assert result.scope_audit["applied"]["sameDrugObjectRole"] is True
    assert result.scope_audit["applied"]["sameDrugObjectRoute"] is True
    assert module_ledger(result)["scopeEnforcement"]["status"] == "ok"


@SETTINGS
@given(
    roles=st.sets(st.sampled_from(_ROLES), min_size=1, max_size=4),
    routes=st.lists(st.sampled_from(["ORAL", "IV", "NASAL"]), max_size=2, unique=True),
)
@example(roles={"PS"}, routes=["ORAL"])
def test_F3_source_without_role_or_route_support_reports_unsupported_never_applied(roles, routes):
    """A source without role (or route) support must report it as unsupported, never applied."""
    no_role_source = SourceCapabilities(
        source="legacy_aggregate",
        supports_role_filter=False,
        separates_ps_ss=False,
        binds_role_to_same_drug_object=False,
        supports_route_filter=False,
        binds_route_to_same_drug_object=False,
        supports_non_latin_aliases=True,
        supports_indication_stratum=False,
    )
    audit = build_scope_audit(
        no_role_source,
        drug_query="osimertinib",
        drug_normalized="osimertinib",
        requested_roles=frozenset(roles),
        requested_routes=routes,
    )
    codes = {item["code"] for item in audit["unsupported"]}
    if set(roles) < ALL_FAERS_ROLES:
        assert audit["applied"]["suspectRoles"] is None
        assert audit["applied"]["sameDrugObjectRole"] is False
        assert "role_filter_unsupported" in codes
        assert audit["exact"] is False
    else:
        assert "role_filter_unsupported" not in codes
    if routes:
        assert audit["applied"]["administrationRoutes"] is None
        assert audit["applied"]["administrationRouteCodes"] is None
        assert audit["applied"]["sameDrugObjectRoute"] is False
        assert "route_filter_unsupported" in codes
        assert audit["exact"] is False
    else:
        assert "route_filter_unsupported" not in codes


@SETTINGS
@given(
    roles=st.sets(st.sampled_from(_ROLES), min_size=1, max_size=4),
    routes=st.lists(st.sampled_from(["ORAL", "IV", "NASAL"]), max_size=2, unique=True),
    aliases=st.lists(st.sampled_from(["AZD9291", "TAGRISSO", "泰瑞沙"]), max_size=3, unique=True),
)
@example(roles={"PS"}, routes=["ORAL"], aliases=["AZD9291", "泰瑞沙", "TAGRISSO"])
def test_F3_openfda_live_audit_reports_widening_and_cross_object_limits(roles, routes, aliases):
    """openfda_live must disclose PS->PS+SS widening, flattened-array limits, and non-Latin aliases."""
    audit = build_scope_audit(
        openfda_live_capabilities(supports_role_filter=True),
        drug_query="osimertinib",
        drug_normalized="osimertinib",
        requested_aliases=aliases,
        requested_roles=frozenset(roles),
        requested_routes=routes,
    )
    codes = {item["code"] for item in audit["unsupported"]}
    role_set = set(roles)
    if role_set in ({"PS"}, {"SS"}, {"PS", "C"}, {"SS", "C"}, {"PS", "I"}, {"SS", "I"}, {"PS", "C", "I"}, {"SS", "C", "I"}):
        assert "role_ps_ss_not_separable" in codes
        assert "PS" in audit["applied"]["suspectRoles"] and "SS" in audit["applied"]["suspectRoles"]
    else:
        assert "role_ps_ss_not_separable" not in codes
    if role_set < ALL_FAERS_ROLES:
        assert "same_drug_object_role_unsupported" in codes
        assert audit["applied"]["sameDrugObjectRole"] is False
    else:
        assert "same_drug_object_role_unsupported" not in codes
    if routes:
        assert "same_drug_object_route_unsupported" in codes
        assert audit["applied"]["routeBinding"] == "report_contains_route_approximation"
        assert audit["applied"]["sameDrugObjectRoute"] is False
    else:
        assert "same_drug_object_route_unsupported" not in codes
    if "泰瑞沙" in aliases:
        assert "non_latin_aliases_unsupported" in codes
        assert "泰瑞沙" not in audit["applied"]["drugAliases"]
    else:
        assert "non_latin_aliases_unsupported" not in codes
    assert audit["exact"] == (len(audit["unsupported"]) == 0)
    assert audit["sources"]["openfda_live"]["unsupported"] == audit["unsupported"]


def test_F3_live_pipeline_with_role_filter_disabled_reports_role_unsupported():
    """End-to-end AnalysisPipeline with ps_only=False reports requested PS as unsupported, never applied."""
    base = "https://api.fda.gov"

    def responder(request: httpx.Request) -> httpx.Response:
        if request.url.params.get("count"):
            return httpx.Response(200, json={"results": [{"term": "Cardiac failure", "count": 5}]})
        return httpx.Response(200, json={"meta": {"results": {"total": 100}}, "results": []})

    with respx.mock:
        respx.get(f"{base}/{EVENT_ENDPOINT}").mock(side_effect=responder)

        async def _go():
            async with OpenFDAClient(base, backoff_initial=0.001, backoff_cap=0.002) as client:
                pipeline = AnalysisPipeline(
                    openfda=client,
                    ps_only=False,
                    suspect_roles=frozenset({"PS"}),
                    drug_routes=("ORAL",),
                    top_pt_count=0,
                )
                return await pipeline.run("osimertinib", ["cardiac failure"])

        result = asyncio.run(_go())

    audit = result.scope_audit
    assert audit["requested"]["suspectRoles"] == ["PS"]
    assert audit["applied"]["suspectRoles"] is None
    assert any(u["code"] == "role_filter_unsupported" for u in audit["unsupported"])
    assert any(u["code"] == "same_drug_object_route_unsupported" for u in audit["unsupported"])
    assert effective_scope(result)["applied"]["suspectRoles"] is None
    assert module_ledger(result)["scopeEnforcement"]["status"] == "degraded"


def test_F3_route_match_forms_symmetry_and_disjointness():
    """ORAL/048/PO match each other; IV/Intravenous match each other; 042 stays narrow."""
    assert {"oral", "048", "po"} <= route_match_forms("ORAL")
    assert {"oral", "048", "po"} <= route_match_forms("048")
    assert {"iv", "intravenous", "040", "041", "042"} <= route_match_forms("IV")
    assert {"iv", "intravenous", "040", "041", "042"} <= route_match_forms("INTRAVENOUS")
    assert route_match_forms("ORAL").isdisjoint(route_match_forms("IV"))
    assert "040" not in route_match_forms("042")
    assert "intravenous" not in route_match_forms("042")
    assert resolve_route("ORAL") == ("048",)


def test_F3_evimed_runner_saves_request_payload_and_scope_audit(tmp_path, monkeypatch):
    """evimed_runner writes job-request.json and structured scope.{requested,applied,unsupported}."""
    records = _build_records(_PINNED_F3_TABLE)
    provenance = SnapshotProvenance(
        snapshot_id="f3-runner-v1",
        source="synthetic",
        extracted_at="2026-12-14",
        deduplication="latest_case_version",
    )
    snapshot_path = write_sqlite_snapshot(records, provenance, tmp_path / "runner.sqlite")

    from pydantic import SecretStr
    from safety_agent.core.config import Settings

    monkeypatch.setattr(
        "safety_agent.analysis.runner.get_settings",
        lambda: Settings(
            deepseek_api_key=SecretStr(""),
            faers_snapshot_path=snapshot_path,
        ),
    )

    payload = {
        "drug": "osimertinib",
        "reactions": ["cardiac failure"],
        "drugAliases": ["Osimertinib", "AZD9291", "泰瑞沙", "TAGRISSO"],
        "suspectRoles": ["PS"],
        "administrationRoutes": ["ORAL"],
        "studyDateFrom": "2023-01-01",
        "studyDateTo": "2025-12-31",
        "backgroundDateFrom": "2016-01-01",
        "backgroundDateTo": "2025-12-31",
        "outputLanguage": "zh",
    }
    request_file = tmp_path / "input-request.json"
    request_file.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    out_dir = tmp_path / "out"

    assert evimed_runner.run(request_file, out_dir) == 0

    saved_request = out_dir / "job-request.json"
    assert saved_request.is_file()
    assert json.loads(saved_request.read_text(encoding="utf-8")) == payload

    result = json.loads((out_dir / "result.json").read_text(encoding="utf-8"))
    assert result["status"] == "succeeded"
    assert result["request"] == "job-request.json"
    assert "job-request.json" in result["artifacts"]
    assert result["scope"]["exact"] is True
    assert result["scope"]["unsupported"] == []
    assert result["scope"]["requested"]["suspectRoles"] == ["PS"]
    assert result["scope"]["applied"]["suspectRoles"] == ["PS"]
    assert result["scope"]["applied"]["suspectBinding"] == "same_drug_object"
    assert result["scope"]["applied"]["routeBinding"] == "same_drug_object"
    assert result["scope"]["sources"]["frozen_faers"]["exact"] is True
    assert result["modules"]["scopeEnforcement"]["status"] == "ok"

    # Also verify signal-provenance.json carries the same structured scope audit
    prov = json.loads((out_dir / "signal-provenance.json").read_text(encoding="utf-8"))
    assert prov["scope"]["requested"]["suspectRoles"] == ["PS"]
    assert prov["scope"]["applied"]["suspectRoles"] == ["PS"]
    assert prov["scope"]["unsupported"] == []
    assert prov["route_binding"] == "same_drug_object"
    assert prov["scope_exact"] == "true"
