"""M3, M4, M5, M8, M9, M11 and L2 from the 2026-12-10 review."""

from __future__ import annotations

import io
import json
import sys
from pathlib import Path

import pytest

from safety_agent.analysis.models import CountBucket
from safety_agent.analysis.overview import OverviewBuilder, merge_case_insensitive
from safety_agent.analysis.pipeline import AnalysisPipeline
from safety_agent.analysis.runner import module_ledger
from safety_agent.evidence.label_check import (
    LabelCheckReport,
    LabelCheckResult,
    _collect_sections,
    _LLMCheckOutput,
    check_label_coverage,
)
from safety_agent.evidence.models import EvidenceLayerResult
from safety_agent.normalize.drugs import normalize_drug
from safety_agent.openfda.client import CountTerm, DrugLabel
from safety_agent.openfda.queries import FIELD_DRUG_EXACT, FIELD_REACTION

ROOT = Path(__file__).resolve().parents[1]


def _label(brands, generics, **sections) -> DrugLabel:
    base = dict(
        set_id="set-1", effective_time=None, brand_names=tuple(brands),
        generic_names=tuple(generics), boxed_warning=(), adverse_reactions=(),
        warnings=(), warnings_and_cautions=(),
    )
    base.update({key: tuple(value) for key, value in sections.items()})
    return DrugLabel(**base)


# ----------------------------------------------------------------------- M5

class _BrandOpenFDA:
    """openFDA knows "nubeqa" as a product name and its label names the ingredient."""

    def __init__(self, labels):
        self._labels = labels

    async def count_total(self, search=None):
        return 5_308

    async def search_labels(self, drug=None, *, search=None, limit=3):
        return self._labels


async def test_a_brand_name_openfda_confirms_becomes_its_generic_ingredient():
    client = _BrandOpenFDA([_label(["NUBEQA"], ["DAROLUTAMIDE"])])
    result = await normalize_drug("Nubeqa", client=client)
    assert result.normalized == "darolutamide"
    assert result.method == "brand-label-generic"
    assert result.mapped_from == "nubeqa"
    assert result.confidence == pytest.approx(0.9)


async def test_a_generic_name_or_a_combination_label_is_left_alone():
    generic = _BrandOpenFDA([_label(["Glucophage"], ["METFORMIN HYDROCHLORIDE"])])
    result = await normalize_drug("metformin", client=generic)
    assert (result.normalized, result.mapped_from) == ("metformin", None)

    combination = _BrandOpenFDA([_label(["DUETACT"], ["PIOGLITAZONE", "GLIMEPIRIDE"])])
    result = await normalize_drug("duetact", client=combination)
    assert (result.normalized, result.mapped_from) == ("duetact", None)

    unreadable = _BrandOpenFDA([])
    assert (await normalize_drug("nubeqa", client=unreadable)).normalized == "nubeqa"


async def test_two_labels_that_disagree_on_the_ingredient_leave_the_name_alone():
    client = _BrandOpenFDA(
        [_label(["XYZ"], ["ALPHA"]), _label(["XYZ"], ["BETA"])]
    )
    assert (await normalize_drug("xyz", client=client)).normalized == "xyz"


# ----------------------------------------------------------------------- M3

async def test_the_targets_own_label_brand_names_leave_the_comedication_list():
    class Nubeqa:
        async def count_total(self, search=None):
            return 5_894

        async def count_terms(self, field, search=None, *, limit=100):
            if field == FIELD_DRUG_EXACT:
                return [
                    CountTerm("NUBEQA", 5_306), CountTerm("DAROLUTAMIDE", 4_000),
                    CountTerm("LEUPROLIDE", 900), CountTerm("XGEVA", 300),
                ]
            if field == "patient.drug.drugindication.exact":
                return [
                    CountTerm("PROSTATE CANCER", 25_815), CountTerm("Prostate cancer", 6_717),
                    CountTerm("Hypertension", 139),
                ]
            if field == "patient.patientsex":
                return [CountTerm("1", 5_000)]
            return [CountTerm("us", 10)]

        async def search_labels(self, drug=None, *, search=None, limit=3):
            return [_label(["NUBEQA"], ["DAROLUTAMIDE"])]

    result = await AnalysisPipeline(
        openfda=Nubeqa(), llm=None, evidence=None, top_pt_count=0
    ).run("darolutamide", [])
    assert [b.term for b in result.overview.concomitant_drugs] == ["LEUPROLIDE", "XGEVA"]
    # one bucket for the two spellings of the indication, the larger one names it
    assert result.overview.indications[0] == CountBucket(term="PROSTATE CANCER", count=32_532)
    assert len([b for b in result.overview.indications if "prostate" in b.term.casefold()]) == 1


def test_case_insensitive_merge_sums_and_keeps_the_largest_spelling():
    merged = merge_case_insensitive(
        [
            CountBucket(term="Hypertension", count=139),
            CountBucket(term="Prostate cancer", count=6_717),
            CountBucket(term="PROSTATE CANCER", count=25_815),
            CountBucket(term="prostate  cancer", count=3),
        ]
    )
    assert merged == [
        CountBucket(term="PROSTATE CANCER", count=32_535),
        CountBucket(term="Hypertension", count=139),
    ]


def test_live_headings_do_not_claim_role_bound_comedication():
    from test_report import _result

    from safety_agent.report.markdown import render_markdown

    live = render_markdown(_result())
    assert "同报告中出现的其他药品" in live and "不区分角色" in live
    assert "### 3.5 合并用药" not in live
    frozen = render_markdown(_result(data_source="frozen_faers", suspect_binding="same_drug_object"))
    assert "### 3.5 合并用药(top 10,C 角色" in frozen


# ----------------------------------------------------------------------- M4

def test_label_hit_windows_find_the_american_spelling_beyond_the_head():
    """The review's case: PT "diarrhoea", label text "diarrhea" at 3,683."""
    text = "x" * 3_600 + " The most common adverse reaction was diarrhea in 12% of patients. " + "y" * 3_000
    label = _label(["NUBEQA"], ["DAROLUTAMIDE"], adverse_reactions=[text])
    sections, truncated = _collect_sections([label], ["diarrhoea"])
    assert "diarrhea in 12%" in sections["adverse_reactions"]
    assert truncated is True  # a head of 2,000 characters never reached it


def test_label_hit_windows_use_the_words_of_a_multiword_pt():
    text = "a" * 4_000 + " Hyperplasia of the prostatic tissue was seen. " + "b" * 3_000
    label = _label(["X"], ["Y"], warnings=[text])
    sections, _ = _collect_sections([label], ["prostatic specific antigen increased"])
    assert "prostatic tissue" in sections["warnings"]
    # words that name no reaction ("increased") do not pull windows in
    noise = "c" * 4_000 + " levels increased slightly " + "d" * 3_000
    sections, _ = _collect_sections([_label(["X"], ["Y"], warnings=[noise])], ["fall increased"])
    assert "levels increased slightly" not in sections["warnings"]


class _OneLabel:
    def __init__(self, label):
        self._label = label

    async def search_labels(self, drug=None, *, search=None, limit=2):
        return [self._label]


class _Unlabeled:
    async def complete_json(self, messages, *, schema, tier, **kwargs):
        return _LLMCheckOutput(checks=[LabelCheckResult(reaction="fall", status="unlabeled")])


async def test_nothing_found_in_a_truncated_label_is_undetermined_not_unlabeled():
    long_label = _label(["B"], ["G"], adverse_reactions=["z" * 20_000])
    report = await check_label_coverage(_OneLabel(long_label), _Unlabeled(), "g", ["fall"])
    assert report.status == "ok"
    assert report.checks[0].status == "undetermined"
    assert "未确定" in report.note

    short_label = _label(["B"], ["G"], adverse_reactions=["Short text, no mention."])
    report = await check_label_coverage(_OneLabel(short_label), _Unlabeled(), "g", ["fall"])
    assert report.checks[0].status == "unlabeled"  # the whole label was read


def test_the_report_names_an_undetermined_check():
    from test_report import _result

    from safety_agent.report.markdown import render_markdown

    result = _result(
        label_check=LabelCheckReport(
            drug="x", status="ok",
            checks=[LabelCheckResult(reaction="fall", status="undetermined")],
        )
    )
    assert "未确定" in render_markdown(result)


# ----------------------------------------------------------------------- M9

def _ledger(**overrides):
    from test_report import _result

    return module_ledger(_result(**overrides))


def test_the_ledger_reports_the_evidence_layer_as_disabled_failed_or_ok():
    disabled = _ledger(evidence=EvidenceLayerResult(enabled=False, status="disabled", note="n/a"))
    assert disabled["evidenceRetrieval"]["status"] == "disabled"
    failed = _ledger(evidence=EvidenceLayerResult(enabled=True, status="failed", note="检索失败"))
    assert failed["evidenceRetrieval"]["status"] == "failed"
    assert failed["evidenceRetrieval"]["reason"] == "检索失败"
    ok = _ledger(evidence=EvidenceLayerResult(enabled=True, status="ok", note="3 条"))
    assert ok["evidenceRetrieval"]["status"] == "ok"
    assert _ledger(evidence=None)["evidenceRetrieval"]["status"] == "disabled"


def test_the_ledger_reports_the_label_check_from_its_actual_status():
    def with_status(status, note=""):
        return _ledger(label_check=LabelCheckReport(drug="x", status=status, note=note))

    assert with_status("ok")["labelCheck"]["status"] == "ok"
    assert with_status("no_label_data", "none")["labelCheck"]["status"] == "degraded"
    assert with_status("llm_unavailable", "llm")["labelCheck"]["status"] == "degraded"
    assert with_status("unavailable", "openFDA down")["labelCheck"]["status"] == "failed"
    assert _ledger(label_check=None, llm_status="not_configured")["labelCheck"]["status"] == "skipped"


async def test_a_run_with_no_evidence_layer_is_not_ok_in_the_ledger():
    from safety_agent.openfda.queries import FIELD_REACTION_EXACT

    class Min:
        async def count_total(self, search=None):
            return 100

        async def count_terms(self, field, search=None, *, limit=100):
            return [CountTerm("us", 10)]

        async def search_labels(self, drug=None, *, search=None, limit=3):
            return []

    result = await AnalysisPipeline(
        openfda=Min(), llm=None, evidence=None, top_pt_count=0
    ).run("atorvastatin", ["myalgia"])
    ledger = module_ledger(result)
    assert ledger["evidenceRetrieval"]["status"] == "disabled"
    assert ledger["labelCheck"]["status"] == "skipped"


def test_the_effective_scope_carries_the_applied_roles_routes_and_windows():
    from test_report import _result

    from safety_agent.analysis.runner import effective_scope

    scope = effective_scope(
        _result(
            suspect_roles=["PS", "SS"], administration_routes=["oral"],
            study_date_from="2020-01-01", background_date_to="2024-09-30",
            drug_aliases=["Lipitor"],
        )
    )
    assert scope["suspectRoles"] == ["PS", "SS"]
    assert scope["administrationRoutes"] == ["oral"]
    assert scope["studyDateFrom"] == "2020-01-01"
    assert scope["backgroundDateTo"] == "2024-09-30"
    assert scope["drugAliases"] == ["Lipitor"]


# --------------------------------------------------------------------- M11

def _client(tmp_path, openfda=None):
    from test_api import StubOpenFDA, _client

    return _client(openfda=openfda or StubOpenFDA(), tmp_path=tmp_path)


def test_signals_caps_the_number_and_the_length_of_the_inputs(tmp_path):
    with _client(tmp_path) as client:
        many = ",".join(f"term{i}" for i in range(21))
        assert client.get("/api/v1/adr/signals", params={"drug": "atorvastatin", "reaction": many}).status_code == 422
        twenty = ",".join(["myalgia"] * 20)
        assert client.get("/api/v1/adr/signals", params={"drug": "atorvastatin", "reaction": twenty}).status_code == 200
        long_reaction = "x" * 201
        assert client.get("/api/v1/adr/signals", params={"drug": "atorvastatin", "reaction": long_reaction}).status_code == 422
        long_drug = "d" * 201
        assert client.get("/api/v1/adr/signals", params={"drug": long_drug, "reaction": "myalgia"}).status_code == 422


def test_one_unresolvable_reaction_no_longer_fails_the_others(tmp_path):
    with _client(tmp_path) as client:
        response = client.get(
            "/api/v1/adr/signals",
            params={"drug": "atorvastatin", "reaction": "myalgia,某种不存在的不良反应xyz"},
        )
    assert response.status_code == 200
    body = response.json()
    assert [row["reaction"] for row in body["rows"]] == ["myalgia"]
    assert [item["query"] for item in body["unresolved"]] == ["某种不存在的不良反应xyz"]
    assert body["unresolved"][0]["method"]


def test_synonyms_that_normalise_to_one_pt_make_one_row_with_every_input_listed(tmp_path):
    with _client(tmp_path) as client:
        response = client.get(
            "/api/v1/adr/signals",
            params={"drug": "atorvastatin", "reaction": "myalgia,Myalgia,肌痛"},
        )
    body = response.json()
    assert len(body["rows"]) == 1
    assert [item["query"] for item in body["inputs"]] == ["myalgia", "Myalgia", "肌痛"]
    assert [item["duplicate_of_earlier_input"] for item in body["inputs"]] == [False, True, True]
    for item in body["inputs"]:
        assert item["normalized"] == "myalgia"
        assert item["method"] and 0 < item["confidence"] <= 1
    assert body["drug_normalization"]["normalized"] == "atorvastatin"


def test_all_reactions_unresolvable_is_still_a_400(tmp_path):
    with _client(tmp_path) as client:
        response = client.get(
            "/api/v1/adr/signals",
            params={"drug": "atorvastatin", "reaction": "某种不存在的不良反应xyz"},
        )
    assert response.status_code == 400


# ----------------------------------------------------------------------- L2

def test_csv_count_columns_read_back_as_integers():
    import pandas as pd

    from test_report import _result

    from safety_agent.report.markdown import signal_table_csv

    frame = pd.read_csv(io.StringIO(signal_table_csv(_result())), skiprows=1)
    for column in ("a", "b", "c", "d", "N"):
        assert pd.api.types.is_integer_dtype(frame[column]), (column, frame[column].dtype)
    assert frame.loc[0, "d"] == 1880 and frame.loc[0, "N"] == 2000
    # the formatted numbers are separate display columns
    assert frame.loc[0, "d_display"] == "1,880"
    assert frame.loc[0, "N_display"] == "2,000"
    assert pd.api.types.is_float_dtype(frame["ROR"])


# ----------------------------------------------------------------------- M8

def test_no_ws_never_starts_the_upstream_client(monkeypatch):
    import start
    from fastapi.testclient import TestClient

    started = []

    async def fake_loop(service):
        started.append(service)

    class FakeService:
        async def aclose(self):
            pass

    monkeypatch.setattr(start, "ws_client_loop", fake_loop)
    monkeypatch.setattr(start, "ServiceContext", lambda settings: FakeService())
    monkeypatch.setenv("JAVA_WS_URL", "ws://127.0.0.1:9/ws")
    start.get_settings.cache_clear()

    with TestClient(start.build_app(enable_ws=False)):
        pass
    assert started == []
    with TestClient(start.build_app(enable_ws=True)):
        pass
    assert len(started) == 1


def test_main_hands_uvicorn_the_app_object_and_the_real_port(monkeypatch):
    import start

    captured = {}
    monkeypatch.setattr(start.uvicorn, "run", lambda app, **kwargs: captured.update(app=app, **kwargs))
    monkeypatch.setenv("SERVICE_PORT", "6010")  # main() writes it; the fixture restores it
    monkeypatch.setattr(sys, "argv", ["start.py", "--no-ws", "--port", "18765"])
    start.main()
    assert not isinstance(captured["app"], str)  # a string re-imports a fresh app with WS on
    assert captured["app"].state.enable_ws is False
    assert captured["port"] == 18765
    assert start.get_settings().service_port == 18765  # what the start-up log prints
