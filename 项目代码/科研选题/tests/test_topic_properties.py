"""Property tests for the research-topic engine's round-2 fixes (W3-13, D2-9, empty input, B10)."""

import asyncio
import json
from datetime import datetime
from types import SimpleNamespace

import pytest
from hypothesis import example, given, settings as hyp_settings, strategies as st

import evimed_runner
from config import language
from config.settings import settings
from services.llm_service import LLMService
from services.pubmed_service import PubMedSearchService
from services.task_service import TaskService

SETTINGS = hyp_settings(max_examples=200, deadline=None)

_TEXT = st.text(alphabet="abcdefg hijk,.", min_size=0, max_size=60)


# ------------------------------------------------------------------ W3-13 no silent calendar window

class _RecordingPubMed(PubMedSearchService):
    """Records the date window every esearch is given; answers with no hits."""

    def __init__(self):
        super().__init__()
        self.windows = []

    async def _esearch(self, query, max_results, date_range=None):
        self.windows.append(date_range)
        return []


@SETTINGS
@given(queries=st.lists(st.text("abcdef ", min_size=1, max_size=12).filter(lambda q: q.strip()),
                        min_size=1, max_size=6))
@example(queries=["sepsis AND vasopressin"])
def test_W3_13_a_search_with_no_window_is_unrestricted_not_the_last_five_years(queries):
    service = _RecordingPubMed()
    result = asyncio.run(service.search_with_subqueries(queries, max_results=50))
    assert service.windows and all(window is None for window in service.windows)
    assert len(result.outcomes) == len(queries)       # every sub-query still ends as an outcome
    year = datetime.now().year
    assert (year - 4, year) not in service.windows


@SETTINGS
@given(start=st.integers(1990, 2020), span=st.integers(0, 6))
def test_W3_13_an_explicit_window_is_still_honoured(start, span):
    service = _RecordingPubMed()
    asyncio.run(service.search_with_subqueries(["q one"], max_results=10, date_range=(start, start + span)))
    assert service.windows == [(start, start + span)]


def test_W3_13_the_task_search_passes_no_date_window(monkeypatch):
    """The real `_multi_source_search` path: the old code passed (current_year - 4, current_year)."""
    from models.schemas import LiteratureRecord  # noqa: F401  (import check only)
    from services.pubmed_service import PubMedSearchResult
    captured = {}

    async def fake_search(sub_queries, max_results, date_range):
        captured.update(max_results=max_results, date_range=date_range)
        return PubMedSearchResult(records=[], outcomes=[])

    async def no_internal(_text):
        return SimpleNamespace(records=[], unavailable=None) if False else []

    from tests.test_retrieval_recall import _answered
    service = TaskService()
    monkeypatch.setattr("services.task_service.search_internal_db_with_status", _answered(no_internal))
    monkeypatch.setattr(service.pubmed_service, "search_with_subqueries", fake_search)
    asyncio.run(service._multi_source_search("sepsis", {"sub_queries": ["(sepsis[Title/Abstract])"]}))
    assert captured["date_range"] is None
    assert captured["max_results"] == TaskService.PUBMED_MAX_PER_QUERY
    assert TaskService.SEARCH_WINDOW["restricted"] is False
    assert TaskService.SEARCH_WINDOW["max_per_subquery"] == TaskService.PUBMED_MAX_PER_QUERY


def test_W3_13_task_service_source_no_longer_builds_a_four_year_window():
    import inspect
    source = inspect.getsource(TaskService)
    assert "current_year - 4" not in source
    assert "date_range=None" in source


@SETTINGS
@given(window=st.fixed_dictionaries({"restricted": st.booleans(), "from_year": st.one_of(st.none(), st.integers(1990, 2026)),
                                     "note": _TEXT}), empty=st.booleans())
@example(window={"restricted": False, "from_year": None, "note": ""}, empty=True)
def test_W3_13_evidence_stats_carry_the_search_window(window, empty):
    from models.schemas import LiteratureRecord
    service = PubMedSearchService()
    records = [] if empty else [LiteratureRecord(id="1", title="t", abstract="a", year=2024, keywords=["k"])]
    stats = asyncio.run(service.calculate_evidence_stats(records, search_window=window))
    assert stats.search_window == window
    assert json.loads(json.dumps(stats.model_dump(mode="json")))["search_window"] == window


# ------------------------------------------------------------------ D2-9 output language

@SETTINGS
@given(messages=st.lists(st.fixed_dictionaries({"role": st.sampled_from(["system", "user", "assistant"]),
                                                "content": _TEXT}), min_size=1, max_size=5),
       lang=st.sampled_from(["en", "EN", "en-US", "English", "zh", "zh-CN", "", None, "fr"]))
@example(messages=[{"role": "system", "content": "请输出中文"}, {"role": "user", "content": "q"}], lang="en")
def test_D2_9_the_generation_rules_reach_the_system_message_and_nothing_else_changes(messages, lang):
    language.set_output_language(lang)
    try:
        original = json.loads(json.dumps(messages))
        out = language.apply_generation_rules(messages)
        assert messages == original                              # the caller's messages are not mutated
        code = language.normalise_language(lang)
        system = [m for m in out if m["role"] == "system"]
        assert system and language._EVIDENCE_RULES[code] in system[0]["content"]   # T_REGEX: wording rule, every language
        assert ("Output language" in system[0]["content"]) == (code == "en")
        if any(m["role"] == "system" for m in messages):
            first = next(m for m in messages if m["role"] == "system")
            assert system[0]["content"].startswith(first["content"])  # the original instruction is kept
        assert [m["content"] for m in out if m["role"] != "system"] == [m["content"] for m in messages if m["role"] != "system"]
    finally:
        language.set_output_language("zh")


@SETTINGS
@given(lang=st.sampled_from(["en", "en-GB", "zh", ""]))
def test_D2_9_every_model_call_funnel_applies_the_language(lang):
    """`_request_kwargs` is where complete_messages and stream_messages both build the request."""
    language.set_output_language(lang)
    try:
        service = LLMService()
        *_, kwargs = service._request_kwargs(
            messages=[{"role": "system", "content": "你是专家"}, {"role": "user", "content": "q"}],
            model=None, model_tier="flash", temperature=0.2, max_tokens=100, json_mode=False, stream=False)
        has_rule = "Output language" in kwargs["messages"][0]["content"]
        assert has_rule == (language.normalise_language(lang) == "en")
    finally:
        language.set_output_language("zh")


@SETTINGS
@given(lang=st.sampled_from(["en", "zh", None, "en-US"]))
def test_D2_9_the_runner_reads_output_language_from_the_request(lang, tmp_path_factory):
    seen = {}

    class Service:
        async def create_task(self, direction, context):
            seen["language"] = language.output_language()
            raise RuntimeError("stop after the language was set")

    request = {"researchDirection": "sepsis vasopressor timing"}
    if lang is not None:
        request["outputLanguage"] = lang
    with pytest.raises(RuntimeError):
        asyncio.run(evimed_runner._analyze_with_service(request, tmp_path_factory.mktemp("o"), Service()))
    assert seen["language"] == language.normalise_language(lang)
    language.set_output_language("zh")


# ------------------------------------------------------------------ empty input is a named outcome

@SETTINGS
@given(direction=st.one_of(st.none(), st.text(alphabet=" \t\n", max_size=8)))
@example(direction=None)
def test_no_input_an_empty_research_direction_ends_as_no_input(direction, tmp_path_factory):
    root = tmp_path_factory.mktemp("noinput")
    request = {} if direction is None else {"researchDirection": direction}
    path = root / "request.json"
    path.write_text(json.dumps(request), encoding="utf-8")
    assert evimed_runner.run(path, root / "out") == 1
    result = json.loads((root / "out" / "result.json").read_text(encoding="utf-8"))
    assert result["status"] == "no_input" and result["missing"] == "researchDirection"
    assert result["error"].startswith("no_input:") and result["howToSupply"]


# ------------------------------------------------------------------ B10

def test_B10_the_default_model_concurrency_is_raised_and_still_bounded():
    assert 4 <= settings.LLM_MAX_CONCURRENT <= 6
    service = LLMService()
    assert service._request_semaphore._value == max(1, settings.LLM_MAX_CONCURRENT)
    assert settings.LLM_MAX_RETRIES >= 1                       # a bounded retry, not unbounded
    assert settings.DEEPSEEK_FLASH_TIMEOUT_SECONDS > 0 and settings.DEEPSEEK_PRO_TIMEOUT_SECONDS > 0


@SETTINGS
@given(delays=st.lists(st.floats(0, 0.004), min_size=1, max_size=10))
def test_B10_ready_modules_follow_the_plan_order_whatever_finishes_first(delays):
    from core.new_analysis_engine import AnalysisEngine
    engine = AnalysisEngine()
    plan = SimpleNamespace(enabled_modules=["M1_PROBLEM_LANDSCAPE", "M2_RESEARCH_ECOSYSTEM", "M3_EVIDENCE_SYSTEM",
                                            "M4_SCIENTIFIC_CONTRADICTION"])
    ready = engine.get_ready_modules(plan, [])
    assert ready == ["M1_PROBLEM_LANDSCAPE", "M2_RESEARCH_ECOSYSTEM", "M3_EVIDENCE_SYSTEM"]   # M4 waits for M3

    async def run():
        async def one(module, delay):
            await asyncio.sleep(delay)
            return module
        return await asyncio.gather(*(one(m, delays[i % len(delays)]) for i, m in enumerate(ready)))

    assert asyncio.run(run()) == ready                           # gather keeps order, not completion order


# ------------------------------------------------------------------ D2-9 the report's fixed words follow the language

import re as _re
from core.new_report_generator import ReportGenerator
from models.schemas import ChartInfo, EvidenceStats, SearchDiagnostics

_CJK = _re.compile(r"[\u3400-\u9fff\uff00-\uffef\u3000-\u303f]")

#: The Chinese words the report carried before the table existed: `zh` must stay exactly these.
_OLD_ZH = {
    "M1_PROBLEM_LANDSCAPE": "研究问题结构与领域全景", "M2_RESEARCH_ECOSYSTEM": "研究生态与知识结构",
    "M3_EVIDENCE_SYSTEM": "证据体系结构诊断", "M4_SCIENTIFIC_CONTRADICTION": "科学矛盾与知识断裂点",
    "M5_BREAKTHROUGH_OPPORTUNITY": "跨领域突破机会挖掘", "M6_RESEARCH_AGENDA": "研究议程与选题生成",
    "summary": "摘要", "methodology": "研究方法", "conclusion": "综合结论", "references": "参考文献",
    "no_references": "暂无参考文献。", "chart_index": "图表索引", "chart_figure": "图",
    "chart_col_label": "图号", "chart_col_title": "标题", "chart_col_type": "类型", "chart_col_chapter": "所属章节",
    "key_findings": "关键发现", "limitations_label": "研究局限性", "cover_generated": "生成日期",
    "cover_scope": "分析范围", "cover_evidence": "证据基础", "cover_method": "分析方法",
    "report_title": "「{subject}」科研选题循证分析报告",
}


def test_D2_9_zh_titles_are_the_existing_chinese_ones():
    assert {key: language.TITLES["zh"][key] for key in _OLD_ZH} == _OLD_ZH


def test_D2_9_en_has_every_zh_key_and_no_fixed_title_contains_a_cjk_character():
    assert set(language.TITLES["en"]) == set(language.TITLES["zh"])
    assert [key for key, text in language.TITLES["en"].items() if _CJK.search(text)] == []


@SETTINGS
@given(subject=st.text(alphabet="abcdefg hijk", min_size=1, max_size=30), count=st.integers(0, 500),
       first=st.integers(1990, 2026), designs=st.integers(0, 6), throttled=st.integers(0, 3),
       charts=st.booleans(), lang=st.sampled_from(["en", "zh"]))
def test_D2_9_the_rendered_fixed_parts_follow_the_language(subject, count, first, designs, throttled, charts, lang,
                                                         tmp_path_factory):
    language.set_output_language(lang)
    try:
        generator = ReportGenerator()
        stats = EvidenceStats(evidence_count=count, earliest_year=first, latest_year=first + 1,
                              design_distribution={f"design{i}": 1 for i in range(designs)})
        diagnostics = SearchDiagnostics(status="success", pubmed_subqueries=4, pubmed_throttled=throttled, pubmed_failed=1)
        chart_file = tmp_path_factory.mktemp("c") / "a.png"
        chart_file.write_bytes(b"x")
        outputs = {"M1_PROBLEM_LANDSCAPE": SimpleNamespace(
            charts=[ChartInfo(title="Trend", path=str(chart_file), chart_type="line")] if charts else [])}
        parts = [
            generator._render_cover(generator._generate_title(subject, SimpleNamespace(
                core_entities=SimpleNamespace(diseases=[], drugs=[], interventions=[]))),
                stats, subject, None, diagnostics),
            generator._render_references({}),
            generator._render_limitations(),
            generator._fallback_chapter(2, generator._module_name("M2_RESEARCH_ECOSYSTEM"), {}, ["insight"]),
            generator._render_chart_index(outputs) or "",
        ]
        text = "\n".join(parts)
        if lang == "en":
            assert not _CJK.search(text)
        else:
            assert "科研选题循证分析报告" in text and "参考文献" in text and "研究局限性" in text
    finally:
        language.set_output_language("zh")


def test_D2_9_the_zh_cover_is_what_it_was_before_the_table():
    language.set_output_language("zh")
    stats = EvidenceStats(evidence_count=3, earliest_year=2021, latest_year=2025, design_distribution={"RCT": 2, "Review": 1})
    cover = ReportGenerator()._render_cover("「透析」科研选题循证分析报告", stats, "透析", None, None)
    now = datetime.now().strftime("%Y年%m月%d日")
    assert cover == (
        "# 「透析」科研选题循证分析报告\n\n"
        f"**生成日期**: {now}\n\n**分析范围**: 透析\n\n"
        "**证据基础**: 系统检索并分析 **3** 篇相关文献（2021-2025），涵盖 2 种研究设计类型\n"
        "\n> ⚠️ **证据基础薄弱**：本次仅有 3 篇文献同时涉及全部核心概念。"
        "以下分析与选题建议都只建立在这 3 篇文献上，只能作为探索起点，需在扩大检索后复核。\n\n"
        "**分析方法**: 基于循证医学框架，通过PICO结构化检索、多维度证据评估、研究生态分析、科学矛盾识别、"
        "跨领域机会挖掘等6大分析模块，系统性评估该领域的研究现状与选题机会\n\n---\n"
    )
