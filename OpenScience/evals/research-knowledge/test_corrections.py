"""Notice direction, complete checks, publication, and object provenance."""

from contextlib import closing
from hashlib import sha256
import itertools
import json
import sqlite3
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import pytest

from bundle import build_bundle
import corrections
from corrections import SourceNotices, parse_batch, scan, write_notices
from extract import json_line
from trace import trace

FETCHED = "2026-12-14T01:00:00+00:00"
ARTICLES = {"1": "PMC1", "2": "PMC2", "3": "PMC3", "4": "PMC4"}


def xml_article(pmid, links="", pubtype="Journal Article"):
    return f"""<PubmedArticle><MedlineCitation><PMID>{pmid}</PMID>
      <Article><PublicationTypeList><PublicationType>{pubtype}</PublicationType>
      </PublicationTypeList></Article>
      <CommentsCorrectionsList>{links}</CommentsCorrectionsList>
      </MedlineCitation></PubmedArticle>"""


def xml_link(kind, pmid):
    return (f'<CommentsCorrections RefType="{kind}">'
            f'<RefSource>J Example. 2026 Dec 3;50(1):10.</RefSource><PMID>{pmid}</PMID>'
            '</CommentsCorrections>')


def test_pubmed_only_counts_notices_in_the_direction_of_the_source():
    source = xml_article(1, "".join(xml_link(kind, i) for i, kind in enumerate(
        ("RetractionIn", "RetractionOf", "ErratumIn", "ErratumFor", "ExpressionOfConcernIn",
         "ExpressionOfConcernFor", "CommentIn", "CommentOn"), start=10)))
    notice = xml_article(2, xml_link("RetractionOf", 1), "Retraction of Publication")
    no_link = xml_article(3, pubtype="Retracted Publication")
    xml = f"<PubmedArticleSet>{source}{notice}{no_link}</PubmedArticleSet>"
    expected = [dict(kind=kind, noticePmid=pmid, noticeDate="2026-12-03")
                for kind, pmid in (("retracted", "10"), ("corrected", "12"), ("concern", "14"))]
    assert parse_batch(xml, {"1", "2", "3"}, FETCHED) == dict(fetchedAt=FETCHED, checked={
        "1": expected, "2": [], "3": [dict(kind="retracted", noticePmid=None, noticeDate=None)]
    })
    with pytest.raises(ValueError, match="incomplete_pubmed_batch"):
        parse_batch(xml, {"1", "2", "3", "4"}, FETCHED)


def write_manifest(path):
    path.write_bytes(b"".join(json_line(dict(pmid=pmid, pmcid=pmcid)) for pmid, pmcid in ARTICLES.items()))
    return path


def test_efetch_request_uses_only_public_identifiers_and_the_lab_tool(monkeypatch):
    def run(command, **kwargs):
        endpoint = urlsplit(command[-1])
        assert (endpoint.scheme, endpoint.netloc, endpoint.path) == (
            "https", "eutils.ncbi.nlm.nih.gov", "/entrez/eutils/efetch.fcgi")
        assert parse_qs(endpoint.query) == dict(db=["pubmed"], id=["10,20"], retmode=["xml"],
                                              tool=["evimed-research-lab"])
        assert command[:2] == ["curl", "--disable"]
        assert not set(command) & {"--location", "--header", "--user", "--referer"}
        assert kwargs["timeout"] == 27
        return SimpleNamespace(returncode=0, stdout=b"<PubmedArticleSet/>")

    monkeypatch.setattr(corrections.subprocess, "run", run)
    assert corrections.fetch_xml(["10", "20"]) == b"<PubmedArticleSet/>"


def test_resume_reuses_only_complete_batches(tmp_path, monkeypatch):
    manifest = write_manifest(tmp_path / "manifest.jsonl")
    cache, out = (tmp_path / name for name in ("cache", "dated"))
    monkeypatch.setattr(corrections, "BATCH_SIZE", 2)
    monkeypatch.setattr(corrections.time, "sleep", lambda _: None)
    calls = []

    def fetch(pmids):
        calls.append(tuple(pmids))
        accepted = pmids if len(calls) in {1, 5} else pmids[:1]
        return "<PubmedArticleSet>" + "".join(xml_article(pmid) for pmid in accepted) + "</PubmedArticleSet>"

    monkeypatch.setattr(corrections, "fetch_xml", fetch)
    with pytest.raises(ValueError, match="pubmed_batch_failed"):
        scan(manifest, cache, out)
    assert not (out / "notices.jsonl").exists()
    result = scan(manifest, cache, out)
    assert calls == [("1", "2"), ("3", "4"), ("3", "4"), ("3", "4"), ("3", "4")]
    assert result["requestsReserved"] == 5
    assert result["articles"] == 4 and result["notices"] == 0
    assert result["sha256"] == sha256(b"").hexdigest()


def source_record(pmcid, variant):
    return dict(pmcid=pmcid, quote=f"Used {variant} in {pmcid}.", section="Methods",
                background=False, suggested_tools=[])


def fixture_cards(path, kind):
    rows = []
    for index, pmcid in enumerate(ARTICLES.values(), start=1):
        variant = "outside" if index == 4 else "shared"
        card = dict(methods=[], limitations=[], pitfalls=[], openProblems=[])
        field = {"method": "methods", "pitfall": "pitfalls", "problem": "openProblems"}[kind]
        item = source_record(pmcid, variant)
        item["name" if kind == "method" else "statement"] = variant
        card[field].append(item)
        rows.append(dict(pmcid=pmcid, sha=str(index), status="ok", family=f"family{index}", card=card))
    path.write_bytes(b"".join(map(json_line, rows)))


def build_objects(path, kind, exemplar):
    rows = []
    for ident, pmcid, variant, support in (("mixed", exemplar, "shared", 3), ("clean", "PMC4", "outside", 1)):
        rows.append(dict(id=ident, kind=kind, name=variant, variants=[variant], purposes=[], conditions=[],
                         suggested_tools={}, support=support, years=[2020, 2020], topics=[],
                         evidence=[source_record(pmcid, variant)]))
    path.write_bytes(b"".join(map(json_line, rows)))


def contents(path):
    with closing(sqlite3.connect(path)) as db:
        items = (json.loads(payload) for payload, in db.execute("SELECT item FROM knowledge"))
        return {item["id"]: item for item in items}


@pytest.mark.parametrize("kind,exemplar", itertools.product(("method", "pitfall", "problem"), ("PMC1", "PMC3")))
def test_all_contributing_reports_determine_bundle_status(tmp_path, monkeypatch, kind, exemplar):
    monkeypatch.setenv("SOURCE_DATE_EPOCH", "1797120000")
    manifest = write_manifest(tmp_path / "manifest.jsonl")
    cards, objects, bundle = (tmp_path / name for name in ("cards.jsonl", "objects.jsonl", "snapshot.sqlite"))
    fixture_cards(cards, kind)
    build_objects(objects, kind, exemplar)
    build_bundle(cards, objects, bundle)
    baseline = bundle.read_bytes()
    assert set(contents(bundle)) == {"mixed", "clean"}

    path = tmp_path / "notices.jsonl"
    batch = dict(fetchedAt=FETCHED, checked={pmid: [] for pmid in ARTICLES})
    write_notices(tmp_path, ARTICLES, [batch])
    build_bundle(cards, objects, bundle, notices_path=path)
    assert bundle.read_bytes() == baseline

    corrected = dict(kind="corrected", noticePmid="8", noticeDate="2025-02")
    concern = dict(kind="concern", noticePmid="9", noticeDate=None)
    batch["checked"]["1"] = [corrected]
    write_notices(tmp_path, ARTICLES, [batch])
    meta = build_bundle(cards, objects, bundle, notices_path=path)
    items = contents(bundle)
    assert "sourceStatus" not in items["clean"]
    source_status = items["mixed"]["sourceStatus"]
    assert source_status == dict(status="corrected", notices=[
        dict(pmid="1", pmcid="PMC1", **corrected, fetchedAt=FETCHED)
    ])
    assert meta["notices_sha256"] == sha256(path.read_bytes()).hexdigest()
    assert meta["notices_checked_at"] == FETCHED

    batch["checked"]["2"] = [concern]
    write_notices(tmp_path, ARTICLES, [batch])
    build_bundle(cards, objects, bundle, notices_path=path)
    assert contents(bundle)["mixed"]["sourceStatus"]["status"] == "concern"

    # Pinned counterexample: the article supplied a report, but it need not be
    # among the displayed exemplars. Both paths must exclude the aggregate.
    batch["checked"]["1"].append(dict(kind="retracted", noticePmid="7", noticeDate=None))
    write_notices(tmp_path, ARTICLES, [batch])
    build_bundle(cards, objects, bundle, notices_path=path)
    assert set(contents(bundle)) == {"clean"}
    result = trace("1", manifest, cards, objects, SourceNotices(path), bundle)
    assert result["objects"] == [dict(id="mixed", kind=kind, sourceFamily="family1", familyCount=3,
                                      expectedDisposition="excluded", bundleDisposition="excluded")]

    original = bundle.read_bytes()
    path.write_bytes(path.read_bytes() + b"\n")
    with pytest.raises(ValueError, match="invalid_notice_digest"):
        build_bundle(cards, objects, bundle, notices_path=path)
    assert bundle.read_bytes() == original
