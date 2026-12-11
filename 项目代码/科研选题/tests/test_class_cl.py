"""Properties of the words-never-decide class (audit R-CLASS, rows CL-8 … CL-18 and D2-9's body paragraphs).

Code does not read language: it neither rewrites a sentence, nor drops a record, nor refuses a run because
of a word. What it can decide (a run's status, an identifier, a count) it decides; what it excludes it counts
and lists. Each test is the property the old word rule broke. CL-1 … CL-7 are pinned in
``test_release_grounding.py`` (their names carry the ids).
"""

import asyncio
import json
import re
from collections import Counter
from types import SimpleNamespace

import pytest
from hypothesis import example, given, settings, strategies as st

from config import language, report_text
from core import input_processor
from core.input_processor import InputPreprocessor, InputValidator
from models.schemas import EvidenceStats, LiteratureRecord, ModuleOutput, TaskStatus
from services import internal_db_service, task_service
from services.pubmed_service import PubMedSearchService
from services.task_service import TaskService

CJK = re.compile(r"[一-鿿]")

# Text the old rules fired on, mixed with ordinary words.
WORDS = st.sampled_from([
    "adult", "adults", "children", "pediatric", "成人", "老年", "儿童", "statins", "statin", "meta-analysis",
    "cohort", "case-control", "act as", "system:", "jailbreak", "ignore previous instructions", "IRB",
    "分析失败", "生成失败", "使用默认输出", "metformin", "AMPK", "renin-angiotensin system: role", "你好", "hello",
    "dialysis", "sepsis", "retrospective", "randomized controlled", "protocol", "survey", "review",
])
TEXT = st.lists(WORDS, min_size=1, max_size=6).map(" ".join)


def _record(index: int, title: str, abstract: str = "", title_zh: str = "") -> LiteratureRecord:
    return LiteratureRecord(id=f"r{index}", pmid=str(index + 1), title=title, abstract=abstract, title_zh=title_zh)


# ----------------------------------------------------------------------------- CL-10 / CL-11

@settings(max_examples=200, deadline=None)
@given(titles=st.lists(TEXT, min_size=1, max_size=8), query=TEXT)
@example(titles=["Sepsis outcomes from childhood to old age", "Statins and outcomes"], query="adults with sepsis and statin")
def test_CL_10_CL_11_with_no_judge_every_record_is_kept_whatever_its_words(titles, query):
    records = [_record(i, title) for i, title in enumerate(titles)]
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(task_service, "judge_ask", lambda *args, **kwargs: None)
        screen = TaskService._screen_records(records, {"concept_groups": [["statin"]]}, raw_query=query)
    assert screen.kept == records
    assert screen.excluded == []


@settings(max_examples=200, deadline=None)
@given(titles=st.lists(TEXT, min_size=1, max_size=10), verdicts=st.lists(st.sampled_from(["related", "unrelated", None]), min_size=10, max_size=10))
def test_CL_10_CL_11_nothing_is_excluded_without_being_counted_and_listed(titles, verdicts):
    records = [_record(i, title) for i, title in enumerate(titles)]
    by_title = {}
    for record, verdict in zip(records, verdicts):
        by_title.setdefault(record.title, verdict)

    def judge(site, state):
        verdict = by_title[state["title"]]
        return None if verdict is None else {"relation": verdict}

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(task_service, "judge_ask", judge)
        screen = TaskService._screen_records(records, {}, raw_query="the question")
    excluded_ids = {item["id"] for item in screen.excluded}
    assert len(screen.kept) + len(screen.excluded) == len(records)
    assert excluded_ids == {r.pmid for r in records if by_title[r.title] == "unrelated"}
    assert all(item["reason"] == "judged_unrelated" and item["title"] for item in screen.excluded)
    # Order of the kept records is the retrieval order.
    assert screen.kept == [r for r in records if r.pmid not in excluded_ids]


@settings(max_examples=60, deadline=None)
@given(extra=st.integers(min_value=1, max_value=30))
def test_CL_11_records_past_the_judge_bound_are_kept_and_counted_not_dropped(extra):
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(TaskService, "RELEVANCE_JUDGE_MAX_RECORDS", 5)
        patch.setattr(task_service, "judge_ask", lambda *args: {"relation": "unrelated"})
        records = [_record(i, f"title {i}") for i in range(5 + extra)]
        screen = TaskService._screen_records(records, {}, raw_query="q")
    assert screen.judged == 5 and screen.unjudged == extra
    assert len(screen.kept) == extra and len(screen.excluded) == 5


def test_CL_11_the_diagnosis_carries_the_exclusions_and_the_unjudged_count():
    service = TaskService()
    screen = task_service.RelevanceScreen(
        kept=[_record(0, "kept")], excluded=[{"id": "9", "title": "x", "reason": "judged_unrelated"}],
        judged=2, unjudged=3,
    )
    diagnostics = service._diagnose_search_results([_record(0, "kept")], [], {}, retrieved_count=2, screen=screen)
    assert diagnostics.excluded_records == screen.excluded and diagnostics.relevance_unjudged == 3


# ----------------------------------------------------------------------------- CL-12

@settings(max_examples=200, deadline=None)
@given(text=TEXT)
@example(text="既往III期试验分析失败的原因；生成失败；使用默认输出")
def test_CL_12_what_a_module_wrote_never_fails_the_run(text):
    service = TaskService()

    async def generate(**kwargs):
        return "report"

    service.report_generator = SimpleNamespace(generate=generate)
    task = SimpleNamespace(
        task_id="t", module_outputs={"M4": ModuleOutput(module_id="M4", status="success", data={"deep_analysis": text})},
        input_text="q", standardized_input=None, execution_plan=None, evidence_stats=None, evidence_records=[],
        blueprint=None, phase=None, current_phase="", status=TaskStatus.PROCESSING, error_message=None,
        updated_at=None, report=None, completed_at=None, progress_percentage=0,
    )
    result = asyncio.run(service._finalize_analysis(task))
    assert result["status"] == "completed" and task.status == TaskStatus.COMPLETED


# ----------------------------------------------------------------------------- CL-13 / CL-14

@settings(max_examples=200, deadline=None)
@given(text=TEXT)
@example(text="How does metformin act as an AMPK activator in CKD")
@example(text="Renin-angiotensin system: role in diabetic nephropathy")
def test_CL_13_no_wording_refuses_a_research_question(text):
    assert InputValidator().validate(text) is None


@settings(max_examples=100, deadline=None)
@given(text=st.sampled_from(["", "   ", "a", "12 34", "!!! ???", "。。。"]))
def test_CL_13_only_empty_short_or_symbol_only_input_is_refused(text):
    assert InputValidator().validate(text) is not None


def test_CL_14_the_dead_keyword_intent_classifier_is_gone_and_preprocessing_still_works():
    assert not hasattr(input_processor, "IntentClassifier")
    processed = InputPreprocessor().process("metformin and CKD  progression")
    assert processed.cleaned == "metformin and CKD progression" and processed.language == "en"


# ----------------------------------------------------------------------------- CL-15

@settings(max_examples=100, deadline=None)
@given(text=TEXT)
@example(text="肠道菌群与阿尔茨海默病有关吗")
def test_CL_15_without_a_model_a_message_is_a_new_topic_whatever_its_wording(text):
    from app import main

    assert not hasattr(main, "_fallback_intent")
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(main.llm_service, "client", None)
        intent = asyncio.run(main._classify_intent(text, {"last_report": "an earlier report"}))
    if main._GREETING_PATTERNS.match(text.strip()):
        assert intent == "greeting"
    else:
        assert intent == "new_topic"


# ----------------------------------------------------------------------------- CL-16

@settings(max_examples=200, deadline=None)
@given(title=TEXT, abstract=TEXT)
@example(title="A randomized controlled trial of dosing", abstract="A previous meta-analysis suggested a benefit.")
@example(title="A prospective case-control study", abstract="Cases and controls were compared.")
def test_CL_16_a_design_is_never_read_off_the_words_of_the_text(title, abstract):
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr("services.pubmed_service.judge_ask", lambda *args, **kwargs: None)
        patch.setattr(internal_db_service, "judge_ask", lambda *args, **kwargs: None)
        assert PubMedSearchService()._identify_study_design([], mesh_terms=["Humans"], abstract=abstract, title=title) == "Other"
        assert internal_db_service._normalize_study_design("", abstract=abstract, title=title, keywords=["cohort"]) == "Other"


@settings(max_examples=100, deadline=None)
@given(label=st.sampled_from(["RCT", "meta-analysis", "review", "case-report", "observational", "other"]), title=TEXT)
def test_CL_16_the_judges_label_decides_when_it_gives_one(label, title):
    expected = {"RCT": "RCT", "meta-analysis": "Meta-analysis", "review": "Review", "case-report": "Case Report",
                "observational": "Cohort", "other": "Other"}[label]
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr("services.pubmed_service.judge_ask", lambda *args, **kwargs: {"studyType": label})
        patch.setattr(internal_db_service, "judge_ask", lambda *args, **kwargs: {"studyType": label})
        assert PubMedSearchService()._identify_study_design([], mesh_terms=["Humans"], abstract="x", title=title) == expected
        assert internal_db_service._normalize_study_design("", abstract="x", title=title) == expected


# ----------------------------------------------------------------------------- CL-17

def _hotspot_module():
    from modules.new_analysis_modules import M2_ResearchEcosystemModule

    return M2_ResearchEcosystemModule.__new__(M2_ResearchEcosystemModule)


@settings(max_examples=100, deadline=None)
@given(
    titles=st.lists(TEXT, min_size=1, max_size=100),
    labels=st.lists(st.lists(st.sampled_from(["治疗/干预", "诊断/检测", "病理机制", "not a label", "流行病学"]), max_size=3), min_size=1, max_size=100),
)
def test_CL_17_the_model_assigns_the_direction_and_every_record_is_counted(titles, labels):
    module = _hotspot_module()
    records = [_record(i, title) for i, title in enumerate(titles)]

    async def complete(prompt, **kwargs):
        # The stand-in model labels the record at position i of a batch with labels[i % len(labels)].
        lines = [line for line in prompt.splitlines() if re.match(r"^\d+\. ", line)]
        items = [{"i": position, "categories": labels[position % len(labels)]} for position in range(len(lines))]
        return json.dumps({"items": items})

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr("modules.new_analysis_modules.llm_service.client", object())
        patch.setattr("modules.new_analysis_modules.llm_service.complete", complete)
        counts = asyncio.run(module._classify_research_hotspots(records))
    allowed = set(module._HOTSPOT_CATEGORIES)
    expected = Counter()
    for index in range(len(records)):
        valid = [label for label in labels[(index % module._HOTSPOT_BATCH) % len(labels)] if label in allowed]
        if valid:
            expected.update(dict.fromkeys(valid, 1))
        else:
            expected[module._HOTSPOT_UNCLASSIFIED] += 1
    # Labels outside the closed set are dropped; a record with none is counted as unclassified, not lost.
    assert counts == expected


@settings(max_examples=60, deadline=None)
@given(titles=st.lists(TEXT, min_size=1, max_size=50))
def test_CL_17_with_no_model_or_a_failed_call_nothing_is_classified_by_a_word(titles):
    module = _hotspot_module()
    records = [_record(i, title) for i, title in enumerate(titles)]

    async def failing(*args, **kwargs):
        raise RuntimeError("down")

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr("modules.new_analysis_modules.llm_service.client", None)
        none = asyncio.run(module._classify_research_hotspots(records))
        patch.setattr("modules.new_analysis_modules.llm_service.client", object())
        patch.setattr("modules.new_analysis_modules.llm_service.complete", failing)
        failed = asyncio.run(module._classify_research_hotspots(records))
    assert none == failed == Counter({module._HOTSPOT_UNCLASSIFIED: len(records)})
    assert module._create_research_hotspots_chart(none, len(records)) is None


# ----------------------------------------------------------------------------- topic constants (CL-8 class)

def test_CL_8_no_topic_dictionary_remains_in_the_production_path():
    from modules.new_analysis_modules import BaseAnalysisModule
    from services.llm_service import LLMService

    assert not hasattr(BaseAnalysisModule, "THEME_SYNONYMS")
    assert not hasattr(LLMService, "MEDICAL_SYNONYMS")


@settings(max_examples=100, deadline=None)
@given(entity=TEXT, synonyms=st.lists(st.text(min_size=1, max_size=12), max_size=4))
def test_CL_8_a_term_expands_to_the_models_synonyms_or_stays_itself(entity, synonyms):
    from services.llm_service import LLMService

    service = LLMService.__new__(LLMService)
    assert service.expand_with_synonyms(entity, None) == [entity]
    expanded = service.expand_with_synonyms(entity, {entity: synonyms})
    assert set(expanded) == {entity, *synonyms}


# ----------------------------------------------------------------------------- D2-9: the body paragraphs follow the language

def test_D2_9_zh_and_en_prose_have_the_same_keys_and_placeholders():
    zh, en = report_text.PROSE["zh"], report_text.PROSE["en"]
    assert set(zh) == set(en)
    field = re.compile(r"\{([a-z_]+)\}")
    for key in zh:
        assert set(field.findall(zh[key])) == set(field.findall(en[key])), key
    assert not any(CJK.search(value) for value in en.values())


@settings(max_examples=60, deadline=None)
@given(
    count=st.integers(min_value=0, max_value=5000), ratio=st.floats(min_value=0, max_value=1),
    designs=st.dictionaries(st.sampled_from(["RCT", "Cohort", "Review", "Other"]), st.integers(min_value=1, max_value=99), max_size=4),
    pico=st.lists(st.sampled_from(["population", "intervention", "comparison", "outcome"]), unique=True, max_size=4),
    support=st.sampled_from(["direct", "indirect", "speculative"]),
    with_modules=st.booleans(),
)
def test_D2_9_the_methods_summary_and_conclusion_paragraphs_follow_the_output_language(
    count, ratio, designs, pico, support, with_modules
):
    from core.new_report_generator import ReportGenerator

    stats = EvidenceStats(evidence_count=count, clinical_ratio=ratio, earliest_year=2021, latest_year=2025, design_distribution=designs)
    summary_stats = {"total_papers": count, "clinical_ratio": ratio, "earliest_year": 2021, "latest_year": 2025,
                     "design_distribution": designs}
    module_data = {
        "M4_SCIENTIFIC_CONTRADICTION": {"key_insights": ["A vs B"]},
        "M5_BREAKTHROUGH_OPPORTUNITY": {"raw_opportunities": [{"title": "Opp", "support_level": support, "evidence_pmids": ["1"]}, {"evidence_pmids": []}]},
        "M6_RESEARCH_AGENDA": {"raw_topics": [{"title": "Topic", "source_opportunity_id": "BOM1"}]},
    } if with_modules else {}
    materials = {"all_key_insights": [], "evidence_stats_summary": summary_stats, "module_data": module_data}
    pico_elements = SimpleNamespace(**{name: ["x"] if name in pico else [] for name in ("population", "intervention", "comparison", "outcome")})
    generator = ReportGenerator()
    try:
        language.set_output_language("en")
        pieces = [
            generator._render_methodology(stats, "Topic X", pico_elements, {}),
            asyncio.run(generator._generate_executive_summary("Topic X", materials, stats)),
            asyncio.run(generator._generate_conclusion("Topic X", materials, stats, 8)),
        ]
    finally:
        language.set_output_language("zh")
    assert not any(CJK.search(piece) for piece in pieces)
    assert "Topic X" in pieces[0] and "Topic X" in pieces[1] and "Topic X" in pieces[2]
