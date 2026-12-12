"""Property tests for the peer-review engine's round-2 fixes (W4-1 … W4-8, D4-6).

Every test names the finding it guards. The model client is a fake; nothing here
touches a network.
"""

import asyncio
import json
import random
from pathlib import Path
from types import SimpleNamespace

import pytest
from hypothesis import example, given, settings, strategies as st

import evimed_runner
from src.agents.meta_reviewer import MetaReviewerAgent
from src.agents.methodology_reviewer import MethodologyReviewerAgent
from src.agents.narrative_generator import NarrativeReportGenerator
from src.agents.rubric_selector import (
    AVAILABLE_RUBRICS,
    MAX_SPECIALTY_RUBRICS,
    RubricSelectorAgent,
    split_requested,
)
from src.agents.statistical_reviewer import StatisticalDeepReviewAgent
from src.schemas.cognitive_review import CognitiveReviewResult
from src.schemas.document_ir import DocumentIR, StudyProfile
from src.schemas.meta_review import ConsolidatedIssue, MetaReviewResult, MultiRubricReviewResult, NarrativeReport
from src.schemas.rubric import (
    BlockReviewResult,
    ItemStatus,
    RubricBlock,
    RubricItem,
    RubricItemOutputSchema,
    SeverityLevel,
    VerdictType,
)
from src.services import finding_accounting as accounting
from src.services import quote_verification as qv
from src.services.document_parser import DocumentParser, NoManuscriptText

SETTINGS = settings(max_examples=200, deadline=None)
ASYNC_SETTINGS = settings(max_examples=60, deadline=None)

# Words the retired keyword filter treated as proof that a finding was a hallucination.
TRIGGER_WORDS = ["pubmed", "embase", "independent", "population", "context", "inclusion", "纳入",
                 "p = 0.01", "7.", "conflict of interest", "abstract", "and", "or"]


def _item(item_id, verdict="FAIL", *, status=ItemStatus.COMPLETED, quotes=(), missing="缺少说明", fix="补充说明"):
    return RubricItemOutputSchema(
        item_id=item_id, status=status, verdict=VerdictType[verdict], score=0, confidence=0.8,
        severity=SeverityLevel.MAJOR, evidence_quote=list(quotes), missing_detail=missing,
        actionable_fix=fix, confidence_score=0.8,
    )


def _results(items, rubric="prisma_scr"):
    return {rubric: [BlockReviewResult(block_id=f"{rubric}_block", block_name=rubric, checklist_name="PRISMA-ScR",
                                       results=list(items))]}


def _document(text="Methods. We searched PubMed and Embase."):
    document = DocumentIR(title="A scoping review", fulltext=text)
    return document


class _Model:
    """Returns the meta stage's JSON for whatever the test configured."""

    def __init__(self, payload):
        self.payload = payload
        self.calls = []

    async def call_with_json_response(self, **kwargs):
        self.calls.append(kwargs)
        return {"parsed_json": self.payload}


def _cognitive():
    return CognitiveReviewResult(
        novelty_score=6, contribution_score=6, fit_score=6, clarity_score=6, fatal_flaws=[], key_strengths=[],
        key_weaknesses=[], confidence=0.5,
    )


def _synthesize(payload, results, text="Methods. We searched PubMed and Embase."):
    agent = MetaReviewerAgent(_Model(payload))
    return asyncio.run(agent.synthesize_multi_rubric_results(
        document_ir=_document(text), multi_rubric_results=results, cognitive_result=_cognitive(),
        study_profile=StudyProfile(study_types=["Scoping Review"]),
    ))


def _verified(item_id, severity="major"):
    return {"issue_type": "x", "title": f"issue {item_id}", "description": "d" * 40, "severity": severity,
            "source_rubrics": ["prisma_scr"], "source_items": [item_id], "evidence_quotes": [],
            "standard_reference": "PRISMA-ScR", "location_in_paper": ""}


# ------------------------------------------------------------------ W4-1

def test_W4_1_the_keyword_filter_and_its_tables_are_gone():
    source = Path("src/agents/meta_reviewer.py").read_text(encoding="utf-8")
    assert not hasattr(MetaReviewerAgent, "_hard_filter_hallucinations")
    for retired in ("ITEM_ID_EXISTENCE_RULES", "_hard_filter", "硬性过滤"):
        assert retired not in source


@SETTINGS
@given(
    words=st.lists(st.sampled_from(TRIGGER_WORDS), max_size=12),
    item_ids=st.lists(st.sampled_from(["PRISMA_SCR_4", "PRISMA_SCR_6", "PRISMA_SCR_8", "PRISMA_SCR_9",
                                       "PRISMA_SCR_10", "PRISMA_SCR_14", "PRISMA_SCR_17"]),
                      min_size=1, max_size=7, unique=True),
    verdicts=st.lists(st.sampled_from(["FAIL", "PARTIAL"]), min_size=7, max_size=7),
)
@example(words=["pubmed", "independent", "population"], item_ids=["PRISMA_SCR_4", "PRISMA_SCR_8", "PRISMA_SCR_9"],
         verdicts=["FAIL", "FAIL", "FAIL", "FAIL", "FAIL", "FAIL", "FAIL"])
def test_W4_1_no_finding_the_model_keeps_is_dropped_whatever_the_manuscript_says(words, item_ids, verdicts):
    """The manuscript's wording (the word 'pubmed' anywhere, 'independent' in 'independent variable')
    cancelled FAIL findings. Now every finding the review model reports is reported."""
    items = [_item(i, verdicts[n]) for n, i in enumerate(item_ids)]
    payload = {"verified_issues": [_verified(i) for i in item_ids], "hallucination_rejected": [],
               "recommendation": "major_revision"}
    result = _synthesize(payload, _results(items), text=" ".join(words) + " Methods.")
    reported = result.fatal_issues + result.major_issues + result.minor_issues
    assert len(reported) == len(item_ids)
    assert {i for issue in reported for i in issue.source_items} == set(item_ids)
    assert result.findings_accounting["carried_over"] == 0


# ------------------------------------------------------------------ accounting (nothing disappears)

@SETTINGS
@given(
    n=st.integers(0, 12),
    seed=st.integers(0, 10_000),
)
@example(n=0, seed=0)
def test_W4_1_every_candidate_is_reported_or_withdrawn_with_a_reason(n, seed):
    rng = random.Random(seed)
    ids = [f"CONSORT_{k}" for k in range(n)]
    items = [_item(i, rng.choice(["FAIL", "PARTIAL", "UNCERTAIN"])) for i in ids]
    items += [_item("CONSORT_PASS", "PASS"), _item("CONSORT_BROKEN", "UNCERTAIN", status=ItemStatus.EXECUTION_FAILED)]
    reported_ids = [i for i in ids if rng.random() < 0.4]
    withdrawn_ok = [i for i in ids if i not in reported_ids and rng.random() < 0.5]
    withdrawn_no_reason = [i for i in ids if i not in reported_ids and i not in withdrawn_ok and rng.random() < 0.5]
    payload = {
        "verified_issues": [_verified(i.lower().replace("_", "-")) for i in reported_ids],  # id written differently
        "hallucination_rejected": (
            [{"original_claim": "c", "source_items": [i], "rejection_reason": "原文已有", "manuscript_quote": "q"}
             for i in withdrawn_ok]
            + [{"original_claim": "c", "source_items": [i], "rejection_reason": ""} for i in withdrawn_no_reason]
        ),
    }
    result = _synthesize(payload, _results(items, "consort_2025"))
    acc = result.findings_accounting
    assert acc["candidates"] == n
    assert acc["unevaluated"] == 1                      # the failed call is counted, not a finding
    assert acc["reported"] + acc["withdrawn"] == acc["candidates"]
    assert acc["withdrawn"] == len(withdrawn_ok)        # a withdrawal needs a stated reason
    covered = {accounting.normalise_item_id(i) for issue in
               result.fatal_issues + result.major_issues + result.minor_issues for i in issue.source_items}
    withdrawn = {accounting.normalise_item_id(i) for i in withdrawn_ok}
    assert covered | withdrawn >= {accounting.normalise_item_id(i) for i in ids}
    assert acc["carried_over"] == n - len(reported_ids) - len(withdrawn_ok)


def test_W4_8_a_carried_over_finding_invents_no_location_and_no_confidence():
    item = _item("CONSORT_7", "PARTIAL")
    item.confidence = 0.31
    result = _synthesize({"verified_issues": []}, _results([item], "consort_2025"))
    carried = result.minor_issues[0]
    assert carried.location_in_paper == ""
    assert carried.confidence == pytest.approx(0.31)
    assert "相关章节" not in Path("src/services/finding_accounting.py").read_text(encoding="utf-8")


# ------------------------------------------------------------------ quote labels

_PROSE = st.text(alphabet="abcdefghij klmnop,.", min_size=40, max_size=400)


@SETTINGS
@given(manuscript=_PROSE, data=st.data())
def test_W4_1_each_finding_is_labelled_located_only_if_a_quote_occurs_in_the_manuscript(manuscript, data):
    haystack = qv.normalise(manuscript)
    issues = []
    for k in range(data.draw(st.integers(1, 6))):
        quotes = []
        for _ in range(data.draw(st.integers(0, 3))):
            if len(haystack) >= 12 and data.draw(st.booleans()):
                start = data.draw(st.integers(0, len(haystack) - 12))
                quotes.append(haystack[start:start + data.draw(st.integers(10, min(60, len(haystack) - start)))])
            else:
                quotes.append("#" + data.draw(st.text(alphabet="XYZ0123456789", min_size=10, max_size=30)))
        issues.append(ConsolidatedIssue(title=f"t{k}", description="d", severity=data.draw(
            st.sampled_from(["fatal", "major", "minor"])), evidence_quotes=quotes))
    meta = MetaReviewResult(
        fatal_issues=[i for i in issues if i.severity == "fatal"],
        major_issues=[i for i in issues if i.severity == "major"],
        minor_issues=[i for i in issues if i.severity == "minor"],
    )
    before = len(issues)
    qv.verify_meta_review(meta, manuscript)
    after = meta.fatal_issues + meta.major_issues + meta.minor_issues
    assert len(after) == before                          # nothing is dropped
    for issue in after:
        assert issue.location_status in {"located", "not_located"}
        if issue.location_status == "located":
            assert any(qv.normalise(q) in haystack or qv.locate_quote(q, haystack)["located"]
                       for q in issue.evidence_quotes)
        else:
            assert not any(qv.locate_quote(q, haystack)["located"] for q in issue.evidence_quotes)


@SETTINGS
@given(seed=st.integers(0, 10_000))
def test_W4_1_withdrawals_are_labelled_by_whether_their_passage_exists(seed):
    manuscript = "Two reviewers screened every record independently and resolved disagreements by discussion."
    rng = random.Random(seed)
    entries = []
    for _ in range(rng.randint(0, 6)):
        quote = rng.choice([
            "Two reviewers screened every record independently",
            "A passage that the manuscript never contained at all",
            "",
        ])
        entries.append({"original_claim": "c", "source_items": ["X"], "rejection_reason": "r", "manuscript_quote": quote})
    meta = MetaReviewResult(hallucination_rejected=entries)
    summary = qv.verify_meta_review(meta, manuscript)["withdrawals"]
    assert summary["withdrawn"] == len(entries)         # every withdrawal stays counted
    assert summary["quote_found"] + summary["quote_not_found"] + summary["no_quote"] == len(entries)
    for entry in meta.hallucination_rejected:
        expected = ("no_quote" if not entry["manuscript_quote"]
                    else "found" if entry["manuscript_quote"].startswith("Two") else "not_found")
        assert entry["quote_found"] == expected


# ------------------------------------------------------------------ W4-3 recommendation

@SETTINGS
@given(recommendation=st.one_of(st.none(), st.just(""), st.just("  "), st.sampled_from(
    ["accept", "minor_revision", "major_revision", "reject"])))
@example(recommendation=None)
def test_W4_3_no_recommendation_is_invented_when_the_model_gives_none(recommendation):
    payload = {"verified_issues": [], "recommendation": recommendation}
    result = _synthesize(payload, _results([_item("A_1", "PASS")]))
    if recommendation and recommendation.strip():
        assert result.recommendation == recommendation
    else:
        assert result.recommendation is None
    assert MetaReviewResult().recommendation is None
    assert CognitiveReviewResult(novelty_score=1, contribution_score=1, fit_score=1, clarity_score=1,
                                 confidence=0).overall_recommendation == ""


def test_W4_3_no_canned_recommendation_text_survives_in_the_narrative_generator():
    source = Path("src/agents/narrative_generator.py").read_text(encoding="utf-8")
    assert "建议进行大修后重新评审" not in source
    assert "发表潜力与期刊适配性" not in source


class _FailsOnceModel:
    async def call_with_retry(self, **_):
        raise RuntimeError("down")


def test_W4_3_a_failed_recommendation_call_writes_nothing():
    generator = NarrativeReportGenerator(_FailsOnceModel())
    text = asyncio.run(generator._generate_recommendation("e", "i", SimpleNamespace(), SimpleNamespace()))
    assert text == ""


def test_W4_3_a_report_without_a_recommendation_says_so_and_still_succeeds(tmp_path):
    result = MultiRubricReviewResult(
        document_title="T", rubric_results={}, rubrics_used=["universal_rubric"], processing_time=1.0,
        meta_review=MetaReviewResult(overall_assessment="ok", confidence=0.5),
        narrative_report=NarrativeReport(title="T", overall_evaluation="总体评价" * 12, critical_issues_narrative="x"),
    )
    assert evimed_runner._placeholder_reason(result) == ""
    assert "不附默认结论" in evimed_runner._report_markdown(result)


# ------------------------------------------------------------------ W4-2a / D4-6 / W4-7 selection

class _SelectorModel:
    def __init__(self, payload=None, error=None):
        self.payload, self.error, self.messages = payload, error, []

    async def call_with_json_response(self, **kwargs):
        self.messages.append(kwargs["messages"])
        if self.error:
            raise self.error
        return {"parsed_json": self.payload}


def _select(model, **kwargs):
    agent = RubricSelectorAgent(model)
    return asyncio.run(agent.select(
        document_ir=_document(), study_profile=StudyProfile(study_types=["Cohort Study"]), **kwargs))


@SETTINGS
@given(requested=st.lists(st.sampled_from(sorted(AVAILABLE_RUBRICS)), min_size=1, max_size=6, unique=True))
@example(requested=["consort_2025"])
def test_W4_2a_a_requested_checklist_is_honoured_before_the_model_is_asked(requested):
    model = _SelectorModel(error=AssertionError("the selector must not be called"))
    selection = _select(model, requested=requested, article_type="rct")
    expected = ["universal_rubric"] + [r for r in requested if r != "universal_rubric"]
    assert selection.rubrics == expected
    assert selection.status == "requested"
    assert model.messages == []


@SETTINGS
@given(junk=st.lists(st.text(alphabet="qwxz_ 0123", min_size=1, max_size=12).filter(lambda t: t.strip()),
                     min_size=1, max_size=4))
def test_W4_2a_an_unknown_requested_checklist_is_reported_not_silently_ignored(junk):
    known, rejected = split_requested(junk + ["strobe"])
    assert known == ["strobe"]
    assert len(rejected) == len(junk)
    assert all(row["reason"] for row in rejected)


@SETTINGS
@given(error=st.sampled_from([RuntimeError("timeout"), ValueError("bad json"), KeyError("x")]))
@example(error=RuntimeError("timeout"))
def test_W4_2a_a_selector_failure_is_degraded_not_ok(error):
    selection = _select(_SelectorModel(error=error))
    assert selection.rubrics == ["universal_rubric"]
    assert selection.status == "degraded"
    assert "selector failed" in selection.reason


@SETTINGS
@given(chosen=st.lists(st.sampled_from(sorted(AVAILABLE_RUBRICS)), min_size=1, max_size=12),
       article_type=st.sampled_from(["observational-cohort", "case-report", "", "other"]))
def test_W4_7_the_model_may_pick_up_to_three_specialty_checklists_and_the_declared_type_reaches_it(chosen, article_type):
    model = _SelectorModel({"selected": chosen, "reasoning": "r", "design_note": None})
    selection = _select(model, article_type=article_type)
    specialty = [r for r in selection.rubrics if r != "universal_rubric"]
    assert selection.rubrics[0] == "universal_rubric"
    assert len(specialty) <= MAX_SPECIALTY_RUBRICS
    assert len(set(selection.rubrics)) == len(selection.rubrics)
    prompt = model.messages[0][1]["content"]
    assert (article_type or "（未声明）") in prompt
    wanted = [r for r in dict.fromkeys(chosen) if r != "universal_rubric"][:MAX_SPECIALTY_RUBRICS]
    assert specialty == wanted


def test_W4_7_the_three_orphan_checklists_are_reachable():
    for name in ("cobidas_mri", "miame_minseqe", "miflowcyt"):
        assert name in AVAILABLE_RUBRICS
        assert (Path("src/rubrics") / f"{name}.yaml").is_file()
    on_disk = {p.stem for p in Path("src/rubrics").glob("*.yaml")}
    assert on_disk == set(AVAILABLE_RUBRICS)            # no shipped checklist is unreachable


# ------------------------------------------------------------------ W4-2a the checklist reaches the reviewer whole

class _Capture:
    def __init__(self):
        self.messages = []

    async def call_with_json_response(self, **kwargs):
        self.messages.append(kwargs["messages"])
        return {"parsed_json": {"verdict": "FAIL", "confidence": 0.7, "severity": "MAJOR",
                                "missing_detail": "m", "actionable_fix": "f"}}


@SETTINGS
@given(name=st.sampled_from(["CONSORT 2025", "STROBE", "ARRIVE 2.0", "STARD", "CARE", "COREQ"]),
       language=st.sampled_from(["zh", "en"]))
@example(name="CONSORT 2025", language="zh")
def test_W4_2a_a_non_prisma_item_is_judged_by_its_own_checklist_text_not_a_review_template(name, language):
    capture = _Capture()
    agent = MethodologyReviewerAgent.__new__(MethodologyReviewerAgent)
    agent.llm = capture
    agent._consort_passes = {}
    agent._get_evidence_context = lambda *a: ("some text", "full_text", "full_text_scan")
    agent.evidence_retriever = SimpleNamespace(retrieve=lambda **kw: ([], {}))
    item = RubricItem(item_id="X_1", checklist_name=name, item_number="1", question="Was X reported?",
                      evaluation_criteria="Exact criterion text", evidence_location_hint="methods")
    asyncio.run(agent._evaluate_item(item, _document(), None, language, name))
    system, user = capture.messages[0][0]["content"], capture.messages[0][1]["content"]
    assert name in user and "Exact criterion text" in user       # the whole item reaches the model
    for template in ("范围综述中常见的真实缺陷", "叙述性综述/文献综述中常见的真实缺陷", "Item 14", "MeSH terms"):
        assert template not in system
    assert ("Chinese" in system) == (language == "zh")
    assert ("English" in system) == (language == "en")


# ------------------------------------------------------------------ B10 concurrency keeps the checklist order

@ASYNC_SETTINGS
@given(delays=st.lists(st.floats(0, 0.004), min_size=1, max_size=15), fail=st.sets(st.integers(0, 14), max_size=4))
@example(delays=[0.004, 0.0, 0.002], fail=set())
def test_B10_items_run_together_but_results_keep_the_checklist_order(delays, fail):
    items = [RubricItem(item_id=f"R_{k}", checklist_name="R", item_number=str(k), question="q",
                        evaluation_criteria="c", evidence_location_hint="methods") for k in range(len(delays))]
    agent = MethodologyReviewerAgent.__new__(MethodologyReviewerAgent)
    started, finished = [], []

    async def prepare(*_a):
        return {}

    async def evaluate(item, *_a, **_k):
        k = int(item.item_number)
        started.append(k)
        await asyncio.sleep(delays[k])
        finished.append(k)
        if k in fail:
            raise RuntimeError("model call failed")
        return _item(item.item_id, "PASS")

    agent._prepare_consort = prepare
    agent._evaluate_item = evaluate
    block = RubricBlock(block_id="b", block_name="R", items=items)

    async def go():
        return await agent.review_block(block, _document(), None, "zh")

    first = asyncio.run(go())
    started_first = list(started)
    started.clear()
    second = asyncio.run(go())
    assert [r.item_id for r in first.results] == [i.item_id for i in items]
    assert [r.item_id for r in first.results] == [r.item_id for r in second.results]
    failed = {r.item_id for r in first.results if r.status == ItemStatus.EXECUTION_FAILED}
    assert failed == {f"R_{k}" for k in fail if k < len(items)}
    assert len(first.error_log) == len(failed)
    assert sorted(started_first) == list(range(len(items)))       # every item was attempted
    if len(items) > 2:
        assert started_first[:3] == [0, 1, 2]                      # all started before the first finished


# ------------------------------------------------------------------ W4-4a parsing coverage / no_input

@SETTINGS
@given(text=st.text(max_size=140))
def test_no_input_a_manuscript_with_no_readable_text_is_a_named_outcome(text, tmp_path_factory):
    path = tmp_path_factory.mktemp("m") / "m.txt"
    path.write_text(text, encoding="utf-8")
    if len(text.strip()) < 100:
        with pytest.raises(NoManuscriptText) as caught:
            DocumentParser(use_marker=False).parse(str(path))
        assert "empty or too short" in caught.value.detail
    else:
        parsed, meta = DocumentParser(use_marker=False).parse(str(path))
        assert parsed.strip()


@ASYNC_SETTINGS
@given(pages=st.integers(1, 6))
@example(pages=3)
def test_W4_4a_pages_without_a_text_layer_are_counted_and_the_run_ends_as_no_input(pages, tmp_path_factory):
    from pypdf import PdfWriter

    root = tmp_path_factory.mktemp("scan")
    writer = PdfWriter()
    for _ in range(pages):
        writer.add_blank_page(width=200, height=200)
    pdf = root / "scan.pdf"
    with open(pdf, "wb") as handle:
        writer.write(handle)
    with pytest.raises(NoManuscriptText) as caught:
        DocumentParser(use_marker=False).parse(str(pdf))
    assert caught.value.pages_total == pages and caught.value.pages_without_text == pages
    import os
    os.environ["DEEPSEEK_API_KEY"] = "test-key-not-used"
    try:
        outcome = asyncio.run(evimed_runner._review({"manuscript": str(pdf)}, root))
    finally:
        del os.environ["DEEPSEEK_API_KEY"]
    assert outcome["status"] == "no_input" and outcome["error"].startswith("no_input:")
    assert outcome["pagesWithoutText"] == pages and outcome["howToSupply"]


def test_no_input_a_request_without_a_manuscript_is_named_not_a_crash(tmp_path):
    outcome = asyncio.run(evimed_runner._review({}, tmp_path))
    assert outcome["status"] == "no_input" and outcome["missing"] == "manuscript"
    request = tmp_path / "r.json"
    request.write_text("{}", encoding="utf-8")
    assert evimed_runner.run(request, tmp_path / "out") == 1
    written = json.loads((tmp_path / "out" / "result.json").read_text(encoding="utf-8"))
    assert written["status"] == "no_input"


@SETTINGS
@given(blank=st.lists(st.integers(1, 40), unique=True, max_size=40), pages=st.integers(1, 40))
def test_W4_4a_the_ledger_names_pages_that_were_not_read(blank, pages):
    blank = [n for n in blank if n <= pages]
    entry = evimed_runner._document_parse_entry(
        {"parse_method": "pypdf", "page_count": pages, "pages_without_text": blank, "tables_found": 0})
    assert (entry["status"] == "degraded") == bool(blank)
    if blank:
        assert f"{len(blank)} of {pages} pages" in entry["reason"]


# ------------------------------------------------------------------ W4-5 statistical pass reads everything

class _StatModel:
    def __init__(self, fail_on=()):
        self.fail_on, self.seen, self.calls = set(fail_on), [], 0

    async def call_with_json_response(self, **kwargs):
        index = self.calls
        self.calls += 1
        self.seen.append(kwargs["messages"][1]["content"])
        if index in self.fail_on:
            raise RuntimeError("down")
        return {"parsed_json": {"statistical_issues": []}}


def _document_with(methods, results):
    document = DocumentIR(title="t")
    document.methods.full_text.text = list(methods)
    document.results.full_text.text = list(results)
    return document


@SETTINGS
@given(methods=st.lists(st.text("abcdefghij .", min_size=1, max_size=9000), max_size=5),
       results=st.lists(st.text("abcdefghij .", min_size=1, max_size=9000), max_size=5))
@example(methods=["m" * 20000], results=["r" * 7000])
def test_W4_5_all_of_methods_and_results_is_read_and_the_amount_is_recorded(methods, results):
    methods = [m for m in methods if m.strip()]
    results = [r for r in results if r.strip()]
    model = _StatModel()
    agent = StatisticalDeepReviewAgent(model)
    asyncio.run(agent.review(_document_with(methods, results)))
    total = sum(map(len, methods)) + sum(map(len, results))
    cov = agent.last_coverage
    assert cov["chars_total"] == total
    if total == 0:
        assert cov["status"] == "skipped" and model.calls == 0
    else:
        assert cov["chars_read"] == total and cov["status"] == "ok"
        # every character of the sections is in some request
        assert all(len(call) < agent.CHUNK_CHARS + 2500 for call in model.seen)


@SETTINGS
@given(parts=st.lists(st.integers(1, 20000), min_size=1, max_size=4), failed=st.integers(0, 3))
def test_W4_5_a_failed_passage_is_recorded_not_hidden(parts, failed):
    model = _StatModel(fail_on={failed})
    agent = StatisticalDeepReviewAgent(model)
    asyncio.run(agent.review(_document_with(["x" * n for n in parts], [])))
    cov = agent.last_coverage
    if failed < cov["chunks"]:
        assert cov["status"] == "degraded" and cov["chunks_failed"] == 1
        assert cov["chars_read"] < cov["chars_total"]
    else:
        assert cov["status"] == "ok"


# ------------------------------------------------------------------ W4-6 language

@SETTINGS
@given(language=st.sampled_from(["zh", "en", "EN", "en-US", "zh-CN", ""]))
@example(language="en")
def test_W4_6_the_output_language_reaches_the_engine_and_the_report_headings(language, tmp_path_factory):
    root = tmp_path_factory.mktemp("lang")
    seen = {}
    result = MultiRubricReviewResult(
        document_title="T", rubric_results={}, rubrics_used=["universal_rubric"], processing_time=1.0,
        language="en" if language.lower().startswith("en") else "zh",
        meta_review=MetaReviewResult(confidence=0.5),
        narrative_report=NarrativeReport(title="T", overall_evaluation="x" * 40, critical_issues_narrative="y",
                                         recommendation_narrative="z"),
    )

    class Orchestrator:
        def __init__(self, language="zh"):
            seen["init"] = language

        async def review_manuscript(self, path, **kwargs):
            seen.update(kwargs)
            return result

    import src.main_v2 as main_v2
    original = main_v2.ReviewOrchestratorV2
    main_v2.ReviewOrchestratorV2 = Orchestrator
    try:
        manuscript = root / "m.txt"
        manuscript.write_text("manuscript", encoding="utf-8")
        payload = asyncio.run(evimed_runner._review(
            {"manuscript": str(manuscript), "outputLanguage": language, "articleType": "observational-cohort",
             "rubrics": ["strobe"]}, root))
    finally:
        main_v2.ReviewOrchestratorV2 = original
    want = "en" if language.lower().startswith("en") else "zh"
    assert seen["language"] == want and seen["init"] == want
    assert seen["article_type"] == "observational-cohort" and seen["rubrics"] == ["strobe"]
    report = (root / "peer-review-report.md").read_text(encoding="utf-8")
    assert ("## Overall evaluation" in report) == (want == "en")
    assert ("## 总体评价" in report) == (want == "zh")
    assert payload["outputLanguage"] == want and payload["declaredArticleType"] == "observational-cohort"


# ------------------------------------------------------------------ report invariants

def _meta_with(issues):
    return MetaReviewResult(
        fatal_issues=[i for i in issues if i.severity == "fatal"],
        major_issues=[i for i in issues if i.severity == "major"],
        minor_issues=[i for i in issues if i.severity == "minor"],
    )


@SETTINGS
@given(manuscript=_PROSE, data=st.data(), language=st.sampled_from(["zh", "en"]))
def test_report_findings_counts_equal_the_items_and_each_has_a_quote_or_is_not_located(manuscript, data, language):
    haystack = qv.normalise(manuscript)
    issues = []
    for k in range(data.draw(st.integers(0, 8))):
        use_real = len(haystack) >= 20 and data.draw(st.booleans())
        quote = haystack[3:20] if use_real else "#absent" + str(k) * 5
        issues.append(ConsolidatedIssue(title=f"finding {k}", description="d", severity=data.draw(
            st.sampled_from(["fatal", "major", "minor"])), evidence_quotes=[quote], location_in_paper="methods"))
    meta = _meta_with(issues)
    qv.verify_meta_review(meta, manuscript)
    result = SimpleNamespace(meta_review=meta, language=language, review_notes={}, rubric_results={},
                             document_title="T", narrative_report=SimpleNamespace(
                                 title="T", overall_evaluation="o" * 40, key_strengths_narrative="",
                                 minor_suggestions_narrative="", critical_issues_narrative="c",
                                 recommendation_narrative="r"))
    section = evimed_runner._findings_section(result)
    total = len(meta.fatal_issues + meta.major_issues + meta.minor_issues)
    if total == 0:
        assert section == ""
        return
    assert f"({total})" in section.splitlines()[0]
    listed = [line for line in section.splitlines() if line[:1].isdigit()]
    assert len(listed) == total
    for issue in meta.fatal_issues + meta.major_issues + meta.minor_issues:
        if issue.location_status == "located":
            assert f"“{issue.evidence_quotes[0]}”" in section
    assert section.count("not located" if language == "en" else "未定位") == sum(
        1 for i in meta.fatal_issues + meta.major_issues + meta.minor_issues if i.location_status != "located")


@SETTINGS
@given(seed=st.integers(0, 1000))
def test_same_input_same_structured_output(seed):
    rng = random.Random(seed)
    ids = [f"S_{k}" for k in range(rng.randint(0, 6))]
    items = [_item(i, rng.choice(["FAIL", "PARTIAL"])) for i in ids]
    payload = {"verified_issues": [_verified(i) for i in ids if rng.random() < 0.5]}
    first = _synthesize(payload, _results(items)).model_dump(mode="json")
    second = _synthesize(payload, _results(items)).model_dump(mode="json")
    assert first == second


@SETTINGS
@given(count=st.integers(0, 60))
def test_W4_1_the_narrative_prompt_carries_every_finding_not_the_first_7000_characters(count):
    generator = NarrativeReportGenerator(_Model({}))
    issues = [ConsolidatedIssue(title=f"unique-title-{k}", description="d" * 400, severity="minor") for k in range(count)]
    meta = MetaReviewResult(minor_issues=issues)
    prompt = generator._build_prompt(_document(), meta, _cognitive(), issues)
    for k in range(count):
        assert f"unique-title-{k}\n" in prompt
    assert not hasattr(NarrativeReportGenerator, "_verify_issues_with_llm")


# ------------------------------------------------------------------ empty sets are explicit

def test_no_input_zero_selected_checklists_is_an_error_not_an_empty_review():
    from src.orchestrators.multi_rubric_orchestrator import MultiRubricOrchestrator

    orchestrator = MultiRubricOrchestrator(llm_gateway=None)
    for selection in (None, [], ["", ""][:0]):
        with pytest.raises(ValueError, match="no checklist"):
            asyncio.run(orchestrator.review_with_multiple_rubrics(_document(), None, selection))


@ASYNC_SETTINGS
@given(names=st.lists(st.sampled_from(sorted(AVAILABLE_RUBRICS)), min_size=1, max_size=5, unique=True),
       failing=st.sets(st.integers(0, 4), max_size=5))
def test_W4_2a_a_checklist_that_fails_is_returned_with_its_reason_and_the_rest_keep_their_order(names, failing):
    from src.orchestrators.multi_rubric_orchestrator import MultiRubricOrchestrator

    orchestrator = MultiRubricOrchestrator(llm_gateway=None)

    async def one(document, name):
        if names.index(name) in failing:
            raise RuntimeError(f"{name} blew up")
        await asyncio.sleep(0.001 * (len(names) - names.index(name)))      # later checklists finish first
        return [BlockReviewResult(block_id=name, block_name=name, results=[])]

    orchestrator._review_with_single_rubric = one
    results, failures = asyncio.run(orchestrator.review_with_multiple_rubrics(_document(), None, names))
    expected_failed = [n for i, n in enumerate(names) if i in failing]
    assert list(failures) == expected_failed and all("blew up" in reason for reason in failures.values())
    assert list(results) == [n for n in names if n not in expected_failed]     # selection order, not completion order
