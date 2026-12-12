"""audit-1210 F-META-P (R-CALLS MC-28): the "same trial?" judge of the multi-source search is gone.

It asked the judge up to 40 times per search (up to 80 per job, serial) and wrote `suspected_same_trial`
and `trial_linkage_review` onto the search records. Nothing read either field. Whether two reports are one
trial is decided where pooling happens, from the trial units the extraction model reads in the papers
(`trial_unit_issues`: a registry id or trial name shared by two publications refuses the overlap).
"""
import ast
import sys
import types
from pathlib import Path

from hypothesis import HealthCheck, given, settings, strategies as st

from new_meta.core.extraction_verification import trial_unit_issues
from new_meta.schemas.study import PrimaryAlignmentAssessment
from new_meta.tools import multi_search
from tests.test_extraction_verification import checked_row

ROOT = Path(__file__).resolve().parents[1]
TITLE_WORDS = ["randomized", "trial", "blood", "pressure", "treatment", "results", "statin", "cohort", "primary"]
paper = st.fixed_dictionaries({
    "title": st.lists(st.sampled_from(TITLE_WORDS), min_size=2, max_size=6).map(" ".join),
    "doi": st.sampled_from(["", "10.1/a", "10.1/b", "10.1/c", "10.1/d"]),
    "abstract": st.text(max_size=20),
})


@settings(max_examples=200, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(left=st.lists(paper, max_size=12), right=st.lists(paper, max_size=12))
def test_MC_28_aggregate_search_never_asks_a_judge_and_adds_no_field(left, right, monkeypatch):
    def refuse(*args, **kwargs):
        raise AssertionError("the search must not call the judge")
    monkeypatch.setitem(sys.modules, "evimed_judge", types.SimpleNamespace(ask=refuse, ask_async=refuse))
    monkeypatch.setattr(multi_search, "search_semantic_scholar", lambda *a, **k: [dict(p) for p in left])
    monkeypatch.setattr(multi_search, "search_openalex", lambda *a, **k: [dict(p) for p in right])
    papers, counts = multi_search.aggregate_search("anything")
    assert papers == multi_search._deduplicate_by_doi_pmid_title([dict(p) for p in left] + [dict(p) for p in right])
    assert all(set(item) <= {"title", "doi", "abstract"} for item in papers)
    assert counts == {"Semantic Scholar": len(left), "OpenAlex": len(right)}
    assert not hasattr(multi_search, "judge_ask")


def test_MC_28_no_module_reads_the_fields_the_judge_wrote():
    names = {"suspected_same_trial", "trial_linkage_review", "_annotate_trial_pairs"}
    offenders = []
    for path in list((ROOT / "new_meta").rglob("*.py")) + list((ROOT / "web_service").rglob("*.py")) + [ROOT / "start.py"]:
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            used = node.value if isinstance(node, ast.Constant) else getattr(node, "id", None) or getattr(node, "attr", None)
            if used in names:
                offenders.append(str(path))
    assert offenders == []


@settings(max_examples=200, deadline=None)
@given(registry=st.lists(st.sampled_from(["NCT00000001", "NCT00000002", "NCT00000003", "NCT00000004"]), min_size=2, max_size=4))
def test_MC_28_two_reports_of_one_trial_are_never_counted_as_two(registry):
    """Pooling's own decision: a registry id two publications share refuses both rows; distinct ids pass."""
    candidates = []
    for index, registry_id in enumerate(registry):
        row = checked_row()
        row["verification"]["trial_units"][0]["registry_id"] = registry_id
        candidates.append((f"paper{index}:0", PrimaryAlignmentAssessment.model_validate(row)))
    issues = trial_unit_issues(candidates)
    shared = {f"paper{i}:0" for i, rid in enumerate(registry) if registry.count(rid) > 1}
    assert {item["row_id"] for item in issues if item["reason"] == "overlapping_trial_units"} == shared
    assert (not issues) == (len(set(registry)) == len(registry))
