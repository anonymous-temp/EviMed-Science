"""MR-P1: the report path asks the model only for what a reader can receive.

Before this change a job spent 20-28 model calls on the paper (a normal run: 24-25) and the
text of all but the introduction was thrown away: methods, results, discussion, limitations,
conclusion, abstract, the two statements and both tables were overwritten by the builders
that ``mr_agent/verdict.py`` feeds, and the number pass revised sections that were then
overwritten again. Each section now has one source: code builds it from the results, or the
model writes it (the introduction only).

``tests/fixtures/mr_p1_report_path_before.json`` was produced by this tree's
``tests/mr_report_cases.py`` run against the generator as it was at commit 006981726
(before this change): the hashes of what a reader receives on seeds 0-99 and the number of
model calls the old path made. The tests below run the new path on the same seeds.
"""
from __future__ import annotations

import ast
import inspect
import json
from pathlib import Path

from unittest import mock

import pytest
from hypothesis import example, given, settings, strategies as st

import mr_report_cases as cases
from mr_agent.paper.generator import PaperGenerator

ROOT = Path(__file__).resolve().parents[1]
BEFORE = json.loads((Path(__file__).parent / "fixtures" / "mr_p1_report_path_before.json").read_text(encoding="utf-8"))

#: Every call that can still change what a reader receives, and only the introduction.
KEPT_CALLS = {"introduction", "coherence_review", "revise:introduction", "strobe_check", "strobe_fix:introduction"}
BUILT_SECTIONS = ("abstract", "methods", "results", "discussion", "limitations", "conclusion",
                  "data_availability", "ethics_statement", "table1", "table2")


def _markers(text: str) -> set[str]:
    return set(cases.MARK.findall(text))


# ------------------------------------------------------------------ nothing a reader receives changes


@pytest.mark.parametrize("row", BEFORE, ids=[f"seed{row['seed']}" for row in BEFORE])
def test_MR_P1_the_paper_the_report_and_the_labels_are_byte_identical_to_the_old_path(row):
    now = cases.digest(cases.run(row["seed"]))
    for key in ("paper", "assembled", "markdown", "notices", "strobe"):
        assert now[key] == row[key], (row["seed"], key)
    assert now["calls"] < row["calls"]


def test_MR_P1_the_pinned_calls_per_job_before_and_after():
    before = [row["calls"] for row in BEFORE]
    after = [cases.digest(cases.run(row["seed"]))["calls"] for row in BEFORE]
    assert min(before) >= 20 and max(after) <= 5
    assert sum(after) / len(after) < 5 < 20 < sum(before) / len(before)


# ------------------------------------------------------------------ no removed call can have written anything


@settings(max_examples=200, deadline=None)
@given(seed=st.integers(0, 10**6), behaviour=st.integers(0, 10**6))
@example(seed=0, behaviour=1)
def test_MR_P1_only_the_introduction_can_carry_text_the_model_wrote(seed, behaviour):
    row = cases.run(seed, behaviour_seed=behaviour)
    assert set(row["calls"]) <= KEPT_CALLS, row["calls"]
    assert len(row["calls"]) <= 5 and row["calls"][0] == "introduction"
    paper = dict(row["paper"])
    for key, text in paper.items():
        if key != "introduction":
            assert not _markers(text), (key, _markers(text))
    assert _markers(paper["introduction"]) <= {"introduction", "revise:introduction", "strobe_fix:introduction"}
    assert not _markers(row["assembled"]) - {"introduction", "revise:introduction", "strobe_fix:introduction"}


@settings(max_examples=100, deadline=None)
@given(seed=st.integers(0, 10**6), one=st.integers(0, 10**6), other=st.integers(0, 10**6))
def test_MR_P1_what_the_model_answers_cannot_change_a_built_section(seed, one, other):
    first = dict(cases.run(seed, behaviour_seed=one)["paper"])
    second = dict(cases.run(seed, behaviour_seed=other)["paper"])
    down = dict(cases.run(seed, down=True)["paper"])
    for key in ("title", *BUILT_SECTIONS, "references"):
        assert first[key] == second[key] == down[key], key


# ------------------------------------------------------------------ the reads see what ships


def test_MR_P1_the_reviews_read_the_sections_that_ship_not_a_draft():
    seen: list[str] = []

    class Recording(cases.MarkingModel):
        def chat(self, messages, **kwargs):
            seen.append(messages[-1]["content"])
            return super().chat(messages, **kwargs)

        def chat_json(self, messages, **kwargs):
            seen.append(messages[-1]["content"])
            return super().chat_json(messages, **kwargs)

    with mock.patch.object(cases, "MarkingModel", Recording):
        row = cases.run(3)
    paper = dict(row["paper"])
    review = next(text for text in seen if "Review this MR paper draft" in text)
    strobe = next(text for text in seen if "Evaluate this MR paper against the STROBE-MR checklist" in text)
    for key in ("methods", "results", "discussion", "conclusion"):
        assert paper[key][:200] in review
        assert paper[key][:200] in strobe


# ------------------------------------------------------------------ the model is down


@settings(max_examples=60, deadline=None)
@given(seed=st.integers(0, 10**6))
@example(seed=0)
def test_MR_P1_a_report_ships_whole_when_the_model_is_unavailable(seed):
    row = cases.run(seed, down=True)
    paper = dict(row["paper"])
    assert row["calls"] == [] and row["strobe"] is None
    assert paper["introduction"].strip(), "the deterministic introduction is the fallback"
    for key in ("title", *BUILT_SECTIONS, "references"):
        assert paper[key].strip(), key
    assert not _markers(row["assembled"])


# ------------------------------------------------------------------ every model call has a consumer

#: (file, function) of every call that sends a prompt to the model, and what reads its answer.
CONSUMED_MODEL_CALLS = {
    ("mr_agent/analysis/pipeline.py", "_translate_single"): "search terms of the GWAS search (slots.exposure / outcome)",
    ("mr_agent/analysis/pipeline.py", "original_selection"): "GWAS ids the analysis runs on",
    ("mr_agent/analysis/pipeline.py", "_interpret_single"): "MRAnalysisResult.interpretation: delivery check, run json, PDF",
    ("mr_agent/tools/umls.py", "get_synonyms_llm"): "search terms of the GWAS search",
    ("mr_agent/paper/sections.py", "_generate_section"): "the introduction",
    ("mr_agent/paper/generator.py", "_llm_chat"): "revise / strobe-fix of the introduction",
    ("mr_agent/paper/generator.py", "_review_coherence"): "which issues the introduction is revised for",
    ("mr_agent/analysis/strobe_mr.py", "_evaluate_items"): "strobe_report (standalone summary) and the introduction's patch",
    ("start.py", "_extract_slots_from_input"): "exposure and outcome of a standalone request",
    ("start.py", "_handle_session"): "the answer to a follow-up question of the standalone chat",
}


def _model_call_sites() -> set[tuple[str, str]]:
    sites: set[tuple[str, str]] = set()
    files = [*(ROOT / "mr_agent").rglob("*.py"), ROOT / "start.py", ROOT / "evimed_runner.py"]
    for path in files:
        tree = ast.parse(path.read_text(encoding="utf-8"))
        stack: list[str] = []

        def visit(node):
            is_function = isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
            if is_function:
                stack.append(node.name)
            if (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
                    and node.func.attr in {"chat", "chat_json", "chat_structured"} and stack
                    and "llm" in ast.unparse(node.func.value).lower().replace("_q_llm", "llm")
                    and path.name != "client.py"):
                sites.add((str(path.relative_to(ROOT)), stack[-1]))
            for child in ast.iter_child_nodes(node):
                visit(child)
            if is_function:
                stack.pop()

        visit(tree)
    return sites


def test_MR_P1_every_call_to_the_model_is_one_whose_answer_something_reads():
    found = _model_call_sites()
    unexpected = found - set(CONSUMED_MODEL_CALLS)
    assert not unexpected, f"a model call nothing is known to read: {sorted(unexpected)}"
    missing = set(CONSUMED_MODEL_CALLS) - found
    assert not missing, f"a listed call no longer exists (update the list): {sorted(missing)}"


def test_MR_P1_a_call_site_names_only_parameters_the_constructor_has():
    """start.py's timeout fallback built the generator with ``on_message=``, a TypeError swallowed by its own except."""
    parameters = set(inspect.signature(PaperGenerator.__init__).parameters)
    for relative in ("start.py", "mr_agent/core/engine.py"):
        tree = ast.parse((ROOT / relative).read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Call) and getattr(node.func, "id", "") == "PaperGenerator":
                assert {keyword.arg for keyword in node.keywords} <= parameters, relative
