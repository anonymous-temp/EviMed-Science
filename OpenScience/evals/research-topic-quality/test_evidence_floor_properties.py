"""Property tests for evidence_floor.py and the topic preflight (register W3-14, D2-7, D2-8).

Run: python -m pytest -q OpenScience/evals/research-topic-quality/test_evidence_floor_properties.py
"""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from pathlib import Path

from hypothesis import example, given, settings, strategies as st

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "capability-skills" / "research-topic-selection" / "scripts"
sys.path.insert(0, str(SCRIPTS))
import evidence_floor as ef  # noqa: E402

pmids = st.lists(st.integers(min_value=100000, max_value=99999999), min_size=1, max_size=40, unique=True)
suffix = st.text(alphabet="abcdefghijklmnopqrstuvwxyz0123456789", min_size=3, max_size=12)


@settings(max_examples=200, deadline=None)
@given(pmids, st.data())
@example([31000417, 31000418], None)
def test_D2_7_a_reference_with_a_pmid_and_a_doi_is_one_work(ids, data):
    suffixes = data.draw(st.lists(suffix, min_size=len(ids), max_size=len(ids), unique=True)) if data is not None else ["aaa1", "bbb2"]
    text = "\n".join(f"[{i + 1}] Title. J. 2020. PMID {pmid}. doi:10.1000/{tail}" for i, (pmid, tail) in enumerate(zip(ids, suffixes)))
    assert len(ef.works_in(text)) == len(ids)  # was len(citations_in) == 2 * len(ids)
    assert len(ef.citations_in(text)) == 2 * len(ids)  # identifiers are still all recognised


@settings(max_examples=200, deadline=None)
@given(pmids, st.randoms(use_true_random=False))
def test_D2_7_the_number_of_works_does_not_depend_on_line_order_or_repetition(ids, random):
    lines = [f"PMID {pmid} https://doi.org/10.1000/x{pmid}" for pmid in ids]
    shuffled = lines + lines[: len(lines) // 2]
    random.shuffle(shuffled)
    assert len(ef.works_in("\n".join(shuffled))) == len(ids)


@settings(max_examples=100, deadline=None)
@given(pmids)
def test_D2_7_two_pmids_on_one_line_are_two_works(ids):
    if len(ids) < 2:
        return
    sentence = "Compared with earlier work (" + "; ".join(f"PMID {pmid}" for pmid in ids) + ")."
    assert len(ef.works_in(sentence)) == len(ids)


@settings(max_examples=100, deadline=None)
@given(pmids)
def test_D2_7_a_cited_work_is_mapped_when_the_map_knows_it_by_another_identifier(ids):
    cited = "\n".join(f"PMID {pmid}; doi:10.1000/x{pmid}" for pmid in ids)
    mapped = ef.citations_in("\n".join(f"https://doi.org/10.1000/x{pmid}" for pmid in ids))
    assert ef.unmapped_works(ef.works_in(cited), mapped) == []
    assert len(ef.unmapped_works(ef.works_in(cited), set())) == len(ids)


@settings(max_examples=100, deadline=None)
@given(st.integers(min_value=10**10, max_value=10**11 - 1), st.integers(min_value=10**7, max_value=10**8 - 1))
@example(42020181532, 12002976)
def test_W3_14_prospero_and_chictr_registrations_are_recognised(crd, chictr):
    text = f"Registered as CRD{crd}; the Chinese trial is ChiCTR-TRC-{chictr} (see also ChiCTR{2000000000 + chictr % 10**9})."
    found = ef.citations_in(text)
    assert f"crd{crd}" in found and f"chictr-trc-{chictr}" in found
    assert len(found) == 3


def test_W3_14_the_channels_the_skill_names_are_counted():
    mapped = "| Review | CRD42020181532 | PROSPERO | x |\n| Trial | Cochrane CENTRAL | y |\n| Cohort | 中国知网 CNKI | z |\n| W | Wanfang |"
    channels = {name for name, pattern in ef.EVIDENCE_CHANNELS if pattern.search(mapped)}
    assert {"review-registry", "cochrane-central", "chinese-databases"} <= channels
    assert not {"review-registry", "cochrane-central", "chinese-databases"} & {name for name, pattern in ef.EVIDENCE_CHANNELS if pattern.search("a sentence about pubmed")}


def _write_package(root, report, titles):
    (root / "research-topic-report.md").write_text(report)
    (root / "evidence-map.md").write_text("| a | PMID 420001 | https://pubmed.ncbi.nlm.nih.gov/420001/ | pubmed |\n")
    (root / "research-topic-run.json").write_text('{"status":"succeeded"}')
    (root / "research-portfolio.json").write_text(json.dumps({
        "schemaVersion": "1.0.0", "researchDirection": "d", "researchContext": {},
        "candidates": [{"candidateId": f"C{i}", "title": title} for i, title in enumerate(titles)]}))
    (root / "evidence-records.json").write_text("[]")


safe_title = st.text(alphabet="abcdefghijklmnopqrstuvwxyz ", min_size=8, max_size=30).filter(lambda value: value.strip())


@settings(max_examples=60, deadline=None)
@given(st.lists(safe_title, min_size=1, max_size=4, unique=True), safe_title)
@example(["Weather-driven asthma admissions"], "Pollen-driven asthma admissions")
def test_D2_8_a_portfolio_title_the_report_does_not_carry_is_named_as_a_label(titles, other):
    if any(other.replace(" ", "") in title.replace(" ", "") or title.replace(" ", "") in other.replace(" ", "") for title in titles):
        return
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        _write_package(root, "# Agenda\nSearch scope: x.\n" + "\n".join(f"## Q{i} {title}\nNovelty: y PMID 420001" for i, title in enumerate([other])), titles)
        out = subprocess.run([sys.executable, str(SCRIPTS / "preflight.py"), "--workspace", str(root)], capture_output=True, text=True)
        payload = json.loads(out.stdout)
        flagged = [warning for warning in payload["warnings"] if "does not appear" in warning]
        assert flagged and all(f"C{i}" in flagged[0] for i in range(min(len(titles), 5)))
        assert payload["ok"] is True  # a label, never a gate


@settings(max_examples=40, deadline=None)
@given(st.lists(safe_title, min_size=1, max_size=4, unique=True))
def test_D2_8_titles_the_report_carries_are_not_flagged(titles):
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        _write_package(root, "# Agenda\nSearch scope: x.\n" + "\n".join(f"## Q{i} {title}\nNovelty: y PMID 420001" for i, title in enumerate(titles)), titles)
        out = subprocess.run([sys.executable, str(SCRIPTS / "preflight.py"), "--workspace", str(root)], capture_output=True, text=True)
        assert not [warning for warning in json.loads(out.stdout)["warnings"] if "does not appear" in warning]
