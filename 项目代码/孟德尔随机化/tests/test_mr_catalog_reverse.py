"""W3-6: a bidirectional request on GWAS Catalog studies runs the swapped pair as a second internal pair."""
from __future__ import annotations

import copy

import pytest

import evimed_local_inputs as inputs
from mr_agent.tools import open_sumstats as osm


def _variants(count, offset=0):
    return [osm.Variant(snp=f"rs{offset + i}", chrom="1", pos=1000 * (i + 1), effect_allele="A", other_allele="G",
                        beta=0.1, se=0.01, pval=1e-12, eaf=0.3, n=1000.0) for i in range(count)]


def _record(exposure, outcome):
    study = lambda acc: {"repository": "NHGRI-EBI GWAS Catalog", "accession": acc, "studyUrl": f"https://x/{acc}", "trait": acc,
                         "pubmedId": "1", "discoveryAncestry": ["European"], "harmonisedFile": "f.h.tsv.gz",
                         "sampleMetadata": {"sampleSize": 1000}, "read": {"mode": "scan"}}
    return {"schemaVersion": 1, "dataSource": "gwas_catalog", "retrievedAt": "2026-12-10T00:00:00Z",
            "exposure": study(exposure), "outcome": study(outcome),
            "instrumentSelection": {"pThreshold": 5e-8, "genomeWideSignificantVariants": 3, "afterClumping": 3,
                                    "method": "distance_pruning", "windowKb": 10000, "ldChecked": False,
                                    "fallbackReason": "no reference"}}


def _request(direction):
    return {"exposure": "BMI", "outcome": "CHD", "analysisDirection": direction,
            "exposureSource": {"type": "gwas_catalog", "accession": "GCST000001"},
            "outcomeSource": {"type": "gwas_catalog", "accession": "GCST000002"}}


@pytest.mark.parametrize("direction", ["forward", "bidirectional"])
def test_W3_6_validation_accepts_both_directions_for_catalogue_studies(direction):
    assert inputs.validate_request(_request(direction)) is True
    assert inputs.open_catalog_pair(_request(direction)) is True


def _run(tmp_path, request, builds):
    output = tmp_path / "output"
    (output / "inputs").mkdir(parents=True)
    private = tmp_path / "private"
    private.mkdir()
    calls = []

    def build(exposure_source, outcome_source):
        calls.append((exposure_source["accession"], outcome_source["accession"]))
        result = builds[len(calls) - 1]
        if isinstance(result, Exception):
            raise result
        return result

    authority = {"request": request, "sources": {"exposure": request["exposureSource"], "outcome": request["outcomeSource"]}}
    original = inputs._read_manifest
    inputs._read_manifest = lambda parent: copy.deepcopy(authority["sources"])
    try:
        sources, record = inputs.open_catalog_sources(request, output, private, authority=authority, build=build)
    finally:
        inputs._read_manifest = original
    return sources, record, calls, output, private


def test_W3_6_a_bidirectional_run_reads_the_swapped_pair_with_the_outcome_studys_own_instruments(tmp_path):
    forward = osm.OpenPair(_variants(3), _variants(3), _record("GCST000001", "GCST000002"))
    reverse = osm.OpenPair(_variants(4, 10), _variants(4, 10), _record("GCST000002", "GCST000001"))
    sources, record, calls, output, private = _run(tmp_path, _request("bidirectional"), [forward, reverse])
    assert calls == [("GCST000001", "GCST000002"), ("GCST000002", "GCST000001")]
    assert set(sources) == {"exposure", "outcome", "reverse_exposure", "reverse_outcome"}
    assert sources["reverse_exposure"].gwas_id == "GCST000002" and sources["reverse_outcome"].gwas_id == "GCST000001"
    assert sources["reverse_exposure"].instruments_preclumped and not sources["reverse_outcome"].instruments_preclumped
    assert sources["reverse_exposure"].trait_name == "CHD" and sources["reverse_outcome"].trait_name == "BMI"
    assert record["reverse"]["exposure"]["accession"] == "GCST000002"
    for name in inputs.OPEN_INPUT_NAMES.values():
        assert (output / "inputs" / name).is_file() and (private / name).is_file()


def test_W3_6_a_forward_request_reads_one_pair_only(tmp_path):
    forward = osm.OpenPair(_variants(3), _variants(3), _record("GCST000001", "GCST000002"))
    sources, record, calls, output, _ = _run(tmp_path, _request("forward"), [forward])
    assert len(calls) == 1 and set(sources) == {"exposure", "outcome"} and "reverse" not in record
    assert not (output / "inputs" / inputs.OPEN_INPUT_NAMES["reverse_exposure"]).exists()


def test_W3_6_a_reverse_pair_without_instruments_keeps_the_forward_result_and_says_so(tmp_path):
    forward = osm.OpenPair(_variants(3), _variants(3), _record("GCST000001", "GCST000002"))
    refusal = osm.OpenSourceError("mr_open_no_instruments", "No instrument remained after clumping; at least 1 is needed.")
    sources, record, calls, _, _ = _run(tmp_path, _request("bidirectional"), [forward, refusal])
    assert set(sources) == {"exposure", "outcome"}
    assert record["reverse"]["code"] == "mr_open_no_instruments" and record["reverse"]["analysisStatus"] == "not_computed"


def test_W3_6_the_pipeline_runs_the_reverse_pair_on_its_own_sources_not_on_the_swapped_forward_ones(monkeypatch, tmp_path):
    from types import SimpleNamespace
    from mr_agent.analysis.pipeline import MRPipeline
    from mr_agent.models import AnalysisSlots, DataSource, DataSourceType, MRAnalysisResult, SessionState
    make = lambda name: DataSource(source_type=DataSourceType.GWAS_CATALOG, gwas_id=name, file_path=f"/x/{name}.csv")
    slots = AnalysisSlots(bidirectional=True, exposure="BMI", outcome="CHD", reverse_exposure_source=make("R_E"),
                          reverse_outcome_source=make("R_O"))
    pipeline = MRPipeline(SimpleNamespace(), SessionState())
    seen = []
    pipeline._run_single_with_sources = lambda e, o, d, s: seen.append((e.gwas_id, o.gwas_id)) or MRAnalysisResult(
        exposure_id=e.gwas_id, outcome_id=o.gwas_id)
    pipeline._local_bidirectional([], make("F_O"), make("F_E"), tmp_path, slots)
    assert seen == [("R_E", "R_O")]
