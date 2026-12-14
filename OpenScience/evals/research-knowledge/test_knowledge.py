"""Seeded controls for the offline stage 2 pipeline."""

from collections import Counter
from copy import deepcopy
from decimal import Decimal
import os
from pathlib import Path
import random
import signal
import subprocess
import sys

import pytest

from aliases import Batch, LexicalClient, batches, run_aliases, verify_aliases
from atlas import atlas
from condense import condense, objects
from extract import Prices, Reply, Run, TOOLS, read_rows, strict_json
from index import build_index, tokenize
from knowledge import lexical, problem_scope, records, replace_lines
from query import query

HERE = Path(__file__).resolve().parent
FIXTURE = HERE / "fixtures" / "cards.jsonl"
META = "meta-analysis"


def test_family_support_and_real_quote_provenance_are_shuffle_invariant(tmp_path):
    cards = records(FIXTURE)
    assert len(cards) == 40
    baseline_dir = tmp_path / "baseline"
    count = condense(FIXTURE, baseline_dir)
    baseline = (baseline_dir / "objects.jsonl").read_bytes()
    produced = list(read_rows(baseline_dir / "objects.jsonl"))
    assert len(produced) == count["objects"] > 0
    assert len({obj["id"] for obj in produced}) == len(produced)
    method = next(obj for obj in produced if obj["kind"] == "method" and META in obj["suggested_tools"]
                  and lexical(obj["name"]) == "random effect meta analysis")
    assert method["support"] == 6  # Eight papers, with two pairs of related reports.
    assert method["purposes"][0]["support"] == method["conditions"][0]["support"] == 6
    assert method["designs"] == {"meta-analysis": 6}
    assert method["years"] == [2021, 2024]
    assert len({source["journal"] for source in method["evidence"][:3]}) == 3
    assert len({source["year"] for source in method["evidence"][:3]}) == 3
    by_pmcid = {row["pmcid"]: row for row in cards}
    assert len({by_pmcid[source["pmcid"]]["family"] for source in method["evidence"][:6]}) == 6
    fields = {"method": ["methods"], "pitfall": ["pitfalls", "limitations"], "problem": ["openProblems"]}
    for obj in produced:
        assert 1 <= len(obj["evidence"]) <= 8
        for source in obj["evidence"]:
            row = by_pmcid[source["pmcid"]]
            assert source["journal"] == row["journal"]
            assert source["year"] == int(row["pubdate"][:4])
            assert any(
                (source["quote"], source["section"]) == (item["quote"], item.get("section"))
                for field in fields[obj["kind"]] for item in row["card"][field]
            )
    assert any(by_pmcid[entry["pmcid"]]["card"]["tools"] == []
                   for obj in produced if obj["kind"] == "method" for entry in obj["evidence"])
    rng = random.Random(20261213)
    for _ in range(25):
        rng.shuffle(cards)
        cards_path = tmp_path / "shuffled.jsonl"
        replace_lines(cards_path, [*cards, deepcopy(cards[0])])
        assert condense(cards_path, tmp_path) == count
        assert (tmp_path / "objects.jsonl").read_bytes() == baseline


@pytest.mark.parametrize(("left", "right"), [
    ("Random-effects metaanalyses", "random effects meta-analysis."),
    ("Randomised trials", "randomized trial"),
    ("Paired test", "paired tests"),
])
def test_closed_lexical_equivalences(left, right):
    assert lexical(left) == lexical(right)


@pytest.mark.parametrize(("left", "right"), [
    ("Fixed-effect meta-analysis", "random-effects meta-analysis"),
    ("Sign -1", "sign 1"), ("p < .05", "p > .05"), ("odds", "odd"),
    ("Unadjusted regression", "adjusted regression"),
])
def test_lexical_fallback_does_not_guess(left, right):
    assert lexical(left) != lexical(right)


def test_family_support_property_tracks_conditions_and_unknown_families():
    source = records(FIXTURE)[0]
    rng = random.Random(1213)
    for count in range(1, 32):
        cards = []
        expected = set()
        special = set()
        for i in range(count):
            row = deepcopy(source)
            family = rng.choice([None, "family-a", "family-b", "family-c"])
            row.update(pmcid=f"PMC{i}", family=family)
            condition = rng.choice(["A", "B"])
            row["card"]["methods"][0]["conditions"] = condition
            cards.append(row)
            if family:
                expected.add(family)
                if condition == "A":
                    special.add(family)
        method = next(obj for obj in objects(cards, {}) if obj["kind"] == "method" and META in obj["suggested_tools"])
        assert method["support"] == len(expected)
        assert method["unidentified_reports"] == sum(not row["family"] for row in cards)
        counts = {entry["text"]: entry["support"] for entry in method["conditions"]}
        assert counts.get("A", 0) == len(special)
        supports = [entry["support"] for entry in method["conditions"]]
        assert supports == sorted(supports, reverse=True)


def test_alias_validation_checks_foreign_roots_and_whole_numbers_per_cluster():
    batch = Batch("method", {
        "random effects": {"The analysis comprised 12 studies with I2 of 0.06."},
        "random-effects model": {"There were 3 subgroups."},
        "fixed effect": {"There were 7 trials."},
    })
    raw = {"aliases": {"random-effects model": "random effects", "fixed effect": "foreign method",
                       "foreign entry": "fixed effect"},
           "summaries": {"random effects": "Used across 12 studies and 3 subgroups.",
                         "fixed effect": "Used across 12 studies."}}
    aliases, summaries, checks = verify_aliases(raw, batch)
    assert aliases == {"random-effects model": "random effects",
                       "fixed effect": "fixed effect", "random effects": "random effects"}
    assert summaries == {"random effects": "Used across 12 studies and 3 subgroups."}
    assert checks == {"invalid_alias": 2, "invalid_summary": 0, "summary_number_not_in_quotes": 1}
    rng = random.Random(29)
    for item in ("1", "6", ".06", "-3", "7", *(str(rng.randint(13, 999)) for _ in range(25))):
        raw["summaries"]["random effects"] = f"Used with {item} subgroups."
        _, summaries, checks = verify_aliases(raw, batch)
        assert summaries == {}
        assert checks["summary_number_not_in_quotes"] == 2
    cycle = {"aliases": {"fixed effect": "random effects", "random effects": "fixed effect"}}
    aliases, _, checks = verify_aliases(cycle, batch)
    assert aliases == {name: name for name in batch.quotes}
    assert checks["invalid_alias"] == 2


def test_problems_require_structured_scope_and_ignore_tools_and_aliases():
    rows = records(FIXTURE)[:3]
    first, second = "More data are needed", "Replication requires further data"
    for row, statement in zip(rows, (first, second, first.upper() + "."), strict=True):
        row["card"]["openProblems"][0]["statement"] = statement
    rows[2]["card"].update(tools=[], topics=["Blood pressure."])
    alias_data = {"problem": {second: first},
                  "summaries": {"problem": {first: "The unresolved issue affects 999 settings."}}}
    for aliases in ({}, alias_data):
        problems = [obj for obj in objects(rows, aliases) if obj["kind"] == "problem"]
        assert len(problems) == 2
        combined, isolated = sorted(problems, key=lambda obj: -obj["support"])
        assert combined["name"] == first and combined["support"] == 2
        assert len(combined["variants"]) == 2 and "summary" not in combined
        assert isolated["name"] == second and isolated["support"] == 1
    rows[2]["card"]["topics"] = ["Another subject"]
    unmerged = [obj for obj in objects(rows, alias_data) if obj["kind"] == "problem"]
    assert len(unmerged) == 3 and all(obj["support"] == 1 for obj in unmerged)
    assert len({obj["id"] for obj in unmerged}) == 3


def _problem_card(pmcid, family, statement, *, design="cohort", topics=("blood pressure",), **structured):
    item = {"statement": statement, "quote": f"Quote for {pmcid}.", "quote_start": 0, "quote_end": 10}
    item.update(structured)
    return {
        "pmcid": pmcid, "family": family, "journal": "J", "pubdate": "2025-01-01",
        "sha": pmcid, "status": "ok",
        "card": {
            "design": design, "topics": list(topics), "question": [], "units": [],
            "methods": [], "findings": [], "limitations": [], "pitfalls": [],
            "openProblems": [item], "tools": [{"tool": META, "why": "Applicable."}],
        },
    }


def test_pinned_counterexamples_generic_open_problems_across_different_questions_never_merge():
    # Audit counterexample #25 (2c3e9204459c): PMC10958234 vs PMC12432641 shared generic wording
    # and cohort design, but studied unrelated populations, exposures and outcomes.
    stmt_a = "Mechanisms underlying the association remain unclear"
    stmt_b = "Mechanisms underlying the association remain unclear."
    assert lexical(stmt_a) == lexical(stmt_b)
    stage1_pair = [
        _problem_card("PMC10958234", "38512255", stmt_a, design="cohort",
                      topics=["body mass index variability", "cardiovascular disease events"]),
        _problem_card("PMC12432641", "40938598", stmt_b, design="cohort",
                      topics=["childhood loneliness", "cognitive decline", "dementia risk"]),
    ]
    pico_pair = [
        _problem_card("PMC10958234", "38512255", stmt_a, design="cohort",
                      population="US veterans", exposure="body mass index variability",
                      outcome="adverse cardiovascular events"),
        _problem_card("PMC12432641", "40938598", stmt_b, design="cohort",
                      population="older adults", exposure="childhood loneliness",
                      outcome="cognitive decline and dementia"),
    ]
    # Audit counterexample #28 (ff6d098c4215): PMC11377141 (cohort) vs PMC13211948 (MR).
    rct_pair = [
        _problem_card("PMC11377141", "39246719", "Randomised controlled trials needed to confirm findings",
                      design="cohort", population="adults without type 2 diabetes",
                      intervention="tirzepatide", outcome="type 2 diabetes and cardiovascular events"),
        _problem_card("PMC13211948", "42017882", "Randomized controlled trials needed to confirm findings",
                      design="mendelian-randomization", population="patients with heart failure",
                      exposure="body mass index", outcome="all-cause mortality"),
    ]
    for pair in (stage1_pair, pico_pair, rct_pair):
        produced = [obj for obj in objects(pair, {}) if obj["kind"] == "problem"]
        assert len(produced) == 2
        assert len({obj["id"] for obj in produced}) == 2
        assert all(obj["support"] == 1 and len(obj["evidence"]) == 1 for obj in produced)


def test_positive_control_genuine_multifamily_open_problem_merges():
    first = _problem_card(
        "PMC1001", "family-1", "Randomised controlled trials needed to confirm findings",
        design="mendelian-randomization", topics=["heart failure", "body mass index"],
        population="Patients with heart failure", exposure="Higher body-mass index",
        intervention=None, outcome="All-cause mortality",
    )
    second = _problem_card(
        "PMC1002", "family-2", "Randomized controlled trials needed to confirm findings.",
        design="Mendelian randomization", topics=["other label"],
        population="patients with heart failure.", exposure=None,
        intervention="higher body mass index", outcome="all cause mortality",
    )
    forward = list(objects([first, second], {}))
    reverse = list(objects([second, first], {}))
    assert forward == reverse and len(forward) == 1
    merged = forward[0]
    assert merged["support"] == 2
    assert len(merged["evidence"]) == 2 and len(merged["variants"]) == 2


PROBLEM_STATEMENTS = (
    ("Mechanisms underlying the association remain unclear", "Mechanisms underlying the association remain unclear."),
    ("Randomised controlled trials needed", "Randomized controlled trials needed."),
    ("Longer follow-up is required", "Distinct methodological gap"),
)
POPULATIONS = ("Adults with heart failure", "adults with heart-failure.", "Neonates in intensive care", None, "", "unknown")
EXPOSURES = ("Body-mass index", "body mass index", "Childhood loneliness", None, "", "Unknown")
OUTCOMES = ("All-cause mortality", "all cause mortality.", "Incident dementia", None)
DESIGNS_POOL = ("cohort", "Cohort.", "mendelian-randomization", None, "unknown")


def _assert_problem_merge_contract(stmt_idx, pop_a, pop_b, exp_a, exp_b, out_a, out_b, des_a, des_b):
    left_stmt, right_stmt = PROBLEM_STATEMENTS[stmt_idx]
    left = _problem_card("PMC1", "fam-a", left_stmt, design=des_a,
                         population=pop_a, exposure=exp_a, outcome=out_a)
    right = _problem_card("PMC2", "fam-b", right_stmt, design=des_b,
                          population=pop_b, exposure=exp_b, outcome=out_b)
    scope_left = problem_scope(left, left["card"]["openProblems"][0])
    scope_right = problem_scope(right, right["card"]["openProblems"][0])
    should_merge = (
        lexical(left_stmt) == lexical(right_stmt)
        and scope_left is not None
        and scope_left == scope_right
    )
    unknown_present = any(
        value is None or not str(value).strip() or lexical(str(value)) == "unknown"
        for value in (pop_a, pop_b, exp_a, exp_b, out_a, out_b, des_a, des_b)
    )
    if unknown_present:
        assert not should_merge
    forward = list(objects([left, right], {}))
    backward = list(objects([right, left], {}))
    assert forward == backward
    if should_merge:
        assert len(forward) == 1 and forward[0]["support"] == 2
    else:
        assert len(forward) == 2 and len({o["id"] for o in forward}) == 2
        assert all(o["support"] == 1 for o in forward)


try:
    from hypothesis import example, given, settings, strategies as st
except ImportError:
    @pytest.mark.parametrize("case", [
        (0, "Adults with heart failure", "adults with heart-failure.", "Body-mass index", "body mass index",
         "All-cause mortality", "all cause mortality.", "cohort", "Cohort."),
        (0, "Adults with heart failure", "Neonates in intensive care", "Body-mass index", "body mass index",
         "All-cause mortality", "All-cause mortality", "cohort", "cohort"),
        (0, "Adults with heart failure", "Adults with heart failure", "Body-mass index", "Childhood loneliness",
         "All-cause mortality", "All-cause mortality", "cohort", "cohort"),
        (0, "Adults with heart failure", "Adults with heart failure", "Body-mass index", "Body-mass index",
         "All-cause mortality", "Incident dementia", "cohort", "cohort"),
        (1, "Adults with heart failure", "Adults with heart failure", "Body-mass index", "Body-mass index",
         "All-cause mortality", "All-cause mortality", "cohort", "mendelian-randomization"),
        (0, None, None, "Body-mass index", "Body-mass index", "All-cause mortality", "All-cause mortality", "cohort", "cohort"),
        (0, "Adults with heart failure", "Adults with heart failure", "", "", "All-cause mortality", "All-cause mortality", "cohort", "cohort"),
        (0, "Adults with heart failure", "Adults with heart failure", "Unknown", "Unknown", "All-cause mortality", "All-cause mortality", "cohort", "cohort"),
        (0, "Adults with heart failure", "Adults with heart failure", "Body-mass index", "Body-mass index", None, None, "cohort", "cohort"),
        (0, "Adults with heart failure", "Adults with heart failure", "Body-mass index", "Body-mass index", "All-cause mortality", "All-cause mortality", None, None),
        (2, "Adults with heart failure", "Adults with heart failure", "Body-mass index", "Body-mass index", "All-cause mortality", "All-cause mortality", "cohort", "cohort"),
    ])
    def test_open_problem_structured_merge_property(case):
        _assert_problem_merge_contract(*case)
else:
    @settings(database=None, max_examples=120)
    @given(
        st.integers(min_value=0, max_value=len(PROBLEM_STATEMENTS) - 1),
        st.sampled_from(POPULATIONS), st.sampled_from(POPULATIONS),
        st.sampled_from(EXPOSURES), st.sampled_from(EXPOSURES),
        st.sampled_from(OUTCOMES), st.sampled_from(OUTCOMES),
        st.sampled_from(DESIGNS_POOL), st.sampled_from(DESIGNS_POOL),
    )
    @example(0, "Adults with heart failure", "Neonates in intensive care",
             "Body-mass index", "Childhood loneliness",
             "All-cause mortality", "Incident dementia", "cohort", "cohort")
    @example(0, "Adults with heart failure", "adults with heart-failure.",
             "Body-mass index", "body mass index",
             "All-cause mortality", "all cause mortality.", "cohort", "Cohort.")
    @example(0, None, None, "Body-mass index", "Body-mass index",
             "All-cause mortality", "All-cause mortality", "cohort", "cohort")
    def test_open_problem_structured_merge_property(stmt_idx, pop_a, pop_b, exp_a, exp_b, out_a, out_b, des_a, des_b):
        _assert_problem_merge_contract(stmt_idx, pop_a, pop_b, exp_a, exp_b, out_a, out_b, des_a, des_b)


def test_explicit_alias_identities_keep_lexical_variants_separate():
    rows = records(FIXTURE)[:2]
    raw_names = [row["card"]["methods"][0]["name"] for row in rows]
    assert raw_names[0] != raw_names[1]
    assert lexical(raw_names[0]) == lexical(raw_names[1])

    def method_names(alias_data):
        return {obj["name"] for obj in objects(rows, alias_data)
                if obj["kind"] == "method" and META in obj["suggested_tools"]}

    assert len(method_names({})) == 1
    assert method_names({"method": {name: name for name in raw_names}}) == set(raw_names)
    assert method_names({"method": dict.fromkeys(raw_names, raw_names[1])}) == {raw_names[1]}


def test_alias_run_budget_retry_resume_and_crash_accounting(tmp_path, monkeypatch):
    monkeypatch.setattr("extract.time.sleep", lambda _: None)
    out = tmp_path / "aliases"
    prices = Prices(input=Decimal(0), cached=Decimal(0), output=Decimal(1_000_000) / 4096)
    planned = list(batches(records(FIXTURE)))
    assert len(planned) > 2
    calls = []

    def fake(request):
        calls.append(strict_json(request["messages"][-1]["content"]))
        if len(calls) == 1:
            return Reply("http_429", (0, 0, 0), retryable=True)
        return Reply("ok", (0, 4096, 0), {})

    assert run_aliases(FIXTURE, out, fake, prices=prices, cap=Decimal(0))["reason"] == "budget_reached"
    assert not calls
    summary = run_aliases(FIXTURE, out, fake, prices=prices, cap=Decimal(1))
    assert summary["reason"] == "budget_reached"
    assert summary["batches_ready"] == 1
    assert Decimal(summary["charged_cny"]) == 1
    assert calls[0] == calls[1]
    assert len(calls) == 2
    abandoned = Run(out, prices, cap=None, dry_run=False, result_file="batches.jsonl")
    abandoned.reserve({"pmcid": planned[1].id}, 1, 1)
    with (out / "ledger.jsonl").open("ab") as stream:
        stream.write(b'{"partial":')
    summary = run_aliases(FIXTURE, out, fake, prices=prices, cap=Decimal(len(planned) + 1))
    assert summary["reason"] == "completed"
    assert summary["batches_ready"] == len(planned)
    assert Decimal(summary["charged_cny"]) == len(planned) + 1
    assert len(calls) == len(planned) + 1
    assert Counter(row["outcome"] for row in read_rows(out / "ledger.jsonl")) == {
        "http_429": 1, "ok": len(planned), "interrupted_unknown": 1,
    }
    assert run_aliases(FIXTURE, out, fake, prices=prices)["batches_ready"] == len(planned)
    assert len(calls) == len(planned) + 1
    with pytest.raises(ValueError, match="output_run_mismatch"):
        run_aliases(FIXTURE, out, fake, dry_run=True, prices=prices)


def test_alias_signal_stop_and_dry_run_never_charge(tmp_path):
    calls = []

    def stop_after_dispatch(request):
        calls.append(1)
        os.kill(os.getpid(), signal.SIGTERM)
        return LexicalClient()(request)

    first = run_aliases(FIXTURE, tmp_path, stop_after_dispatch, dry_run=True, handle_signals=True)
    assert first["reason"] == "sigterm" and first["batches_ready"] == len(calls) == 1
    assert first["charged_cny"] == "0"
    finished = run_aliases(FIXTURE, tmp_path, LexicalClient(), dry_run=True)
    assert finished["batches"] == finished["batches_ready"]
    assert finished["charged_cny"] == "0"
    assert "stopped reason=sigterm" in (tmp_path / "STATUS").read_text()


def test_atlas_and_index_round_trip(tmp_path):
    condense(FIXTURE, tmp_path)
    objects_path = tmp_path / "objects.jsonl"
    atlas_summary = atlas(objects_path, tmp_path)
    atlas_path = tmp_path / "atlas"
    assert atlas_summary["tools"] == len(list(atlas_path.glob("*.md"))) == len(TOOLS)
    assert len(list(atlas_path.glob("*.json"))) == len(TOOLS)
    assert (atlas_path / "drug-selection.md").read_text().splitlines() == [
        "# drug-selection — no knowledge objects",
    ]
    assert strict_json((atlas_path / "drug-selection.json").read_bytes()) == {
        "suggested_for": "drug-selection", "method": [], "pitfall": [], "problem": [],
    }
    populated = (atlas_path / "meta-analysis.md").read_text()
    assert "6 families, 2021–2024" in populated
    assert "https://pmc.ncbi.nlm.nih.gov/articles/PMC" in populated

    index_summary = build_index(FIXTURE, objects_path, tmp_path)
    loaded = strict_json((tmp_path / "index.json").read_bytes())
    assert index_summary["documents"] > atlas_summary["objects"]
    method_only = {"tool": META, "kind": "method", "limit": 1}
    for name, fragment, expected in (
        ("design by treatment interaction", "compare direct and indirect evidence", "design by treatment interaction"),
        ("Hartung Knapp adjustment", "reflect uncertainty across", "hartung knapp adjustment"),
        ("random effects meta-analysis", "vary across clinics", "random effect meta analysis"),
    ):
        for search in (name, fragment):
            top, = query(loaded, search, **method_only)["results"]
            assert lexical(top["title"]) == expected
            assert set(top) == {"kind", "suggested_tools", "title", "statement", "support", "years", "evidence"}
    assert query(loaded, "哈廷调整", **method_only) == {"status": "empty", "results": []}
    assert query(loaded, "quasar", **method_only) == {"status": "empty", "results": []}
    assert query(loaded, "Hartung", **method_only, since=2025)["status"] == "empty"
    assert query(loaded, "Hartung", **method_only, since=2024)["status"] == "ok"
    finding, = query(loaded, "配对 PMC900000021", kind="finding", limit=1)["results"]
    assert set(finding["suggested_tools"]) == {"statistical-analysis", "peer-review"}
    assert finding["evidence"][0]["pmcid"] == "PMC900000021"
    assert list(tokenize("中文查询 PMC9001甲 １２.５")) == ["中文", "文查", "查询", "pmc9001", "甲", "12", "5"]


@pytest.mark.parametrize("with_failed_card", [False, True])
def test_zero_input_fails_at_all_entry_points(tmp_path, with_failed_card):
    path = tmp_path / "cards.jsonl"
    rows = [{"pmcid": "PMC1", "status": "failed", "card": None}] if with_failed_card else []
    replace_lines(path, rows)
    objects_path = tmp_path / "objects.jsonl"
    objects_path.touch()
    replace_lines(tmp_path / "index.json", [{"version": 2, "documents": []}])
    common = ["--cards", str(path), "--out", str(tmp_path)]
    cases = [
        ("aliases.py", [*common, "--dry-run"], "zero_cards"),
        ("condense.py", common, "zero_cards"),
        ("atlas.py", ["--objects", str(objects_path), "--out", str(tmp_path)], "zero_objects"),
        ("index.py", [*common, "--objects", str(objects_path)], "zero_cards"),
        ("query.py", ["--index", str(tmp_path), "paired"], "zero_index_documents"),
    ]
    for file, args, failure in cases:
        result = subprocess.run([sys.executable, "-B", str(HERE / file), *args],
                                capture_output=True, text=True, timeout=10)
        assert result.returncode == 2
        assert result.stderr.strip() == failure


def test_reviewed_negative_suggestions_are_exact_and_never_duplicate_or_erase_items():
    from itertools import combinations
    from knowledge import EXCLUDED

    assert ("off-label-analysis", "The article does not analyze off-label use.") in EXCLUDED
    assert ("research-grant-development", "The article does not discuss grant development.") in EXCLUDED
    assert ("comprehensive-drug-evaluation", "The article evaluates eHealth tools, not drugs.") in EXCLUDED
    positive = "Explains when pooling is and is not applicable."
    row = records(FIXTURE)[0]
    baseline = list(objects([row], {}))
    assert len(baseline) == 4
    for slug, why in EXCLUDED:
        row["card"]["tools"] = [{"tool": slug, "why": why}]
        for obj in objects([row], {}):
            assert obj["suggested_tools"] == {} and obj["evidence"][0]["suggested_tools"] == []
    for size in range(4):
        for subset in combinations(TOOLS[:3], size):
            tools = [dict(tool=slug, why=positive) for slug in sorted(subset)]
            row["card"]["tools"] = tools
            result = list(objects([row], {}))
            assert [o["id"] for o in result] == [o["id"] for o in baseline]
            for obj in result:
                assert "tool" not in obj and obj["suggested_tools"] == dict.fromkeys(subset, 1)
                assert obj["evidence"][0]["suggested_tools"] == tools


def test_mixed_background_problem_support_and_suggestions_exclude_only_background(tmp_path):
    rows = records(FIXTURE)[:12]
    for i, row in enumerate(rows):
        row["family"] = str(i)
        row["card"].update(design="meta-analysis", topics=["blood pressure"],
                           methods=[], pitfalls=[], limitations=[])
        row["card"]["openProblems"][0]["statement"] = "Unresolved question"
    for n in range(len(rows) + 1):
        for i, row in enumerate(rows):
            row["card"]["openProblems"][0]["background"] = i < n
            row["card"]["tools"] = [dict(tool=META if i < n else "peer-review", why="Review")]
        obj, = objects(rows, {})
        assert obj["support"] == 12
        path = tmp_path / "objects.jsonl"
        replace_lines(path, [obj])
        atlas(path, tmp_path)
        assert strict_json((tmp_path / "atlas/meta-analysis.json").read_bytes())["problem"] == []
        visible = strict_json((tmp_path / "atlas/peer-review.json").read_bytes())["problem"]
        if n < len(rows):
            problem, = visible
            assert problem["support"] == len(rows) - n
            assert problem["suggested_tools"] == {"peer-review": len(rows) - n}
            assert all(not e["background"] for e in problem["evidence"])
        else:
            assert visible == []
