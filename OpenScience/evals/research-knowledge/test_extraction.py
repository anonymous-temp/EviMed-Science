"""Offline properties and controls for paper-card extraction and accounting."""

from collections import Counter
from decimal import Decimal
import hashlib
import json
import os
from pathlib import Path
import signal
import sqlite3
import subprocess
import sys
from xml.etree import ElementTree as ET

import pytest

from article import Article, PRIORITY, SECTION_TYPES, Section, build_article, normalize, parse_article, read_xml
from condense import condense
from extract import (DEFAULT_ARCHIVE, FakeClient, Prices, Reply, Run, archive_docs, json_line,
                     provider_reply, read_rows, run_batch, strict_json, verify_card)
from report import main as report_main, summarize

XML = b"""<article><front><article-meta>
<title-group><article-title>Fixture <italic>trial</italic></article-title></title-group>
<contrib-group><contrib><name>OMIT_AUTHOR</name></contrib></contrib-group>
<abstract><sec sec-type="methods"><title>Approach</title><p>Abstract evidence.</p></sec></abstract>
</article-meta></front><body>
<sec sec-type="intro"><title>Introduction</title><p>An opening paragraph.</p></sec>
<sec sec-type="methods"><title>Methods</title><p>We used paired tests.</p>
<sec><title>Sampling</title><p>We enrolled 42 adults.</p></sec><p>We measured at day 10.</p></sec>
<sec sec-type="results"><title>Results</title><p>The estimate was 3.2.</p>
<p>Before figure <fig><label>Fig 1</label><caption><p>Figure result.</p></caption></fig> after figure.</p>
</sec>
<sec sec-type="discussion"><title>Discussion</title><p>Follow-up was short.</p></sec>
<table-wrap><label>Table 1</label><caption><title>Observed rates</title><p>By group.</p></caption>
<table><thead><tr><th>Account</th><th>Events</th></tr></thead>
<tbody><tr><td>Control</td><td>4</td></tr></tbody></table></table-wrap>
</body><back><ref-list><title>References</title><ref><mixed-citation>OMIT_REFERENCE</mixed-citation></ref></ref-list>
<ack><p>OMIT_ACKNOWLEDGEMENT</p></ack></back></article>"""
BASE_QUOTE = 'The "trial" enrolled A-B adults.'
SOURCE = build_article(('<article><body><p>' + BASE_QUOTE + '</p></body></article>').encode())


def test_article_text_order_and_offsets():
    article = build_article(XML)
    assert not article.truncated and article.text == article.full_text == normalize(article.text)
    phrases = ("Fixture trial", "Abstract evidence.", "Introduction", "Methods", "Sampling",
               "day 10.", "Results", "before figure", "Figure result.", " after figure.",
               "Discussion", "Observed rates By group.", "Account | Events / Control | 4")
    offsets = [article.text.casefold().index(phrase.casefold()) for phrase in phrases]
    assert offsets == sorted(offsets)
    assert "OMIT_" not in article.text and "References" not in article.text
    assert [part for part in article.text.split(" ") if part] == article.text.split(" ")
    assert " ".join(article.text[s.start:s.end] for s in article.sections) == article.text


def test_trim_prioritizes_retained_text_and_rejects_spliced_quote():
    xml = XML.replace(b"An opening paragraph.", b"Long introduction. " * 800)
    article = build_article(xml, 340)
    assert len(article.text) <= 340
    assert article.truncated and article.cut_sections
    assert "Abstract evidence." in article.text
    assert "We measured at day 10." in article.text
    assert "Control | 4" in article.text
    assert " ".join(article.text[s.start:s.end] for s in article.sections) == article.text
    missing = build_article(b'<article><body><sec sec-type="methods"><p>First item</p></sec>'
                            b'<sec><p>Excluded</p></sec><sec sec-type="results"><p>Last item</p></sec>'
                            b'</body></article>', 20)
    assert missing.text == "First item Last item"
    assert checked_quote(missing, missing.text)[1]["quote_not_in_source"] == 1


def checked_quote(article, quote):
    return verify_card({"question": {"text": "Study population?", "quote": quote}}, article)


def assert_absent(text):
    assert len(text) < 300
    card, drops, status = checked_quote(SOURCE, "Absent:" + text)
    assert card["question"] == [] and status == "empty"
    assert drops["quote_not_in_source"] == 1
    assert checked_quote(SOURCE, BASE_QUOTE)[2] == "ok"


def assert_equivalent(spaces, quotes, dash, letter):
    left, right = quotes
    quote = spaces.join(["The", left + "trial" + right, "enrolled", letter + dash + "B", "adults."])
    assert quote != BASE_QUOTE
    card, drops, status = checked_quote(SOURCE, quote)
    assert status == "ok" and not any(drops.values())
    item = card["question"]
    assert SOURCE.full_text[item["quote_start"]:item["quote_end"]] == BASE_QUOTE


SPACE_CASES = ("  ", "\u00a0", "\n\t", "\u2003")
QUOTE_CASES = (("“", "”"), ("„", "‟"), ('"', '"'))
DASH_CASES = ("-", "‐", "‑", "–", "—", "−")
ALT_VARIANTS = (
    ("tex+math+img",
     r'<tex-math>\documentclass{minimal}\begin{document}$$\alpha_1$$\end{document}</tex-math>'
     r'<math><semantics><msub><mi>α</mi><mn>1</mn></msub><annotation>DUP_ANNOT</annotation></semantics></math>'
     r'<inline-graphic href="eq.gif"/>',
     "α1"),
    ("math+tex",
     r'<math><mrow><mi>x</mi><mo>+</mo><mn>2</mn></mrow></math><tex-math>$$x+2$$</tex-math>',
     "x+2"),
    ("tex+img",
     r'<tex-math>\documentclass[12pt]{minimal}\usepackage{amsmath}\begin{document}$$k \in S$$\end{document}</tex-math>'
     r'<inline-graphic href="eq2.gif"/>',
     r"k \in S"),
    ("textual+math",
     r'<textual-form><italic>β</italic></textual-form><math><mi>β</mi></math>',
     "β"),
    ("img+math",
     r'<graphic href="g.png"/><math><mi>γ</mi></math>',
     "γ"),
)
BOX_HEADERS = (
    ("label_only", "<label>Clinical Perspective</label>", "Clinical Perspective"),
    ("title_only", "<title>Key Panel</title>", "Key Panel"),
    ("caption_title", "<caption><title>Research in context</title></caption>", "Research in context"),
    ("label_and_caption", "<label>Panel 1</label><caption><title>Summary</title></caption>", "Panel 1 Summary"),
)
BOX_PLACEMENTS = ("in_paragraph", "in_section", "in_body", "in_floats")


def _assert_article_partition(article):
    assert " ".join(article.full_text[s.start:s.end] for s in article.full_sections) == article.full_text
    for prev, curr in zip(article.full_sections, article.full_sections[1:]):
        assert curr.start == prev.end + 1
    assert " ".join(article.text[s.start:s.end] for s in article.sections) == article.text
    for prev, curr in zip(article.sections, article.sections[1:]):
        assert curr.start == prev.end + 1
    reconstructed = " ".join(article.full_text[lo:hi] for lo, hi in article.retained)
    assert reconstructed == article.text


def assert_alternatives_and_boxed_offsets(alt_index, header_index, placement, budget):
    _, alt_inner, expected_symbol = ALT_VARIANTS[alt_index]
    _, box_header_xml, expected_box_title = BOX_HEADERS[header_index]
    formula_sentence = (
        f"Before symbol <inline-formula><alternatives>{alt_inner}</alternatives></inline-formula> after symbol."
    )
    box_quote = "Randomized trials are needed to confirm panel findings."
    box_xml = f"<boxed-text>{box_header_xml}<p>{box_quote}</p></boxed-text>"
    outer_before = "GWAS summary statistics are public."
    outer_after = "Accession identifiers are listed."
    floats = ""
    body_prefix = ""
    if placement == "in_paragraph":
        tail_sec = f"<sec><title>Data Availability</title><p>{outer_before} {box_xml} {outer_after}</p></sec>"
    elif placement == "in_section":
        tail_sec = f"<sec><title>Data Availability</title><p>{outer_before}</p>{box_xml}<p>{outer_after}</p></sec>"
    elif placement == "in_body":
        body_prefix = box_xml
        tail_sec = f"<sec><title>Data Availability</title><p>{outer_before} {outer_after}</p></sec>"
    else:
        tail_sec = f"<sec><title>Data Availability</title><p>{outer_before} {outer_after}</p></sec>"
        floats = f"<floats-group>{box_xml}</floats-group>"
    xml = (
        "<article><front><article-meta><title-group><article-title>Offset study</article-title></title-group>"
        "</article-meta></front><body>"
        f"{body_prefix}"
        f'<sec sec-type="methods"><title>Methods</title><p>{formula_sentence}</p></sec>'
        f"{tail_sec}</body>{floats}</article>"
    ).encode()
    article = build_article(xml, budget)
    _assert_article_partition(article)
    expected_phrase = f"Before symbol {expected_symbol} after symbol."
    assert article.full_text.count(expected_phrase) == 1
    assert "\\documentclass" not in article.full_text and "DUP_ANNOT" not in article.full_text

    full = build_article(xml)
    for quote, expected_section in (
        (expected_phrase, "Methods"),
        (box_quote, expected_box_title),
        (outer_before, "Data Availability"),
        (outer_after, "Data Availability"),
    ):
        card, drops, status = checked_quote(full, quote)
        assert status == "ok" and not any(drops.values())
        q = card["question"]
        start, end = q["quote_start"], q["quote_end"]
        assert full.full_text[start:end] == quote
        owners = [s.title for s in full.full_sections if start < s.end and end > s.start]
        assert owners == [expected_section]


try:
    from hypothesis import example, given, settings, strategies as st
except ImportError:
    # Keep the properties executable on archive hosts that lack optional test packages.
    @pytest.mark.parametrize("text", ["", "\n", "The trial", "faux passage",
                                      *[f"synthetic-{i:02x} Ａ –" for i in range(48)]])
    def test_non_source_quote_property(text):
        assert_absent(text)

    @pytest.mark.parametrize("spaces", SPACE_CASES)
    @pytest.mark.parametrize("quotes", QUOTE_CASES)
    @pytest.mark.parametrize("dash", DASH_CASES)
    @pytest.mark.parametrize("letter", ("A", "Ａ"))
    def test_equivalent_quote_property(spaces, quotes, dash, letter):
        assert_equivalent(spaces, quotes, dash, letter)

    @pytest.mark.parametrize("alt_index", range(len(ALT_VARIANTS)))
    @pytest.mark.parametrize("header_index", range(len(BOX_HEADERS)))
    @pytest.mark.parametrize("placement", BOX_PLACEMENTS)
    def test_alternatives_and_boxed_text_offset_property(alt_index, header_index, placement):
        assert_alternatives_and_boxed_offsets(alt_index, header_index, placement, 60_000)
        assert_alternatives_and_boxed_offsets(alt_index, header_index, placement, 180)
else:
    @settings(database=None)
    @given(st.text(max_size=100))
    @example("faux passage")
    def test_non_source_quote_property(text):
        assert_absent(text)

    @settings(database=None)
    @given(st.sampled_from(SPACE_CASES), st.sampled_from(QUOTE_CASES),
           st.sampled_from(DASH_CASES), st.sampled_from(("A", "Ａ")))
    @example("\n\t", ("“", "”"), "–", "Ａ")
    def test_equivalent_quote_property(spaces, quotes, dash, letter):
        assert_equivalent(spaces, quotes, dash, letter)

    @settings(database=None, max_examples=100)
    @given(st.integers(min_value=0, max_value=len(ALT_VARIANTS) - 1),
           st.integers(min_value=0, max_value=len(BOX_HEADERS) - 1),
           st.sampled_from(BOX_PLACEMENTS),
           st.sampled_from((140, 220, 60_000)))
    @example(0, 0, "in_paragraph", 60_000)
    @example(2, 2, "in_floats", 140)
    def test_alternatives_and_boxed_text_offset_property(alt_index, header_index, placement, budget):
        assert_alternatives_and_boxed_offsets(alt_index, header_index, placement, budget)


def test_bad_items_do_not_remove_good_items():
    source = build_article(XML)
    data = {
        "design": "randomized-trial", "topics": ["sampling", {}],
        "question": {"text": "Population?", "quote": "We enrolled 42 adults."},
        "units": [{"what": "people", "n": True, "quote": "We enrolled 42 adults."}],
        "methods": [{"name": "Paired tests", "purpose": "Compare", "conditions": "",
                     "quote": "We used paired tests.", "section": "Methods"}],
        "findings": [
            {"statement": "Estimate", "numbers": [n], "quote": "The estimate was 3.2.", "section": "Results"}
            for n in ("3.2", "3.20")
        ],
        "tools": [{"tool": "statistical-analysis", "why": "The authors described their test."},
                  {"tool": [], "why": "Invalid."}],
    }
    card, drops, status = verify_card(data, source)
    assert status == "ok"
    assert drops == {"quote_not_in_source": 0, "number_not_in_quote": 1, "invalid_shape": 3}
    assert card["units"] == [] and len(card["findings"]) == 1
    assert card["findings"][0]["numbers"] == ["3.2"]
    assert len(card["methods"]) == len(card["tools"]) == 1


def test_strict_json_and_provider_usage_separate_from_card_validity():
    body = {"usage": {"prompt_tokens": 20, "completion_tokens": 5, "prompt_cache_hit_tokens": 7},
            "choices": [{"finish_reason": "stop", "message": {"content": '{"x": 1, "x": 2}'}}]}
    assert provider_reply(body) == Reply("invalid_response", (20, 5, 7))
    body["choices"][0]["message"]["content"] = '{"x": 1e400}'
    assert provider_reply(body) == Reply("invalid_response", (20, 5, 7))
    body["choices"][0]["message"]["content"] = "{}"
    assert provider_reply(body) == Reply("ok", (20, 5, 7), {})
    with pytest.raises(ValueError):
        strict_json('{"x": NaN}')


def test_report_counts_verified_methods_and_measured_spending(tmp_path, use_fixture_xml):
    archive = fixture_archive(tmp_path / "archive", 2)
    out = tmp_path / "output"
    result = {
        "design": "randomized-trial",
        "methods": [{"name": "Paired tests", "purpose": "Compare", "conditions": "",
                     "quote": "We used paired tests.", "section": "Methods"},
                    {"name": "Invented", "purpose": "Compare", "conditions": "",
                     "quote": "Missing from the article.", "section": "Methods"}],
        "tools": [{"tool": "statistical-analysis", "why": "The paper describes its test."}],
    }
    run_batch(archive, out, lambda _: Reply("ok", (100, 10, 25), result))
    report = summarize(out)
    assert report["statuses"] == {"ok": 2}
    assert report["designs"] == {"randomized-trial": 2}
    assert report["items"]["methods"] == report["dropped"]["quote_not_in_source"] == 2
    assert report["drop_rate"] == 0.25
    assert report["provider_tokens"] == {"prompt_tokens": 200, "completion_tokens": 20, "cached_tokens": 50}
    assert Decimal(report["known_cost_cny"]) == Prices().cost(200, 20, 50)
    assert report["top_methods_by_tool"] == {
        "statistical-analysis": [{"name": "Paired tests", "cards": 2}],
    }


def fixture_archive(path, count, *, held=()):
    (path / "bodies").mkdir(parents=True)
    with sqlite3.connect(path / "archive.db") as db:
        db.executescript("""
            CREATE TABLE docs(id, pmcid, pmid, doi, family, journal, pubdate, title, sha, locators, receipts);
            CREATE TABLE holds(pmcid PRIMARY KEY, reason);
        """)
        for i in range(count):
            pmcid = f"PMC{i + 1}"
            db.execute("INSERT INTO docs VALUES(?, ?, '', '', 'family', ?, ?, '', ?, '', ?)",
                       (i, pmcid, f"Journal {i // 4}", f"{2022 + i % 2}-01-01",
                        hashlib.sha256(XML).hexdigest(), json.dumps({"license": "CC BY 4.0"})))
        db.executemany("INSERT INTO holds VALUES (?, 'test hold')", ((pmcid,) for pmcid in held))
    return path


@pytest.fixture
def use_fixture_xml(monkeypatch):
    monkeypatch.setattr("extract.read_xml", lambda path: XML)


@pytest.mark.parametrize("count,first_limit", [(1, 1), (3, 1), (5, 3), (8, 8)])
def test_resume_never_calls_finished_items(tmp_path, use_fixture_xml, count, first_limit):
    archive = fixture_archive(tmp_path / "archive", count)
    out = tmp_path / "output"
    calls = []

    def fake(request):
        calls.append(request)
        return FakeClient()(request)

    run_batch(archive, out, fake, limit=first_limit, dry_run=True)
    run_batch(archive, out, fake, dry_run=True)
    run_batch(archive, out, fake, dry_run=True)
    rows = list(read_rows(out / "cards.jsonl"))
    assert len(calls) == len(rows) == len({row["pmcid"] for row in rows}) == count
    assert len(list(read_rows(out / "ledger.jsonl"))) == count
    assert summarize(out)["statuses"] == {"empty": count}


@pytest.mark.parametrize("capacity,expected", [(Decimal(0), 0), (Decimal("0.99"), 0),
                                                (Decimal(1), 1), (Decimal("2.01"), 2)])
def test_concurrent_budget_records_stop(tmp_path, use_fixture_xml, capacity, expected):
    archive = fixture_archive(tmp_path / "archive", 12)
    out = tmp_path / "output"
    prices = Prices(input=Decimal(0), cached=Decimal(0), output=Decimal(1_000_000) / 4096)
    calls = []

    def fake(_):
        calls.append(1)
        return Reply("ok", (0, 4096, 0), {})

    result = run_batch(archive, out, fake, cap=capacity, prices=prices, concurrency=4)
    assert result["reason"] == "budget_reached"
    assert Decimal(result["charged_cny"]) == expected <= capacity
    assert len(calls) == expected
    assert "stopped reason=budget_reached" in (out / "STATUS").read_text()
    assert run_batch(archive, out, fake, cap=capacity, prices=prices)["reason"] == "budget_reached"
    assert len(calls) == expected


def test_retry_failed_and_recover_interrupted_budget(tmp_path, monkeypatch, use_fixture_xml):
    monkeypatch.setattr("extract.time.sleep", lambda seconds: None)
    archive = fixture_archive(tmp_path / "archive", 1)
    out = tmp_path / "output"
    replies = iter([Reply("http_429", retryable=True), Reply("deadline_exceeded", retryable=True),
                    Reply("http_503", retryable=True)])
    result = run_batch(archive, out, lambda _: next(replies))
    assert result["statuses"] == {"failed": 1}
    assert [row["attempt"] for row in read_rows(out / "ledger.jsonl")] == [1, 2, 3]
    old = Decimal(result["charged_cny"])

    abandoned = Run(out, Prices(), cap=None, dry_run=False)
    abandoned.reserve({"pmcid": "PMC1"}, 1, 2000)
    with (out / "ledger.jsonl").open("ab") as stream:
        stream.write(b'{"partial":')
    result = run_batch(archive, out, lambda _: Reply("ok", (9, 4, 2), {}))
    last_calls = list(read_rows(out / "ledger.jsonl"))[-2:]
    assert last_calls[0]["outcome"] == "interrupted_unknown"
    assert last_calls[0]["cost_cny"] is None
    assert Decimal(result["charged_cny"]) == (old + Prices().ceiling(2000) + Prices().cost(9, 4, 2))
    assert result["statuses"] == {"empty": 1}
    assert summarize(out)["statuses"] == {"empty": 1}
    assert summarize(out)["provider_tokens"] == {
        "prompt_tokens": 9, "completion_tokens": 4, "cached_tokens": 2,
    }


def test_named_zero_input_failure_and_report_exit(tmp_path, monkeypatch, capsys):
    archive = fixture_archive(tmp_path / "archive", 1, held=("PMC1",))
    out = tmp_path / "output"
    result = run_batch(archive, out, lambda _: pytest.fail("called for a held article"))
    assert result["reason"] == "zero_input_articles"
    assert "stopped reason=zero_input_articles" in (out / "STATUS").read_text()
    monkeypatch.setattr("sys.argv", ["report.py", "--out", str(out)])
    assert report_main() == 2
    assert capsys.readouterr().err.strip() == "zero_cards"
    cli = subprocess.run([sys.executable, "-B", str(Path(__file__).with_name("extract.py")),
                          "--archive", str(archive), "--out", str(tmp_path / "cli"), "--dry-run"],
                         capture_output=True, check=False)
    assert cli.returncode == 2
    assert json.loads(cli.stdout)["reason"] == "zero_input_articles"


def test_sampling_round_robin_and_holds(tmp_path):
    archive = fixture_archive(tmp_path / "archive", 12, held=("PMC1", "PMC12"))
    first, total = archive_docs(archive)
    sample, stratified_total = archive_docs(archive, "stratified")
    assert total == stratified_total == 12
    assert {row["pmcid"] for row in first} == {row["pmcid"] for row in sample}
    assert len(sample) == 10
    assert {row["pmcid"] for row in sample}.isdisjoint({"PMC1", "PMC12"})
    assert len({row["journal"] for row in sample[:3]}) == 3
    strata = Counter((row["journal"], row["pubdate"][:4]) for row in sample[:6])
    assert len(strata) == 6
    assert sample == archive_docs(archive, "stratified")[0]


def test_sigterm_finishes_inflight_and_stops(tmp_path, use_fixture_xml):
    archive = fixture_archive(tmp_path / "archive", 3)
    out = tmp_path / "output"

    def fake(_):
        os.kill(os.getpid(), signal.SIGTERM)
        return Reply("ok", (9, 4, 2), {})

    result = run_batch(archive, out, fake, concurrency=1, handle_signals=True)
    assert result["reason"] == "sigterm"
    assert result["completed"] == 1
    assert "stopped reason=sigterm" in (out / "STATUS").read_text()


@pytest.mark.skipif(not (DEFAULT_ARCHIVE / "archive.db").is_file(),
                    reason="frozen open-access archive is unavailable")
def test_real_archive_three_articles():
    pmcids = ("PMC7618032", "PMC7616250", "PMC12853418")
    for pmcid in pmcids:
        xml = read_xml(DEFAULT_ARCHIVE / "bodies" / f"{pmcid}.xml.zst")
        article = build_article(xml)
        starts = {section.title.casefold(): section.start for section in article.full_sections}
        assert len(article.full_text[starts["methods"]:starts["results"]]) > 100, pmcid
        assert len(article.full_text[starts["results"]:starts["discussion"]]) > 100, pmcid
        assert not any(s.title.casefold() == "references" for s in article.full_sections)
        refs = ET.fromstring(xml).findall(".//ref-list/ref")
        assert refs, pmcid
        bibliography = [normalize("".join(ref.itertext())) for ref in refs]
        assert any(len(entry) >= 80 and entry not in article.full_text for entry in bibliography), pmcid


def _reference_plain_article(xml: bytes, budget: int = 60_000):
    """Pre-fix plain-paragraph reference model (SKIP with alternatives, no boxed-text split)."""
    skip = {"ref-list", "ref", "ack", "author-notes", "contrib-group", "aff",
            "permissions", "bio", "supplementary-material", "sub-article", "alternatives"}

    def inline(node):
        pieces = [node.text or ""]
        for child in node:
            if child.tag not in skip:
                pieces.append(inline(child))
            pieces.append(child.tail or "")
        return "".join(pieces)

    def caption(node):
        cap = node.find("caption")
        if cap is None:
            return ""
        parts = [normalize(inline(n)) for n in node.findall("caption/*")]
        return " ".join(filter(None, parts)) if parts else normalize(inline(cap))

    def table(node):
        rows = []
        for row in node.iter("tr"):
            cells = [normalize(inline(cell)) for cell in row if cell.tag in {"th", "td"}]
            if cells:
                rows.append(" | ".join(cells))
        return " / ".join(rows)

    def chunks(root):
        def walk(node, title, kind, heading="", background=False):
            parts = [heading, node.text or ""]
            for child in node:
                tag = child.tag
                if tag == "sec" or tag in {"table-wrap", "fig", "table"}:
                    text = normalize(" ".join(parts))
                    if text:
                        yield title, kind, text, background
                    parts = []
                    if tag == "sec":
                        ctitle = normalize(inline(child.find("title"))) if child.find("title") is not None else ""
                        stype = normalize(child.get("sec-type", "")).casefold()
                        declared = SECTION_TYPES.get(stype, stype)
                        named = SECTION_TYPES.get(ctitle.casefold(), ctitle.casefold())
                        ckind = kind if kind == "abstract" else next(
                            (k for k in (declared, named) if k in PRIORITY[1:4]), kind)
                        intro = stype in {"intro", "background"} or (node.tag == "body" and child is node.find("sec"))
                        yield from walk(child, ctitle or title, ckind, ctitle, background or intro)
                    else:
                        default = "Figure" if tag == "fig" else "Table"
                        label = normalize(child.findtext("label") or default)
                        cells = table(child) if tag != "fig" else ""
                        contents = normalize(" ".join([label, caption(child), cells]))
                        if contents != label:
                            yield label, default.casefold(), contents, background
                elif tag not in skip and tag != "title":
                    if any(n.tag in {"sec", "table-wrap", "fig", "table"} for n in child.iter()):
                        text = normalize(" ".join(parts))
                        if text:
                            yield title, kind, text, background
                        parts = []
                        yield from walk(child, title, kind, background=background)
                    else:
                        parts.append(inline(child))
                parts.append(child.tail or "")
            text = normalize(" ".join(parts))
            if text:
                yield title, kind, text, background

        meta = root.find("front/article-meta")
        if meta is not None:
            t = meta.find("title-group/article-title")
            if t is not None and (txt := normalize(inline(t))):
                yield "Title", "title", txt, False
            for ab in meta.findall("abstract"):
                yield from walk(ab, "Abstract", "abstract", "Abstract")
        body = root.find("body")
        if body is not None:
            yield from walk(body, "Body", "body")
        for tag in ("floats-group", "back"):
            cont = root.find(tag)
            if cont is not None:
                for ch in cont:
                    if ch.tag in {"fig", "table-wrap", "table", "fig-group", "table-wrap-group"}:
                        wrap = ET.Element("floats")
                        wrap.append(ch)
                        yield from walk(wrap, "Floats", "body")

    raw_chunks = list(chunks(parse_article(xml)))
    full_text = " ".join(t for _, _, t, _ in raw_chunks)
    full_sections, offset = [], 0
    for i, (title, _, text, bg) in enumerate(raw_chunks, 1):
        full_sections.append(Section(f"s{i}", title, offset, offset + len(text), bg))
        offset += len(text) + 1
    kept, remaining = {}, budget + 1
    prio = {k: i for i, k in enumerate(PRIORITY)}
    for i in sorted(range(len(raw_chunks)), key=lambda idx: prio.get(raw_chunks[idx][1], len(prio))):
        text = raw_chunks[i][2]
        if remaining <= 1:
            break
        if len(text) >= remaining:
            text = text[:remaining - 1]
            if not raw_chunks[i][2][len(text)].isspace():
                text = text.rpartition(" ")[0] or text
            kept[i] = text.rstrip()
            break
        kept[i] = text
        remaining -= len(text) + 1
    offset, sections, ranges, cuts = 0, [], [], []
    for i, full in enumerate(full_sections):
        text = kept.get(i)
        if text:
            sections.append(Section(full.id, full.title, offset, offset + len(text), full.background))
            end = full.start + len(text)
            if ranges and ranges[-1][1] + 1 == full.start:
                ranges[-1] = (ranges[-1][0], end)
            else:
                ranges.append((full.start, end))
            offset += len(text) + 1
        if text != raw_chunks[i][2]:
            cuts.append(full.id)
    return Article(" ".join(kept[i] for i in sorted(kept)), full_text,
                   tuple(sections), tuple(full_sections), tuple(ranges), tuple(cuts))


def test_pinned_counterexample_jats_alternatives_and_boxed_text_section_attribution(tmp_path, monkeypatch):
    # Pinned counterexamples from audit L9b (#36 PMC10868104 inline-formula alternatives;
    # #28 PMC13211948 boxed-text Clinical Perspective inside Data Availability; multi-table alternatives).
    xml = (
        r'<article><front><article-meta><title-group><article-title>Counterexample study</article-title>'
        r'</title-group></article-meta></front><body>'
        r'<sec sec-type="methods"><title>Methods</title><p>Since the values we are interested in, '
        r'<inline-formula><alternatives>'
        r'<tex-math>\documentclass[12pt]{minimal}\usepackage{amsmath}\begin{document}$$\hat{\pi}^{(j)}_k$$\end{document}</tex-math>'
        r'<math><msubsup><mover><mi>π</mi><mo>^</mo></mover><mi>k</mi><mrow><mo>(</mo><mi>j</mi><mo>)</mo></mrow></msubsup></math>'
        r'<inline-graphic href="ieq1.gif"/></alternatives></inline-formula> and '
        r'<inline-formula><alternatives>'
        r'<tex-math>\documentclass[12pt]{minimal}\begin{document}$$X$$\end{document}</tex-math>'
        r'<inline-graphic href="ieq2.gif"/></alternatives></inline-formula>, overfitting is likely.</p></sec>'
        r'<table-wrap><label>Table 1</label><caption><title>Rates</title></caption>'
        r'<alternatives><graphic href="t1.jpg"/>'
        r'<table><tr><th>Arm</th><th>Rate</th></tr><tr><td>Active</td><td>0.4</td></tr></table>'
        r'<table><tr><th>Arm</th><th>Rate</th></tr><tr><td>Active</td><td>0.4</td></tr></table>'
        r'</alternatives></table-wrap>'
        r'<sec><title>Data Availability</title><p>The GWAS summary statistics will be published in full.'
        r'<boxed-text id="dtbox2"><label>Clinical Perspective</label>'
        r'<p>Randomized controlled trials are needed to confirm these findings.</p></boxed-text>'
        r' Study accessions follow.</p></sec></body>'
        r'<floats-group><boxed-text id="bx1"><caption><title>Research in context</title></caption>'
        r'<p>Prior studies examined observational cohorts.</p></boxed-text></floats-group></article>'
    ).encode()
    article = build_article(xml)
    _assert_article_partition(article)
    math_quote = "Since the values we are interested in, π^k(j) and X, overfitting is likely."
    box_quote = "Randomized controlled trials are needed to confirm these findings."
    float_quote = "Prior studies examined observational cohorts."
    assert math_quote in article.full_text
    assert article.full_text.count("Arm | Rate / Active | 0.4") == 1
    assert "\\documentclass" not in article.full_text

    # Verify condensation section recovery attributes the boxed quote to Clinical Perspective,
    # even when a pre-fix card recorded a shifted quote_start.
    monkeypatch.setattr("families.read_xml", lambda path: xml)
    cards = tmp_path / "cards.jsonl"
    cards.write_bytes(json_line({
        "pmcid": "PMC13211948", "family": "fam1", "journal": "J", "pubdate": "2025-01-01",
        "sha": hashlib.sha256(xml).hexdigest(), "status": "ok",
        "card": {
            "design": "mendelian-randomization", "topics": ["heart failure"],
            "question": [], "units": [], "methods": [], "findings": [], "limitations": [],
            "pitfalls": [{"statement": "Overfitting risk", "quote": math_quote,
                          "quote_start": article.full_text.index(math_quote),
                          "quote_end": article.full_text.index(math_quote) + len(math_quote)}],
            "openProblems": [
                {"statement": "RCT confirmation", "quote": box_quote, "quote_start": 0, "quote_end": len(box_quote)},
                {"statement": "Context gap", "quote": float_quote,
                 "quote_start": article.full_text.index(float_quote),
                 "quote_end": article.full_text.index(float_quote) + len(float_quote)},
            ],
            "tools": [{"tool": "mendelian-randomization", "why": "Applicable."}],
        },
    }))
    condense(cards, tmp_path, archive=tmp_path)
    by_name = {obj["name"]: obj for obj in read_rows(tmp_path / "objects.jsonl")}
    assert by_name["RCT confirmation"]["evidence"][0]["section"].endswith("Clinical Perspective")
    assert "Data Availability" not in by_name["RCT confirmation"]["evidence"][0]["section"]
    assert by_name["Context gap"]["evidence"][0]["section"].endswith("Research in context")


def test_positive_control_plain_paragraphs_match_reference_byte_for_byte():
    for budget in (60_000, 340, 120):
        assert build_article(XML, budget) == _reference_plain_article(XML, budget)
    if (DEFAULT_ARCHIVE / "archive.db").is_file():
        checked = 0
        for path in sorted((DEFAULT_ARCHIVE / "bodies").glob("*.xml.zst")):
            raw = read_xml(path)
            root = parse_article(raw)
            if root.find(".//alternatives") is not None or root.find(".//boxed-text") is not None:
                continue
            assert build_article(raw) == _reference_plain_article(raw), path.name
            checked += 1
            if checked == 60:
                break
        assert checked == 60
        # Real archive counterexamples (#28 PMC13211948 and #36 PMC10868104):
        pmc28 = build_article(read_xml(DEFAULT_ARCHIVE / "bodies/PMC13211948.xml.zst"))
        q28 = "Randomized controlled trials are needed to confirm these findings"
        pos28 = pmc28.full_text.index(q28)
        owners28 = [s.title for s in pmc28.full_sections if pos28 < s.end and pos28 + len(q28) > s.start]
        assert owners28 == ["Clinical Perspective"]
        pmc36 = build_article(read_xml(DEFAULT_ARCHIVE / "bodies/PMC10868104.xml.zst"))
        assert "Since the values we are interested in, π^k(j) and π^k(i,j)" in pmc36.full_text
        assert "\\documentclass" not in pmc36.full_text


def test_a_named_reextraction_calls_exactly_those_articles(tmp_path, use_fixture_xml):
    archive = fixture_archive(tmp_path / "archive", 6, held={"PMC6"})
    calls = []

    def fake(request):
        calls.append(request)
        return FakeClient()(request)

    run_batch(archive, tmp_path / "named", fake, dry_run=True, pmcids=["PMC2", "PMC5"])
    rows = list(read_rows(tmp_path / "named" / "cards.jsonl"))
    assert sorted(row["pmcid"] for row in rows) == ["PMC2", "PMC5"] and len(calls) == 2
    # Counterexamples: a held or unknown article, or an empty list, is refused before any call.
    for bad in (["PMC6"], ["PMC99"], [], ["PMC1", "PMC99"]):
        with pytest.raises(ValueError):
            run_batch(archive, tmp_path / f"bad-{len(bad)}-{'-'.join(bad)}", fake, dry_run=True, pmcids=bad)
    assert len(calls) == 2
