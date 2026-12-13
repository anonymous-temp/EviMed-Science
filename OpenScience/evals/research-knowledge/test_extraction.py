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

from article import build_article, normalize, read_xml
from extract import (DEFAULT_ARCHIVE, FakeClient, Prices, Reply, Run, archive_docs, provider_reply,
                     read_rows, run_batch, strict_json, verify_card)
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
