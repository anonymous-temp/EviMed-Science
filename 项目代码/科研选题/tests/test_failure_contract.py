import asyncio
import json
from types import SimpleNamespace

import pytest

from models.schemas import LiteratureRecord, ModuleOutput, TaskStatus
from services.llm_service import LLMService
from services.task_service import TaskService
from services.pubmed_service import PubMedSearchService
from core.new_report_generator import ReportGenerator


def test_live_query_understanding_fails_closed_when_the_model_is_unavailable(monkeypatch):
    service = LLMService()
    service.client = object()

    async def unavailable(*args, **kwargs):
        raise RuntimeError("upstream unavailable")

    monkeypatch.setattr(service, "complete", unavailable)

    with pytest.raises(RuntimeError, match="停止生成"):
        asyncio.run(service.analyze_query_structure(SimpleNamespace(cleaned="test topic")))


def _finalization_task(outputs):
    return SimpleNamespace(
        task_id="test-task",
        module_outputs=outputs,
        input_text="topic",
        standardized_input=None,
        execution_plan=None,
        evidence_stats=None,
        evidence_records=[],
        blueprint=None,
        phase=None,
        current_phase="",
        status=TaskStatus.PROCESSING,
        error_message=None,
        updated_at=None,
        report=None,
        completed_at=None,
        progress_percentage=0,
    )


def test_CL_12_report_finalization_refuses_a_failed_module_by_status():
    service = TaskService()
    task = _finalization_task({
        "M1_PROBLEM_LANDSCAPE": ModuleOutput(
            module_id="M1_PROBLEM_LANDSCAPE", status="failed",
            error_message="llm_analysis_failed: upstream unavailable",
        )
    })

    with pytest.raises(RuntimeError, match="核心分析模块未产生有效结果"):
        asyncio.run(service._finalize_analysis(task))

    assert task.status == TaskStatus.FAILED


def test_CL_12_a_module_text_about_failure_never_fails_the_run():
    """A contradiction module summarising why phase III trials failed is a finding, not a failure."""
    service = TaskService()
    delivered = []

    async def generate(**kwargs):
        delivered.append(kwargs["module_outputs"])
        return "report"

    service.report_generator = SimpleNamespace(generate=generate)
    task = _finalization_task({
        "M4_SCIENTIFIC_CONTRADICTION": ModuleOutput(
            module_id="M4_SCIENTIFIC_CONTRADICTION", status="success",
            data={"deep_analysis": "既往III期试验分析失败的原因、生成失败的细胞系与使用默认输出的方案。"},
        )
    })

    result = asyncio.run(service._finalize_analysis(task))

    assert result["status"] == "completed" and delivered
    assert task.status == TaskStatus.COMPLETED


def test_CL_10_CL_11_the_relevance_judge_not_a_word_decides(monkeypatch):
    """Statins vs "statin", an adult/children record and a Chinese-only title are all read by the judge."""
    records = [
        LiteratureRecord(id="1", pmid="1", title="Statins and outcomes in critically ill adults", abstract="Adult ICU cohort."),
        LiteratureRecord(id="2", pmid="2", title="Sepsis outcomes from childhood to old age", abstract="Lifespan cohort including adults."),
        LiteratureRecord(id="3", pmid="3", title="Anticoagulation in children", abstract="A pediatric cohort."),
        LiteratureRecord(id="4", pmid="4", title="", title_zh="成人重症患者精准给药"),
    ]
    seen = []

    def judge(site, state):
        seen.append(state)
        return {"relation": "unrelated" if "pediatric" in state["abstract"] else "related"}

    monkeypatch.setattr("services.task_service.judge_ask", judge)
    screen = TaskService._screen_records(
        records, {"concept_groups": [["statin"]]}, raw_query="statin therapy in critically ill adults"
    )

    assert [record.pmid for record in screen.kept] == ["1", "2", "4"]
    assert screen.excluded == [{"id": "3", "title": "Anticoagulation in children", "reason": "judged_unrelated"}]
    # The judge read the question with its population scope, and the Chinese-only record by its Chinese title.
    assert all(state["topic"] == "statin therapy in critically ill adults" for state in seen)
    assert any(state["title"] == "成人重症患者精准给药" for state in seen)


@pytest.mark.parametrize(
    ("title", "abstract"),
    [
        ("Clinical trial protocol for beta-lactam monitoring", "Patients will be randomized."),
        ("International survey of antibiotic dosing", "Intensivists completed a questionnaire."),
        ("A systematic review of population pharmacokinetic studies", "We systematically reviewed studies."),
        ("A randomized controlled trial of dosing", "A previous meta-analysis suggested a benefit."),
        ("A prospective case-control study of exposure", "Cases and controls were compared."),
    ],
)
def test_CL_16_the_design_is_never_read_off_words_of_the_text(title, abstract, monkeypatch):
    monkeypatch.setattr("services.pubmed_service.judge_ask", lambda *args, **kwargs: None)
    assert PubMedSearchService()._identify_study_design(
        [], mesh_terms=["Humans"], abstract=abstract, title=title
    ) == "Other"


def test_CL_16_the_judge_names_the_design_when_the_publication_type_does_not(monkeypatch):
    monkeypatch.setattr("services.pubmed_service.judge_ask", lambda *args, **kwargs: {"studyType": "observational"})
    assert PubMedSearchService()._identify_study_design([], mesh_terms=["Humans"], abstract="x", title="y") == "Cohort"


def test_report_outline_retries_truncated_json_and_filters_unknown_modules(monkeypatch):
    responses = iter([
        '{"M1_PROBLEM_LANDSCAPE": {"chapter_title": "未完成"',
        json.dumps({
            "M1_PROBLEM_LANDSCAPE": {
                "chapter_title": "问题图谱",
                "subsections": [
                    {"title": "异质性", "key_argument": "PK变异", "evidence_needed": "队列"},
                    {"title": "给药", "key_argument": "TDM", "evidence_needed": "RCT"},
                ],
            },
            "UNRELATED_MODULE": {"chapter_title": "不应出现", "subsections": []},
        }, ensure_ascii=False),
    ])
    calls = []

    async def complete(*args, **kwargs):
        calls.append(kwargs)
        return next(responses)

    monkeypatch.setattr("core.new_report_generator.llm_service.complete", complete)
    materials = {
        "all_key_insights": ["重症成人抗菌药精准给药"],
        "module_data": {"M1_PROBLEM_LANDSCAPE": {}},
        "evidence_stats_summary": {"total_papers": 12, "clinical_ratio": 0.75},
    }

    result = asyncio.run(ReportGenerator()._generate_outline("测试主题", materials))

    assert list(result) == ["M1_PROBLEM_LANDSCAPE"]
    assert len(result["M1_PROBLEM_LANDSCAPE"]["subsections"]) == 2
    assert len(calls) == 2
    assert calls[1]["max_tokens"] == 6000


def test_report_summary_drops_only_a_trailing_truncated_fragment():
    text = (
        "第一句完整报告精准给药的证据现状。"
        "第二句完整说明随机证据仍有不足。"
        "这些矛盾启示我们，疗效预测模型"
        "\n\n"
        "下一段是完整的结论。"
    )

    repaired, count = ReportGenerator._drop_incomplete_trailing_fragments(text)

    assert count == 1
    assert "疗效预测模型" not in repaired
    assert "第二句完整说明随机证据仍有不足。" in repaired
    assert repaired.endswith("下一段是完整的结论。")


def test_task_service_close_releases_owned_pubmed_session(monkeypatch):
    service = TaskService()
    calls = []

    async def close():
        calls.append("closed")

    monkeypatch.setattr(service.pubmed_service, "close", close)
    asyncio.run(service.close())

    assert calls == ["closed"]
