"""H1, H3 and M12 (indication part): how live 2x2 counts are made.

The fake FAERS below tells the tokenized reaction field from ``.exact`` and
every drug-name field from the union, the way the recorded openFDA answers
(2026-12-10, darolutamide and atorvastatin) do. A stub that answered both
fields with one number is what let /signals use the wrong one unnoticed.
"""

from __future__ import annotations

import pytest

from safety_agent.analysis.pipeline import AnalysisPipeline
from safety_agent.api.service import ServiceContext
from safety_agent.core.config import Settings
from safety_agent.core.exceptions import NoResults
from safety_agent.openfda.client import CountTerm
from safety_agent.openfda.live_counts import reaction_searches
from safety_agent.openfda.queries import (
    FIELD_DRUG_ACTIVESUBSTANCE,
    FIELD_DRUG_GENERIC,
    FIELD_REACTION,
    FIELD_REACTION_EXACT,
    LiveDrugScope,
)

GRAND = 21_054_159
# (term, exact?, within the indication) -> reports
JOINT = {
    ("pain", True, False): 160, ("pain", False, False): 728,
    ("fatigue", True, False): 878, ("fatigue", False, False): 882,
    ("fatigue", True, True): 700,
}
EVENT = {
    ("pain", True, False): 614_896, ("pain", False, False): 2_248_513,
    ("fatigue", True, False): 779_364, ("fatigue", False, False): 785_209,
    ("fatigue", True, True): 9_000,
}
# drug-name fields present in the search -> reports (role filter ignored)
DRUG_TOTAL = {
    frozenset({"generic"}): 5_850,
    frozenset({"substance"}): 0,
    frozenset({"medicinalproduct"}): 5_300,
    frozenset({"generic", "substance", "medicinalproduct"}): 5_894,
}
DRUG_TOTAL_IN_INDICATION = 4_472
INDICATION_BACKGROUND = 185_920


class FakeFAERS:
    def __init__(self):
        self.searches: list[str | None] = []

    @staticmethod
    def _reaction(search: str):
        for field, exact in ((FIELD_REACTION_EXACT, True), (FIELD_REACTION, False)):
            marker = f'{field}:"'
            if marker in search:
                start = search.index(marker) + len(marker)
                return search[start:search.index('"', start)].casefold(), exact
        return None

    async def count_total(self, search: str | None = None) -> int:
        self.searches.append(search)
        if search is None:
            return GRAND
        indication = "drugindication" in search
        fields = frozenset(
            name
            for name, marker in (
                ("generic", "openfda.generic_name"),
                ("substance", "activesubstancename"),
                ("medicinalproduct", "patient.drug.medicinalproduct:"),
            )
            if marker in search
        )
        reaction = self._reaction(search)
        if fields:
            if reaction:
                value = JOINT.get((*reaction, indication), 0)
            else:
                value = DRUG_TOTAL_IN_INDICATION if indication else DRUG_TOTAL.get(fields, 0)
        elif reaction:
            value = EVENT.get((*reaction, indication), 0)
        else:
            value = INDICATION_BACKGROUND if indication else GRAND
        if value == 0:
            raise NoResults(search=search)
        return value

    async def count_terms(self, field, search=None, *, limit=100):
        return [CountTerm("us", 10)]

    async def search_labels(self, drug=None, *, search=None, limit=3):
        return []


def _pipeline(openfda, **kwargs):
    return AnalysisPipeline(openfda=openfda, llm=None, evidence=None, top_pt_count=0, **kwargs)


def _service(openfda, tmp_path):
    return ServiceContext(
        Settings(),
        openfda=openfda,
        llm=None,
        evidence=type("E", (), {"enabled": False, "aclose": lambda self: None})(),
        jobs_dir=tmp_path,
    )


# ----------------------------------------------------------------------- H1

async def test_signals_endpoint_counts_the_exact_field_like_the_pipeline(tmp_path):
    openfda = FakeFAERS()
    service = _service(openfda, tmp_path)
    computation = await service.compute_signals("darolutamide", ["pain"])
    row = computation.rows[0]
    # the review's live numbers: .exact a=160 / event 614,896, not 728 / 2,248,513
    assert row["a"] == 160
    assert row["c"] == 614_896 - 160
    assert row["ror"] == pytest.approx(0.93, abs=0.01)
    assert row["is_signal"] is False
    joint_url = computation.query_urls["signal_joint[pain]"]
    assert "reactionmeddrapt.exact" in joint_url.replace("%3A", ":")
    # no search used the tokenized field
    assert not any(
        search and f'{FIELD_REACTION}:"' in search for search in openfda.searches
    )


async def test_pipeline_and_signals_endpoint_make_the_same_2x2(tmp_path):
    pipeline = _pipeline(FakeFAERS(), indication=None)
    result = await pipeline.run("darolutamide", ["pain", "fatigue"])
    service = _service(FakeFAERS(), tmp_path)
    computation = await service.compute_signals("darolutamide", ["pain", "fatigue"])
    by_pipeline = {row.reaction: row for row in result.signals}
    for row in computation.rows:
        other = by_pipeline[row["reaction"]]
        assert (row["a"], row["b"], row["c"], row["d"]) == (other.a, other.b, other.c, other.d)
        assert row["is_signal"] == other.is_signal


def test_one_function_composes_every_live_reaction_search():
    joint, event = reaction_searches("DRUG", "pain", "receivedate:[20200101 TO 20201231]")
    assert joint == f'(DRUG) AND ({FIELD_REACTION_EXACT}:"pain")'
    assert event == (
        f'({FIELD_REACTION_EXACT}:"pain") AND (receivedate:[20200101 TO 20201231])'
    )
    assert reaction_searches("DRUG", "pain", None)[1] == f'{FIELD_REACTION_EXACT}:"pain"'


# ----------------------------------------------------------------------- H3

def test_the_live_exposure_set_is_the_union_of_three_fields():
    scope = LiveDrugScope(drug_name="atorvastatin", aliases=("Lipitor",))
    search = scope.search()
    assert f'{FIELD_DRUG_GENERIC}:"atorvastatin"' in search
    assert f'{FIELD_DRUG_ACTIVESUBSTANCE}:"atorvastatin"' in search
    assert 'patient.drug.medicinalproduct:"atorvastatin"' in search
    # aliases and brand names ride on medicinalproduct only
    assert 'patient.drug.medicinalproduct:"Lipitor"' in search
    assert 'generic_name:"Lipitor"' not in search
    assert 'activesubstancename:"Lipitor"' not in search
    assert set(scope.coverage_searches()) == {
        "openfda_generic", "activesubstance", "medicinalproduct", "union",
    }


async def test_a_nonzero_generic_name_no_longer_hides_the_rest_of_the_exposure_set():
    """generic_name found reports (5,850), so the old code never looked at the
    other fields; the union counts what the three fields hold together."""
    result = await _pipeline(FakeFAERS()).run("darolutamide", ["pain"])
    assert result.overview.total_reports == 5_894  # the union, not generic alone
    assert result.drug_field_used == "union"
    assert not any("回退" in note for note in result.degradation_notes)


async def test_coverage_is_recorded_per_field_and_as_the_union(tmp_path):
    result = await _pipeline(FakeFAERS()).run("darolutamide", ["pain"])
    coverage = result.drug_coverage
    assert coverage["union"] == 5_894
    assert coverage["fields"] == {
        "openfda_generic": 5_850, "activesubstance": 0, "medicinalproduct": 5_300,
    }
    assert coverage["share_of_union"]["openfda_generic"] == pytest.approx(0.9925, abs=1e-4)

    from safety_agent.report.markdown import signal_provenance, signal_table_csv

    provenance = signal_provenance(result)
    assert provenance["drug_field_used"] == "union"
    assert "union:5894" in provenance["drug_coverage"]
    assert "openfda_generic:5850" in provenance["drug_coverage"]
    assert "drug_coverage=" in signal_table_csv(result).splitlines()[0]

    computation = await _service(FakeFAERS(), tmp_path).compute_signals("darolutamide", ["pain"])
    assert computation.drug_field_used == "union"
    assert computation.drug_coverage["union"] == 5_894


async def test_low_generic_name_coverage_is_said_in_the_degradation_notes():
    class AtorvastatinLike(FakeFAERS):
        async def count_total(self, search=None):
            if search and "atorvastatin" in search and not self._reaction(search):
                if "openfda.generic_name" in search and "medicinalproduct" not in search:
                    return 252_401
                if "activesubstancename" in search and "medicinalproduct" not in search:
                    return 480_000
                if "medicinalproduct" in search and "generic_name" not in search:
                    return 525_952
                return 529_197
            return await super().count_total(search)

    result = await _pipeline(AtorvastatinLike()).run("atorvastatin", [])
    assert result.drug_coverage["union"] == 529_197
    note = next(n for n in result.degradation_notes if "generic_name" in n and "覆盖" in n)
    assert "47.7%" in note


# ---------------------------------------------------------------------- M12

async def test_same_indication_2x2_restricts_the_drug_set_and_the_background():
    openfda = FakeFAERS()
    result = await _pipeline(openfda, indication="prostate cancer").run(
        "darolutamide", ["fatigue"]
    )
    row = next(r for r in result.signals if r.reaction == "fatigue")
    # whole-FAERS 2x2 is unchanged
    assert (row.a, row.b) == (878, 5_894 - 878)
    # same-indication 2x2: drug 4,472, background 185,920, a=700, event 9,000
    from safety_agent.signals import analyze, build_table_from_counts

    expected = analyze(build_table_from_counts(700, 4_472, 9_000, 185_920))
    assert row.a_same_indication == 700
    assert row.ror_same_indication == pytest.approx(expected.ror.value)
    assert row.ror_same_indication_ci95_lower == pytest.approx(expected.ror.ci95_lower)
    assert row.ic025_same_indication == pytest.approx(expected.ic.ic025)
    assert row.is_signal_same_indication is True
    assert result.indication == "prostate cancer"
    assert result.indication_stratum["drug_total"] == 4_472
    assert result.indication_stratum["grand_total"] == 185_920
    indication_searches = [s for s in openfda.searches if s and "drugindication" in s]
    assert indication_searches
    assert all('patient.drug.drugindication:"prostate cancer"' in s for s in indication_searches)


async def test_no_indication_means_no_same_indication_columns():
    result = await _pipeline(FakeFAERS()).run("darolutamide", ["fatigue"])
    row = result.signals[0]
    assert row.ror_same_indication is None and row.is_signal_same_indication is None
    assert result.indication_stratum is None

    from safety_agent.report.markdown import render_markdown, signal_table_csv

    assert "同适应证" not in render_markdown(result).split("## 5.")[0].split("## 4.")[1]
    assert "ROR_same_indication" in signal_table_csv(result)  # columns stay, cells are empty


async def test_same_indication_is_in_the_csv_and_the_report():
    import csv
    import io

    from safety_agent.report.markdown import render_markdown, signal_table_csv

    result = await _pipeline(FakeFAERS(), indication="prostate cancer").run(
        "darolutamide", ["fatigue"]
    )
    rows = list(csv.reader(io.StringIO(signal_table_csv(result))))
    header, cells = rows[1], rows[2]
    assert float(cells[header.index("ROR_same_indication")]) == pytest.approx(
        result.signals[0].ror_same_indication
    )
    assert cells[header.index("is_signal_same_indication")] == "yes"
    assert cells[header.index("a_same_indication")] == "700"
    report = render_markdown(result)
    assert "同适应证 ROR" in report and "prostate cancer" in report


def test_signals_endpoint_takes_an_indication(tmp_path):
    from fastapi.testclient import TestClient

    from safety_agent.api.app import create_app

    service = _service(FakeFAERS(), tmp_path)
    with TestClient(create_app(service=service, enable_ws=False)) as client:
        response = client.get(
            "/api/v1/adr/signals",
            params={"drug": "darolutamide", "reaction": "fatigue", "indication": "prostate cancer"},
        )
    assert response.status_code == 200
    body = response.json()
    assert body["indication"] == "prostate cancer"
    assert body["indication_stratum"]["drug_total"] == 4_472
    row = body["rows"][0]
    assert row["a_same_indication"] == 700
    assert row["ror_same_indication"] > 1
    assert "indication_drug_total" in body["query_urls"]


def test_language_en_is_documented_as_not_implemented():
    from safety_agent.api.schemas import AnalyzeRequest

    description = AnalyzeRequest.model_json_schema()["properties"]["language"]["description"]
    assert "Only 'zh' is implemented" in description and "NOT" in description
    readme = (
        __import__("pathlib").Path(__file__).resolve().parents[1] / "README.md"
    ).read_text(encoding="utf-8")
    assert "`language` 只实现了 `zh`" in readme
