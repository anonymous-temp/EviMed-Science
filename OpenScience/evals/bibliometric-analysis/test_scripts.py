"""Property tests for the bibliometric skill's scripts (register D2-4, D2-6).

Run: python -m pytest -q OpenScience/evals/bibliometric-analysis/test_scripts.py
"""
from __future__ import annotations

import csv
import sys
import tempfile
from pathlib import Path

from hypothesis import example, given, settings, strategies as st

SCRIPTS = Path(__file__).resolve().parents[2] / "capability-skills" / "bibliometric-analysis" / "scripts"
sys.path.insert(0, str(SCRIPTS))
import check_links as links  # noqa: E402
import corpus_composition as cc  # noqa: E402

word = st.text(alphabet="abcdefghijklmnopqrstuvwxyz", min_size=3, max_size=8)
titles = st.lists(st.lists(word, min_size=1, max_size=8).map(" ".join), min_size=0, max_size=60)


@settings(max_examples=200, deadline=None)
@given(titles, st.lists(word, min_size=1, max_size=3, unique=True), st.lists(word, min_size=1, max_size=3, unique=True))
@example(["glp-1 agonists in type 2 diabetes", "semaglutide and obesity", "semaglutide weight loss"], ["semaglutide"], ["obesity", "weight"])
def test_D2_4_the_shares_are_counted_from_the_titles_and_add_up(records, drug_terms, weight_terms):
    result = cc.composition(records, {"drug": drug_terms, "weight": weight_terms})
    by_label = {item["label"]: item for item in result["concepts"]}
    has = lambda title, terms: any(term in title.lower() for term in terms)  # noqa: E731 - the definition, restated
    assert by_label["drug"]["records"] == sum(has(title, drug_terms) for title in records)
    assert by_label["weight"]["records"] == sum(has(title, weight_terms) for title in records)
    both = sum(has(title, drug_terms) and has(title, weight_terms) for title in records)
    neither = sum(not has(title, drug_terms) and not has(title, weight_terms) for title in records)
    assert result["allConcepts"]["records"] == both and result["noConcept"]["records"] == neither
    # inclusion-exclusion: every record is in exactly one of drug-only, weight-only, both, neither
    assert by_label["drug"]["records"] + by_label["weight"]["records"] - both + neither == len(records)
    if records:
        assert 0 <= by_label["drug"]["share"] <= 1 and result["noConcept"]["share"] == neither / len(records)
    else:
        assert all(item["share"] is None for item in result["concepts"])  # no records is "no data", never 0%


@settings(max_examples=100, deadline=None)
@given(titles, st.lists(word, min_size=1, max_size=3, unique=True), st.randoms(use_true_random=False))
def test_D2_4_the_counts_do_not_depend_on_record_order_or_case(records, terms, random):
    base = cc.composition(records, {"c": terms})
    shuffled = [title.upper() for title in records]
    random.shuffle(shuffled)
    assert cc.composition(shuffled, {"c": [term.upper() for term in terms]})["concepts"][0]["records"] == base["concepts"][0]["records"]


def test_D2_4_titles_are_read_from_the_record_file_and_a_missing_column_is_named():
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "records.csv"
        with path.open("w", newline="", encoding="utf-8") as handle:
            writer = csv.writer(handle)
            writer.writerow(["pmid", "title"])
            writer.writerow(["1", "Semaglutide, obesity"])
            writer.writerow(["2", "Insulin glargine"])
        assert cc.read_titles(path) == ["Semaglutide, obesity", "Insulin glargine"]
        try:
            cc.read_titles(path, "abstract")
        except SystemExit as stop:
            assert "abstract" in str(stop)
        else:
            raise AssertionError("a missing column must be named")


names = st.text(alphabet="abcdefghijklmnopqrstuvwxyz0123456789_", min_size=1, max_size=8)


@settings(max_examples=100, deadline=None)
@given(st.lists(names, min_size=1, max_size=8, unique=True), st.lists(names, min_size=0, max_size=8, unique=True))
@example(["prisma", "trend"], ["trend"])
def test_D2_6_every_link_is_resolved_or_named_missing(linked, present):
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        (root / "figures").mkdir()
        for name in present:
            (root / "figures" / f"{name}.png").write_bytes(b"x")
        body = "\n".join(f"![f](figures/{name}.png)" for name in linked) + "\n[web](https://example.org/a.png) [top](#intro)\n```\n![code](figures/none.png)\n```\n"
        document = root / "report.md"
        document.write_text(body, encoding="utf-8")
        result = links.check(document, root)
        assert sorted(result["resolved"]) == sorted(f"figures/{name}.png" for name in linked if name in present)
        assert sorted(result["missing"]) == sorted(f"figures/{name}.png" for name in linked if name not in present)
        assert result["links"] == len(linked)  # URLs, anchors and fenced code are not links to files


def test_D2_6_a_link_that_leaves_the_deliverable_is_named():
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory) / "deliverable"
        root.mkdir()
        (Path(directory) / "secret.csv").write_text("x")
        document = root / "report.md"
        document.write_text("[t](../secret.csv)", encoding="utf-8")
        assert links.check(document, root)["outsideDeliverable"] == ["../secret.csv"]
