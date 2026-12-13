"""Offline registration, transitive linkage and structural provenance controls."""

from contextlib import closing
from hashlib import sha256
from itertools import permutations
import json
import random
import sqlite3

import pytest

from article import build_article, parse_article
from atlas import atlas
from bundle import build_bundle
from condense import condense
from extract import read_rows
from families import build, family_map, registrations
from knowledge import replace_lines


def jats(abstract="", body="", back="", meta=""):
    return (f'<article><front><article-meta>{meta}<abstract>{abstract}</abstract></article-meta></front>'
            f'<body>{body}</body><back>{back}</back></article>').encode()


@pytest.mark.parametrize("code", ["NCT03507777", "ISRCTN11041050", "ChiCTR-TRC-13004279", "UMIN000047949",
                                  "ACTRN12617001630303", "CRD42020188474", "2020-123456-12", "DRKS00019916",
                                  "jRCT2031200001", "CTRI/2021/03/031234"])
def test_registration_fields_and_citation_controls(code):
    expected = {code.upper()}
    for xml in (jats(meta=f'<article-id pub-id-type="clinical-trial">{code}</article-id>'),
                jats(f'<sec><title>Trial registration</title><p>{code}</p></sec>'),
                jats(body=f'<sec sec-type="methods"><p>Registration: {code.lower()}</p></sec>')):
        assert registrations(parse_article(xml)) == (expected, set())
    xml = jats(body=f'<sec sec-type="discussion"><p>Registration: {code}</p></sec>',
               back=f'<ref-list><ref>{code}</ref></ref-list>')
    assert registrations(parse_article(xml)) == (set(), expected)
    assert registrations(parse_article(jats(f'<p>Registration: {code}9x</p>'))) == (set(), set())


def test_existing_family_and_registration_links_are_transitive_under_shuffle():
    base = {"PMC1": "b", "PMC2": "a", "PMC3": "b", "PMC4": "d", "PMC5": "e"}
    ids = {"PMC1": {"NCT00000001"}, "PMC2": {"NCT00000001"}, "PMC3": {"NCT00000002"},
           "PMC4": {"NCT00000002"}, "PMC5": set()}
    for order in permutations(base):
        assert family_map({p: base[p] for p in order}, {p: ids[p] for p in reversed(order)}) == {
            **dict.fromkeys(["PMC1", "PMC2", "PMC3", "PMC4"], "a"), "PMC5": "e"}


def test_primary_secondary_protocol_review_and_discussion(tmp_path, monkeypatch):
    bodies = [
        jats('<p>Trial registration: NCT05186818</p>'),
        jats(body='<sec><title>Methods</title><p>ClinicalTrials.gov: NCT05186818</p></sec>'),
        jats('<sec><title>Systematic review registration</title><p>PROSPERO CRD42020188474</p></sec>'),
        jats(body='<sec sec-type="methods"><p>PROSPERO: CRD42020188474</p></sec>'),
        jats(body='<sec><title>Discussion</title><p>NCT05186818</p></sec>'),
        jats('<p>Registration: NCT05186819</p>'),
    ]
    monkeypatch.setattr("families.read_xml", lambda path: bodies[int(path.name[3])])
    db_path = tmp_path / "archive.db"
    with closing(sqlite3.connect(db_path)) as db, db:
        db.execute("CREATE TABLE docs(pmcid, family, sha)")
        db.executemany("INSERT INTO docs VALUES(?,?,?)",
                       [(f"PMC{i}", str(i), sha256(xml).hexdigest()) for i, xml in enumerate(bodies)])
    before = db_path.read_bytes()
    assert build(tmp_path, tmp_path) == dict(reports=6, before=6, after=4, registered=5, cited_only=1,
                                            cited_to_other_owner=1, extra_merges_including_citations=1)
    assert db_path.read_bytes() == before
    mapping = json.loads((tmp_path / "families.json").read_bytes())
    assert [mapping[f"PMC{i}"] for i in range(6)] == list("002245")


def test_sections_and_support_survive_condensation_and_bundle(tmp_path, monkeypatch):
    sections = [('sec-type="methods"', "Study design", "A"), ('sec-type="intro"', "Motivation", "B"),
                ('sec-type="background"', "Context", "C"), ('', "Background", "D")]
    rng = random.Random(1213)
    for _ in range(8):
        rng.shuffle(sections)
        body = "".join(f'<sec {attrs}><title>{title}</title><sec><p>Quote {letter}.</p></sec></sec>'
                       for attrs, title, letter in sections)
        xml = jats(body=body)
        monkeypatch.setattr("families.read_xml", lambda path: xml)
        text = build_article(xml).full_text
        problems, expected = [], set()
        for index, (attrs, title, letter) in enumerate(sections):
            quote = f"Quote {letter}."
            start = text.index(quote)
            problems.append(dict(quote=quote, quote_start=start, quote_end=start + len(quote), statement=letter))
            if index and letter not in {"B", "C"}:
                expected.add(letter)
        card = dict(methods=[], limitations=[], pitfalls=[], openProblems=problems, topics=["Shared"],
                    tools=[dict(tool="meta-analysis", why="Pooling")], design="other")
        cards = tmp_path / "cards.jsonl"
        replace_lines(cards, [dict(pmcid=f"PMC{i}", status="ok", sha=sha256(xml).hexdigest(),
                                   family=str(i), journal="J", pubdate="2025", card=card) for i in range(2)])
        families = tmp_path / "families.json"
        replace_lines(families, [{"PMC0": "0", "PMC1": "0"}])
        condense(cards, tmp_path, families=families, archive=tmp_path)
        objects = tmp_path / "objects.jsonl"
        assert len(list(read_rows(objects))) == 4
        atlas(objects, tmp_path)
        visible = json.loads((tmp_path / "atlas/meta-analysis.json").read_bytes())["problem"]
        assert {obj["name"] for obj in visible} == expected
        out = tmp_path / "bundle.sqlite"
        build_bundle(cards, objects, out)
        with closing(sqlite3.connect(out)) as db:
            items = [json.loads(r[0]) for r in db.execute("SELECT item FROM knowledge")]
        assert len(items) == 4
        for item in items:
            assert item["report_count"] == 2 and item["family_count"] == 1
            for source in item["evidence"]:
                assert source["section"].startswith("s")
                assert source["background"] == (item["name"] not in expected)


def test_inline_registry_pairs_need_one_uncited_identifier():
    a, b = "CRD42020188474", "CRD42020188475"
    pairs = (f"PROSPERO ({a})", f"PROSPERO ({b})")
    for order in permutations(pairs):
        for citation in ("", '<xref ref-type="bibr">3</xref>'):
            for size in (1, 2):
                paragraphs = "".join(f"<p>Protocol on {key}.{citation}</p>" for key in order[:size])
                xml = jats(body=f'<sec sec-type="methods">{paragraphs}</sec>')
                expected = {order[0].split("(")[1][:-1]} if size == 1 and not citation else set()
                assert registrations(parse_article(xml)) == (expected, set())
