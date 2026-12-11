import asyncio
from pathlib import Path

from core.new_report_generator import ReportGenerator
from models.schemas import EvidenceStats, LiteratureRecord
from modules.new_analysis_modules import (
    M4_ScientificContradictionModule,
    M5_BreakthroughOpportunityModule,
    M6_ResearchAgendaModule,
)
from services.internal_db_service import _map_record, _normalize_study_design
from services.pubmed_service import PubMedSearchService
from evimed_runner import _build_run_details


def _record(identifier: str, *, pmid=None, doi=None, source="internal"):
    return LiteratureRecord(
        id=f"{source}_{identifier}",
        pmid=pmid,
        doi=doi,
        title="Model-informed precision dosing in critically ill adults",
        abstract="A clinical review of therapeutic drug monitoring and patient outcomes.",
        publication_year=2025,
        study_design="Review",
    )


def test_internal_compound_identifier_is_not_labeled_as_pmid():
    record = _map_record(
        {
            "id": "1_162_69aaa886c72273a2c4f23318",
            "title": "Precision dosing review",
            "abstract": "A review discussing clinical and animal evidence.",
            "doi": "10.1000/example",
        },
        0,
    )

    assert record is not None
    assert record.pmid is None
    assert record.id == "internal_1_162_69aaa886c72273a2c4f23318"


def test_CL_16_a_review_discussing_animal_evidence_takes_the_judges_label_not_a_word_rule(monkeypatch):
    monkeypatch.setattr("services.internal_db_service.judge_ask", lambda *args, **kwargs: {"studyType": "review"})
    design = _normalize_study_design(
        "",
        title="Current knowledge on precision dosing: a narrative review",
        abstract="This review discusses animal models and critically ill patients.",
    )

    assert design == "Review"


def test_CL_16_without_a_judge_label_the_design_stays_unknown_not_read_from_words(monkeypatch):
    monkeypatch.setattr("services.internal_db_service.judge_ask", lambda *args, **kwargs: None)
    assert _normalize_study_design(
        "", title="Precision dosing", abstract="A previous meta-analysis suggested a benefit; mice were used.",
    ) == "Other"


def test_deduplication_keeps_doi_only_evidence_and_prefers_pubmed_metadata():
    internal = _record("internal", doi="10.1000/same")
    pubmed = _record("42", pmid="42", doi="10.1000/same", source="pubmed")
    doi_only = LiteratureRecord(
        id="internal_other",
        doi="10.1000/other",
        title="A distinct DOI-only article",
    )

    records = asyncio.run(PubMedSearchService().deduplicate_records([internal, doi_only, pubmed]))

    assert [record.id for record in records] == ["pubmed_42", "internal_other"]


def test_contradictions_require_two_disjoint_known_evidence_sides():
    records = [_record("42", pmid="42", source="pubmed"), _record("43", pmid="43", source="pubmed")]
    validated = M4_ScientificContradictionModule._validate_contradictions(
        [
            {"title": "候选冲突", "evidence_A_pmids": ["42"], "evidence_B_pmids": ["43"]},
            {"title": "伪冲突", "evidence_A_pmids": ["42"], "evidence_B_pmids": ["42"]},
        ],
        records,
    )

    assert len(validated) == 1
    assert validated[0]["title"].startswith("待复核证据冲突：")
    assert validated[0]["support_level"] == "candidate_conflict"


def test_research_topics_inherit_opportunity_evidence_exactly():
    opportunities = [{
        "opportunity_id": "BOM1",
        "title": "Target trial emulation",
        "evidence_pmids": ["42"],
        "support_level": "indirect",
    }]
    topics = M6_ResearchAgendaModule._validate_topics(
        [{
            "title": "Evaluate TDM",
            "source_opportunity_id": "BOM1",
            "source_evidence_pmids": ["fabricated"],
        }],
        opportunities,
    )

    assert topics[0]["source_evidence_pmids"] == ["42"]
    assert topics[0]["source_opportunity_title"] == "Target trial emulation"
    assert topics[0]["hypothesis"].startswith("待验证：")


def test_too_few_grounded_opportunities_fails_instead_of_templating_two():
    """These two tests used to certify the templated BOM-F1/BOM-F2 candidates.
    Those are gone: a run that cannot ground two opportunities in retrieved
    evidence now fails with insufficient_grounded_opportunities."""
    assert not hasattr(M5_BreakthroughOpportunityModule, "_fallback_opportunities")
    source = Path(__file__).resolve().parents[1] / "modules" / "new_analysis_modules.py"
    body = source.read_text(encoding="utf-8")
    assert '"opportunity_id": "BOM-F' not in body
    assert "insufficient_grounded_opportunities" in body


def test_research_topic_fallback_preserves_one_to_one_grounding():
    opportunities = [{
        "opportunity_id": "BOM1",
        "title": "多中心精准给药验证",
        "evidence_pmids": ["42"],
        "support_level": "indirect",
        "support_rationale": "相邻方法学证据",
        "missing_evidence_concepts": ["multicenter_validation"],
    }]

    topics = M6_ResearchAgendaModule._validate_topics([], opportunities)

    assert len(topics) == 1
    assert topics[0]["source_opportunity_id"] == "BOM1"
    assert topics[0]["source_evidence_pmids"] == ["42"]
    assert topics[0]["hypothesis"].startswith("待验证：")
    assert topics[0]["sample_size"]["estimated_n"].startswith("待基于先导数据")
    assert topics[0]["publication_strategy"]["expected_impact_factor"].startswith("不预设")


def test_topic_planning_labels_hypotheses_sample_size_and_journal_metrics():
    topics = M6_ResearchAgendaModule._validate_topics(
        [{
            "title": "精准给药试验",
            "source_opportunity_id": "BOM1",
            "hypothesis": "干预可改善结局",
            "sample_size": {"estimated_n": "400例", "calculation_basis": "假设事件率40%"},
            "publication_strategy": {"expected_impact_factor": "30-50"},
        }],
        [{
            "opportunity_id": "BOM1",
            "title": "精准给药",
            "evidence_pmids": ["42"],
            "support_level": "indirect",
            "support_rationale": "相邻方法支持",
        }],
    )

    assert topics[0]["hypothesis"].startswith("待验证：")
    assert topics[0]["sample_size"]["estimated_n"].startswith("待基于先导数据")
    assert topics[0]["sample_size"]["calculation_basis"].startswith("规划性假设")
    assert "400" not in topics[0]["sample_size"]["estimated_n"]
    assert topics[0]["publication_strategy"]["expected_impact_factor"].startswith("不预设")
    assert "阳性发现" in topics[0]["publication_strategy"]["key_selling_points"][0]


def test_executive_summary_is_structured_and_traceable_without_llm(monkeypatch):
    async def should_not_run(*args, **kwargs):
        raise AssertionError("summary must not call the LLM")

    monkeypatch.setattr("core.new_report_generator.llm_service.complete", should_not_run)
    materials = {
        "all_key_insights": [],
        "module_data": {
            "M4_SCIENTIFIC_CONTRADICTION": {"key_insights": ["TDM causal uncertainty"]},
            "M5_BREAKTHROUGH_OPPORTUNITY": {
                "raw_opportunities": [{
                    "title": "Target trial emulation",
                    "support_level": "indirect",
                    "evidence_pmids": ["42"],
                }]
            },
            "M6_RESEARCH_AGENDA": {"raw_topics": [{"title": "A multicenter emulation study"}]},
        },
        "evidence_stats_summary": {
            "total_papers": 1,
            "clinical_ratio": 1.0,
            "earliest_year": 2025,
            "latest_year": 2025,
            "design_distribution": {"Review": 1},
        },
    }
    stats = EvidenceStats(evidence_count=1, clinical_ratio=1.0, design_distribution={"Review": 1})

    summary = asyncio.run(ReportGenerator()._generate_executive_summary("precision dosing", materials, stats))

    assert "PMID 42" in summary
    assert "不代表已证实的因果关系" in summary
    assert "模拟其三是" not in summary


def test_comprehensive_conclusion_is_structured_and_does_not_call_llm(monkeypatch):
    async def should_not_run(*args, **kwargs):
        raise AssertionError("conclusion must not call the LLM")

    monkeypatch.setattr("core.new_report_generator.llm_service.complete", should_not_run)
    materials = {
        "module_data": {
            "M4_SCIENTIFIC_CONTRADICTION": {"key_insights": ["待复核证据冲突：替代终点"]},
            "M5_BREAKTHROUGH_OPPORTUNITY": {"raw_opportunities": [{
                "title": "目标试验模拟", "support_level": "indirect", "evidence_pmids": ["42"],
            }]},
            "M6_RESEARCH_AGENDA": {"raw_topics": [{
                "title": "待验证选题", "source_opportunity_id": "BOM1",
            }]},
        },
        "evidence_stats_summary": {
            "total_papers": 10, "clinical_ratio": 0.6, "earliest_year": 2022, "latest_year": 2026,
        },
    }
    stats = EvidenceStats(evidence_count=10, clinical_ratio=0.6, earliest_year=2022, latest_year=2026)

    conclusion = asyncio.run(ReportGenerator()._generate_conclusion("precision dosing", materials, stats))

    assert "10条证据记录" in conclusion
    assert "PMID 42" in conclusion
    assert "不是已证实的临床结论" in conclusion


def test_reproducibility_artifact_uses_the_public_module_outputs():
    class FakeReport:
        def model_dump(self, mode="json"):
            assert mode == "json"
            return {
                "content": "report",
                "module_outputs": {"M4": {"raw": "彻底改变"}},
            }

    sanitized = {"M4": {"public": "可能拓展"}}
    details = _build_run_details(FakeReport(), sanitized)

    assert details["module_outputs"] == sanitized
    assert "彻底改变" not in str(details)


def test_actual_ecosystem_prompt_binds_counts_to_selected_records(monkeypatch):
    from collections import Counter
    from modules.new_analysis_modules import M2_ResearchEcosystemModule
    module = M2_ResearchEcosystemModule()
    captured = []
    async def observe(prompt, *_args, **_kwargs):
        captured.append(prompt)
        return '{}'
    monkeypatch.setattr(module, '_llm_analyze', observe)
    for count in [3, 714]:
        asyncio.run(module._generate_ecosystem_analysis(
            Counter({'Author': 4}), Counter({'Journal': 5}), {'density': .005},
            EvidenceStats(evidence_count=count, earliest_year=2024, latest_year=2027), 'topic'))
    captured = [' '.join(text.split()) for text in captured]
    assert all('本次检索选入记录数' in text for text in captured)
    assert all('选入关键词共现网络密度' in text and '合作网络密度:' not in text for text in captured)
    assert '714' in captured[1] and '3' in captured[0]
    for text in captured:
        assert 'selected retrieved records' in text
        assert 'complete year coverage' in text
        assert 'field-wide growth' in text


def test_all_analysis_and_report_prompts_share_sample_interpretation_contract():
    from collections import OrderedDict
    from config import prompts
    for name in ['M1_PROBLEM_LANDSCAPE_PROMPT', 'M2_RESEARCH_ECOSYSTEM_PROMPT',
                 'M3_EVIDENCE_SYSTEM_PROMPT', 'M4_SCIENTIFIC_CONTRADICTION_PROMPT',
                 'M5_BREAKTHROUGH_OPPORTUNITY_PROMPT', 'M6_RESEARCH_AGENDA_PROMPT']:
        text = ' '.join(getattr(prompts, name).split())
        assert 'selected retrieved records' in text and 'field-wide growth' in text
    text = ReportGenerator()._build_chapter_prompt(
        3, 'M2_RESEARCH_ECOSYSTEM', 'ecosystem', {'count': 714}, [], [], [], {}, 'topic', OrderedDict())
    text = ' '.join(text.split())
    assert '714' in text and 'selected retrieved records' in text
    assert 'complete year coverage' in text


def test_outline_keeps_observed_issue_years_without_fabricating_calendar_coverage(monkeypatch):
    from core.new_report_generator import llm_service
    captured = []
    async def observe(prompt, **_kwargs):
        captured.append(prompt)
        return '{"M2_RESEARCH_ECOSYSTEM":{"subsections":[]}}'
    monkeypatch.setattr(llm_service, 'complete', observe)
    for earliest, latest in [(2024, 2027), (2030, 2032)]:
        materials = {'module_data': {'M2_RESEARCH_ECOSYSTEM': {}}, 'all_key_insights': [],
                     'evidence_stats_summary': {'total_papers': 714, 'clinical_ratio': .23,
                                                'earliest_year': earliest, 'latest_year': latest}}
        asyncio.run(ReportGenerator()._generate_outline('topic', materials))
    captured = [' '.join(text.split()) for text in captured]
    assert '2024' in captured[0] and '2027' in captured[0]
    assert '2030' in captured[1] and '2032' in captured[1]
    assert all('时间跨度: 2022-2026' not in text for text in captured)
    assert all('selected retrieved records' in text for text in captured)


def test_summary_and_conclusion_prompts_keep_the_same_selected_record_scope():
    generator = ReportGenerator()
    stats = EvidenceStats(evidence_count=714, clinical_ratio=.23, earliest_year=2024, latest_year=2027)
    materials = {'module_data': {}, 'all_key_insights': [], 'evidence_stats_summary': {
        'total_papers': 714, 'clinical_ratio': .23, 'earliest_year': 2024, 'latest_year': 2027,
        'design_distribution': {'Clinical Study': 164, 'Review': 550}}}
    for text in [generator._build_executive_summary_prompt('topic', materials, stats),
                 generator._build_conclusion_prompt('topic', materials, stats)]:
        text = ' '.join(text.split())
        assert 'selected retrieved records' in text and 'complete year coverage' in text
        assert '714' in text and '2027' in text
        assert '时间跨度: 2022-2026' not in text




# ======================================================================= T_REGEX
# The release step used to rewrite the model's prose with ~45 regular expressions and to throw the
# whole report away when a word list matched. It now labels what code can decide by format and
# delivers the prose as written. Each test below is the property the old tests were reaching for.

import copy
import json
import re
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from hypothesis import example, given, settings as hyp_settings, strategies as st

import evimed_runner
from models.schemas import ModuleOutput, TaskStatus

SETTINGS = hyp_settings(max_examples=200, deadline=None)

#: Words the old rewriter replaced and the old gate refused on. They are ordinary Chinese.
_FORMERLY_BANNED = (
    "金标准", "必然", "颠覆", "新纪元", "亟需", "首次", "一致否定", "彻底改变", "已证实", "显著降低",
    "全球首个", "根本性突破", "最高级别的证据", "明确的临床指导", "开创", "零延迟", "符合伦理要求",
    "至少8-10家三甲医院", "范式飞跃", "唯有如此", "可首次", "改写指南",
)
_PROSE = st.lists(
    st.one_of(
        st.sampled_from(_FORMERLY_BANNED),
        st.sampled_from(["该设计", "是", "。", "，", "RCT", "被视为", "研究者", " ", "The trial was called ", "gold standard "]),
    ),
    min_size=1, max_size=12,
).map("".join).filter(lambda text: text.strip())

_NUMBER = st.one_of(
    st.integers(1, 999).map(str),
    st.tuples(st.integers(0, 99), st.integers(1, 99)).map(lambda parts: f"{parts[0]}.{parts[1]}"),
)
_DASH = st.sampled_from(["-", "\u2013", "\u2014", "~", "\u2212"])
_GAP = st.sampled_from(["", " ", "  ", "\u00a0"])
_RATIO_UNIT = st.sampled_from([
    "mg/L", "g/day", "mL/min", "ng/mL", "\u00b5g/mL", "\u03bcg/mL", "mmol/L", "IU/mL", "events/100",
    "mg/kg/day", "cells/\u00b5L", "mm/h",
])
_COMPARATOR = st.sampled_from(["", "<", ">", "\u2264", "\u2265", ">=", "<="])


@st.composite
def _values(draw):
    """A value by format: threshold (comparator + number/range + %, ratio unit or attached symbol), dose, or case count."""
    number = draw(_NUMBER)
    if draw(st.booleans()):
        number += draw(_DASH) + draw(_NUMBER)
    kind = draw(st.sampled_from(["ratio", "percent", "attached", "cases"]))
    gap = draw(_GAP)
    if kind == "ratio":
        return draw(_COMPARATOR) + draw(_GAP) + number + gap + draw(_RATIO_UNIT)
    comparator = draw(st.sampled_from(["<", ">", "\u2264", "\u2265", ">=", "<="]))
    if kind == "percent":
        return comparator + draw(_GAP) + number + gap + "%"
    if kind == "attached":
        return comparator + draw(_GAP) + number + draw(st.sampled_from(["mg", "kg", "ms", "mmHg"]))
    return number + gap + "\u4f8b"


_FILLER = st.text(alphabet="abcdefg hijk", min_size=0, max_size=40)


def _report_files(tmp_path, content, *, records=(), module_outputs=None, direction="Dialysis"):
    report = SimpleNamespace(content=content)
    completed = SimpleNamespace(
        status=TaskStatus.COMPLETED, report=report, module_outputs=module_outputs or {},
        evidence_records=list(records), evidence_stats={}, error_message=None,
    )
    service = SimpleNamespace(
        create_task=AsyncMock(return_value=SimpleNamespace(task_id="task-1")),
        process_task=AsyncMock(return_value=completed),
    )
    receipt = asyncio.run(evimed_runner._analyze_with_service({"researchDirection": direction}, tmp_path, service))
    return receipt, (tmp_path / "research-topic-report.md").read_text(encoding="utf-8")


def _completed(records=(), modules=None):
    return SimpleNamespace(evidence_records=list(records), module_outputs=modules or {})


def _success(module_id, data):
    return ModuleOutput(module_id=module_id, status="success", data=data)


@SETTINGS
@given(prose=_PROSE)
@example(prose="随机对照试验（RCT）是评估因果效应的金标准，必然优于观察性研究；该方案亟需推广。")
@example(prose="Title: First successful implementation — 首次、颠覆、新纪元 (a quotation, not a claim).")
def test_CL_1_CL_2_CL_7_a_correct_sentence_with_a_formerly_banned_word_is_delivered_byte_identical(prose, tmp_path_factory):
    root = tmp_path_factory.mktemp("prose")
    modules = {"M1_PROBLEM_LANDSCAPE": _success("M1_PROBLEM_LANDSCAPE", {"analysis": prose, "list": [prose]})}
    receipt, delivered = _report_files(root, prose, module_outputs=modules)
    assert receipt["status"] == "succeeded"
    assert delivered == prose
    stored = json.loads((root / "module-outputs.json").read_text(encoding="utf-8"))
    assert stored["M1_PROBLEM_LANDSCAPE"]["data"] == {"analysis": prose, "list": [prose]}
    assert receipt["unsupportedValues"] == [] and receipt["notices"] == []


@SETTINGS
@given(text=st.text(max_size=200), artifact=st.text(max_size=80))
@example(text="一致否定 必然 颠覆 新纪元 TODO [repository URL] PMID: abc 优先级评分 0.92 全球首个", artifact="新纪元")
@example(text="   \n", artifact="")
def test_CL_4_CL_5_CL_6_no_input_text_makes_the_release_review_raise_for_wording(text, artifact):
    artifacts = {"M1": {"data": {"analysis": artifact}}}
    if not text.strip():
        with pytest.raises(evimed_runner.ReleaseRefused) as refused:
            evimed_runner._release_review(_completed(), text, "", artifacts)
        assert refused.value.code == "empty_report"
        return
    before = copy.deepcopy(artifacts)
    review = evimed_runner._release_review(_completed(), text, "", artifacts)
    assert set(review) == {"labels", "notices"}
    assert artifacts == before


@SETTINGS
@given(value=_values(), before=_FILLER, after=_FILLER, evidence=st.text(alphabet="abcdefg .", max_size=80))
@example(value="\u2265 35 mg/L", before="threshold", after="stop", evidence="no number here")
@example(value="6 g/day", before="dose", after="x", evidence="")
@example(value="25\u20134 mm/h", before="", after="", evidence="x")
def test_CL_3_a_value_absent_from_every_evidence_text_is_listed_with_its_position_and_the_prose_is_unchanged(
    value, before, after, evidence, tmp_path_factory
):
    value = value.strip()
    prefix, suffix = before + " ", "\u3002" + after
    content = prefix + value + suffix
    records = [LiteratureRecord(id="r1", pmid="1", title=evidence, abstract=evidence)]
    receipt, delivered = _report_files(tmp_path_factory.mktemp("absent"), content, records=records)
    hits = [item for item in receipt["unsupportedValues"] if item["where"] == "report" and item["value"] == value.strip()]
    assert hits and hits[0]["offset"] == len(prefix)
    assert delivered.startswith(content)                      # the prose is unchanged, the note comes after it
    assert delivered[len(content):].lstrip().startswith(evimed_runner.NOTE_MARKER)
    assert value.strip() in delivered[len(content):]


def _variant(value: str, draw_dash: str, gap: str) -> str:
    folded = re.sub(r"[-\u2013\u2014\u2212~]", draw_dash, re.sub(r"\s+", gap, value))
    return folded.replace("\u00b5", "\u03bc") if "\u00b5" in folded else folded


@SETTINGS
@given(value=_values(), dash=_DASH, gap=_GAP, before=_FILLER, after=_FILLER)
@example(value="6 g/day", dash="-", gap="", before="x", after="y")
@example(value="60-90 mL/min", dash="\u2013", gap=" ", before="", after="")
def test_CL_3_a_value_present_in_the_evidence_is_never_listed(value, dash, gap, before, after):
    cited = _variant(value, dash, gap)
    evidence = f"{before} {cited} {after}"
    labels = evimed_runner.release_labels(f"The protocol uses {value}.", {}, evidence)
    assert not [item for item in labels["unsupportedValues"] if item["value"] == value.strip()]


def test_CL_3_a_number_inside_a_longer_number_does_not_support_it():
    labels = evimed_runner.release_labels("Target 5 mg/L.", {}, "Observed 25 mg/L and 1.5 mg/L.")
    assert [item["value"] for item in labels["unsupportedValues"]] == ["5 mg/L"]


def test_CL_3_derived_percentages_are_not_listed_but_percent_thresholds_are():
    labels = evimed_runner.release_labels(
        "The clinical share was 71.9%, while NSE >25% was required.", {}, "No percentage threshold was reported."
    )
    assert [item["value"] for item in labels["unsupportedValues"]] == [">25%"]


def test_CL_3_source_excerpts_and_metadata_of_artifacts_are_never_inspected():
    artifacts = {"M1": {
        "plan": "use a trough above >35 mg/L",
        "supporting_evidence": [{"excerpt": "The source says >35 mg/L verbatim."}],
        "evidence_records": [{"abstract": ">99 mg/L"}],
    }}
    labels = evimed_runner.release_labels("text", artifacts, "nothing")
    assert [(item["value"], item["where"]) for item in labels["unsupportedValues"]] == [(">35 mg/L", "modules.M1.plan")]


def test_CL_3_a_repeated_value_is_listed_once_per_place():
    labels = evimed_runner.release_labels("Cmin 2 mg/L; Cmin 2 mg/L", {}, "No concentration reported")
    assert [item["value"] for item in labels["unsupportedValues"]] == ["2 mg/L"]


def test_CL_3_a_text_without_values_never_normalises_the_evidence(monkeypatch):
    def unexpected(value):
        raise AssertionError("a text with no value normalised the evidence corpus")

    monkeypatch.setattr(evimed_runner, "_value_key", unexpected)
    assert evimed_runner.release_labels("inflammation; network weight: 1", {}, "large evidence corpus")["unsupportedValues"] == []


@SETTINGS
@given(token=st.text(alphabet="0123456789abcxyz_-", min_size=1, max_size=12))
@example(token="123456_7")
@example(token="12a")
def test_T_REGEX_a_pmid_that_is_not_all_digits_is_listed_and_the_prose_is_unchanged(token, tmp_path_factory):
    content = f"The record is PMID: {token} in the matrix."
    receipt, delivered = _report_files(tmp_path_factory.mktemp("pmid"), content)
    listed = [item["value"] for item in receipt["malformedPmids"]]
    assert (token in listed) == (not token.isdigit())
    assert delivered.startswith(content)


@pytest.mark.parametrize("text, field, value", [
    ("Next step: TODO.", "placeholders", "TODO"),
    ("Code at [repository URL] soon.", "placeholders", "[repository URL]"),
    ("**优先级评分**：综合0.92", "uncalibratedScores", "优先级评分**：综合0.92"),
    ("priority_score: 0.92", "uncalibratedScores", "priority_score: 0.92"),
])
def test_CL_4_CL_5_placeholders_and_uncalibrated_scores_are_listed_and_delivered(text, field, value, tmp_path):
    receipt, delivered = _report_files(tmp_path, "# Research agenda\n\n" + text)
    assert [item["value"] for item in receipt[field]] == [value]
    assert text in delivered and receipt["status"] == "succeeded"


def test_T_REGEX_the_note_is_short_and_lists_what_was_found(tmp_path):
    records = [LiteratureRecord(id="r1", pmid="1", title="t", abstract="a")]
    content = "Plan: trough >35 mg/L and PMID: 12a.\n"
    receipt, delivered = _report_files(tmp_path, content, records=records)
    note = delivered[len(content):]
    assert evimed_runner.NOTE_MARKER in note and "待核对数值" in note
    assert ">35 mg/L" in note and "12a" in note
    assert receipt["modules"]["report"]["status"] == "ok"      # labels alone do not degrade the report


def test_T_REGEX_revalidation_replaces_the_note_instead_of_stacking_it(tmp_path):
    records = [LiteratureRecord(id="r1", pmid="1", title="t", abstract="a")]
    content = "Plan: trough >35 mg/L.\n"
    _report_files(tmp_path, content, records=records)
    first = evimed_runner.revalidate_existing(tmp_path, "Dialysis")
    once = (tmp_path / "research-topic-report.md").read_text(encoding="utf-8")
    second = evimed_runner.revalidate_existing(tmp_path, "Dialysis")
    twice = (tmp_path / "research-topic-report.md").read_text(encoding="utf-8")
    assert once == twice and once.count(evimed_runner.NOTE_MARKER) == 1 and once.startswith(content)
    assert [item["value"] for item in second["unsupportedValues"]] == [">35 mg/L"]
    assert first["unsupportedValues"] == second["unsupportedValues"]
    stored = json.loads((tmp_path / "research-topic-run.json").read_text(encoding="utf-8"))
    assert stored["releaseReview"]["unsupportedValues"] == second["unsupportedValues"]


def test_T_REGEX_revalidation_does_not_rewrite_the_modules_or_the_prose(tmp_path):
    prose = "该方案必然颠覆现有范式，是金标准。"
    modules = {"M1_PROBLEM_LANDSCAPE": _success("M1_PROBLEM_LANDSCAPE", {"analysis": prose})}
    _report_files(tmp_path, prose, module_outputs=modules)
    before = (tmp_path / "module-outputs.json").read_text(encoding="utf-8")
    result = evimed_runner.revalidate_existing(tmp_path, "Dialysis")
    assert (tmp_path / "module-outputs.json").read_text(encoding="utf-8") == before
    assert (tmp_path / "research-topic-report.md").read_text(encoding="utf-8") == prose
    assert result["status"] == "succeeded" and result["notices"] == []


def test_CL_4_CL_6_only_missing_substance_ends_the_run_and_it_has_a_code():
    with pytest.raises(evimed_runner.ReleaseRefused) as empty:
        evimed_runner._release_review(_completed(), "  ", "")
    assert empty.value.code == "empty_report"
    no_opportunity = _completed(modules={
        "M5_BREAKTHROUGH_OPPORTUNITY": _success("M5_BREAKTHROUGH_OPPORTUNITY", {"opportunities": []})
    })
    with pytest.raises(evimed_runner.ReleaseRefused) as refused:
        evimed_runner._release_review(no_opportunity, "A report with words.", "")
    assert refused.value.code == "no_traceable_opportunity"


def test_CL_4_CL_6_structural_defects_are_notices_and_degrade_the_ledger_without_withholding():
    record = LiteratureRecord(id="p1", pmid="42", title="t", abstract="a")
    modules = {
        "M4_SCIENTIFIC_CONTRADICTION": _success("M4_SCIENTIFIC_CONTRADICTION", {"identified_contradictions": [
            {"contradiction_id": "C1", "title": "冲突", "evidence_A_pmids": ["42"], "evidence_B_pmids": ["99"]},
        ]}),
        "M5_BREAKTHROUGH_OPPORTUNITY": _success("M5_BREAKTHROUGH_OPPORTUNITY", {"opportunities": [
            {"opportunity_id": "BOM1", "title": "x", "evidence_pmids": ["42"], "support_level": "direct",
             "support_rationale": "r"},
        ]}),
        "M6_RESEARCH_AGENDA": _success("M6_RESEARCH_AGENDA", {"research_topics": []}),
    }
    completed = _completed([record], modules)
    review = evimed_runner._release_review(completed, "A report.", "")
    codes = {notice["code"] for notice in review["notices"]}
    assert {"contradiction_pmid_not_retrieved", "contradiction_unlabeled", "agenda_not_one_to_one"} <= codes
    completed.blueprint = None
    ledger = evimed_runner._module_ledger(completed, [record], review)
    assert ledger["report"]["status"] == "degraded" and "agenda_not_one_to_one" in ledger["report"]["reason"]
    assert evimed_runner._degraded(ledger)
    clean = evimed_runner._module_ledger(completed, [record], {"labels": review["labels"], "notices": []})
    assert clean["report"]["status"] == "ok"


def test_CL_10_the_release_review_does_not_read_populations_off_titles():
    """Whether a record fits the population is the relevance judge's reading; the review has no word list for it."""
    child = LiteratureRecord(id="p1", pmid="7", title="Vancomycin in children", abstract="Pediatric patients were studied.")
    review = evimed_runner._release_review(_completed([child]), "A report.", "adults with sepsis")
    assert review["notices"] == []


# ---- the module validators keep the model's text

_OPPORTUNITY_TEXT = st.lists(
    st.sampled_from(list(_FORMERLY_BANNED) + ["降低30%", "120例", "PMID 420001", "deep Q网络", "铁死亡"]), min_size=1, max_size=6,
).map("".join)


@SETTINGS
@given(innovation=_OPPORTUNITY_TEXT, pathway=_OPPORTUNITY_TEXT, clinical=_OPPORTUNITY_TEXT)
@example(innovation="首次用deep Q网络改写指南", pathway="使用既有样本训练模型（120例）。", clinical="将风险降低30%，并提前48小时预警。")
def test_CL_7_the_opportunity_validator_does_not_rewrite_the_models_text(innovation, pathway, clinical):
    records = [_record("42", pmid="420001", source="pubmed")]
    raw = {
        "opportunity_id": "BOM1", "title": "强化学习闭环自适应给药", "evidence_pmids": ["420001"],
        "support_level": "indirect", "scientific_innovation": innovation, "validation_pathway": pathway,
        "expected_impact": {"clinical": clinical},
    }
    [item] = M5_BreakthroughOpportunityModule._validate_opportunities([copy.deepcopy(raw)], records)
    assert item["scientific_innovation"] == innovation
    assert item["validation_pathway"] == pathway
    assert item["expected_impact"] == {"clinical": clinical}
    assert item["support_level"] == "indirect"


def test_CL_8_CL_9_support_follows_the_models_own_declaration_and_speculation_is_labelled():
    records = [_record("42", pmid="420001", source="pubmed")]
    validated = M5_BreakthroughOpportunityModule._validate_opportunities(
        [
            {"opportunity_id": "BOM1", "title": "Causal validation", "evidence_pmids": ["420001"], "support_level": "direct"},
            {"opportunity_id": "BOM2", "title": "肠-肾轴机制", "evidence_pmids": ["420001"], "support_level": "direct",
             "missing_evidence_concepts": ["肠-肾轴"], "validation_pathway": "队列研究。"},
            {"opportunity_id": "BOM3", "title": "New biomarker", "evidence_pmids": ["420001"], "support_level": "bogus"},
        ],
        records,
    )
    assert [item["opportunity_id"] for item in validated] == ["BOM1", "BOM2", "BOM3"]   # nothing is dropped for its wording
    assert validated[0]["support_level"] == "direct" and validated[0]["support_rationale"]
    assert validated[1]["support_level"] == "speculative" and validated[1]["title"].startswith("待验证假说：")
    assert validated[1]["validation_pathway"].startswith("队列研究。")
    assert validated[2]["support_level"] == "indirect"
    assert all("priority_score" not in item for item in validated)


def test_CL_9_an_unknown_narrative_pmid_is_listed_and_the_opportunity_is_kept():
    records = [_record("42", pmid="420001", source="pubmed"), _record("43", pmid="430001", source="pubmed")]
    [item] = M5_BreakthroughOpportunityModule._validate_opportunities(
        [{
            "opportunity_id": "BOM1", "title": "多中心验证", "evidence_pmids": ["420001"],
            "validation_pathway": "使用PMID 430001数据，并参照PMID 999999。",
        }],
        records,
    )
    assert item["evidence_pmids"] == ["420001", "430001"]
    assert item["unknown_narrative_pmids"] == ["999999"]
    assert "999999" in item["validation_pathway"]


def test_T_REGEX_an_opportunity_with_no_retrieved_evidence_is_still_dropped():
    records = [_record("42", pmid="420001", source="pubmed")]
    assert M5_BreakthroughOpportunityModule._validate_opportunities(
        [{"opportunity_id": "BOM1", "title": "x", "evidence_pmids": ["999999"]}], records
    ) == []


@SETTINGS
@given(innovation=_OPPORTUNITY_TEXT, title=_OPPORTUNITY_TEXT)
def test_CL_7_the_topic_validator_does_not_rewrite_the_models_text(innovation, title):
    [topic] = M6_ResearchAgendaModule._validate_topics(
        [{"title": title, "source_opportunity_id": "BOM1", "innovation_points": [innovation], "timeline": innovation}],
        [{"opportunity_id": "BOM1", "title": "t", "evidence_pmids": ["42"], "support_level": "indirect"}],
    )
    assert topic["title"] == title
    assert topic["innovation_points"] == [innovation]
    assert topic["timeline"].endswith(innovation)
