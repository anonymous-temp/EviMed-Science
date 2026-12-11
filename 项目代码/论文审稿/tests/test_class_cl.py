"""Properties of the words-never-decide class for the peer-review engine (audit R-CLASS, CL-19 … CL-23).

The engine does not read wording: a manuscript is not accused of missing ethics approval because a word is
absent, a checklist item is not "confidently absent" because English question words are absent from a Chinese
text, a report outline is not picked by a substring of a study type, findings are not sorted by words of the
model's prose, and the evaluator is not shown only the paragraphs that contain a keyword. The model client is
a fake; nothing touches a network.
"""

import asyncio
from types import SimpleNamespace

from hypothesis import example, given, settings, strategies as st

from src.agents.document_analyzer import DocumentAnalyzerAgent
from src.agents.editor_synthesizer import EditorSynthesizerAgent
from src.agents.integrity_guard import IntegrityEthicsGuard
from src.agents.methodology_reviewer import MaterialEngineAgent, MethodologyReviewerAgent
from src.agents.narrative_generator import NarrativeReportGenerator
from src.schemas.document_ir import DocumentIR, SectionText
from src.schemas.plan_retrieve_argue import MaterialStatus
from src.schemas.review_state import SecurityAlertType
from src.schemas.rubric import (
    BlockReviewResult,
    ItemStatus,
    RubricItem,
    RubricItemOutputSchema,
    SeverityLevel,
    VerdictType,
)

# Ordinary manuscript words, English and Chinese, none of them an injection phrase or an invisible character.
WORDS = st.sampled_from([
    "patients", "participants", "subjects", "human", "trial", "clinical study", "approved by the IRB of X Hospital (No. 2021-07)",
    "经医院伦理委员会批准", "患者均签署知情同意书", "随机分组", "allocated by a computer-generated sequence",
    "metabolic syndrome cross-sectional study", "Retrospective cohort study in Taiwan", "AI", "tripod",
])
TEXT = st.lists(WORDS, min_size=1, max_size=8).map(" ".join)


# ----------------------------------------------------------------------------- CL-19

@settings(max_examples=200, deadline=None)
@given(text=TEXT)
@example(text="Patients were approved by the IRB of X Hospital (No. 2021-07).")
@example(text="经医院伦理委员会批准，患者均签署知情同意书。")
def test_CL_19_no_absent_word_makes_an_ethics_alert(text):
    alerts = asyncio.run(IntegrityEthicsGuard().check(text))
    assert SecurityAlertType.ETHICS_MISSING not in {alert.alert_type for alert in alerts}
    assert alerts == []
    assert not hasattr(IntegrityEthicsGuard(), "_check_ethics_compliance")


# ----------------------------------------------------------------------------- CL-20

def _item():
    return RubricItem(
        item_id="CONSORT_8a", checklist_name="CONSORT 2010", item_number="8a",
        question="Was the randomization sequence generation method described?",
        evaluation_criteria="The method used to generate the random allocation sequence is stated.",
        evidence_location_hint="methods.randomization",
    )


def _agent(spans):
    agent = MaterialEngineAgent.__new__(MaterialEngineAgent)
    agent.evidence_retriever = SimpleNamespace(retrieve=lambda **kwargs: (spans, SimpleNamespace()))
    return agent


def _status(document_ir):
    focus = SimpleNamespace(evidence_slots=["methods.randomization"])
    material = asyncio.run(_agent([])._gather_material_for_item(_item(), document_ir, focus))
    return material.status


@settings(max_examples=100, deadline=None)
@given(text=TEXT, put_in_fulltext=st.booleans())
@example(text="经医院伦理委员会批准，患者均签署知情同意书。随机分组", put_in_fulltext=True)
def test_CL_20_nothing_retrieved_is_not_found_whatever_the_language_of_the_text(text, put_in_fulltext):
    if put_in_fulltext:
        document_ir = DocumentIR(fulltext=text)
    else:
        document_ir = DocumentIR()
        document_ir.methods.full_text = SectionText(text=[text])
    # English question words are never looked for in the text: the status is the retriever's result.
    assert _status(document_ir) == MaterialStatus.NOT_FOUND


def test_CL_20_a_manuscript_with_no_text_is_unclear_not_confidently_absent():
    assert _status(DocumentIR()) == MaterialStatus.UNCLEAR


def test_CL_20_the_keyword_confirmation_is_gone():
    assert not hasattr(MaterialEngineAgent, "_confirm_not_found")


# ----------------------------------------------------------------------------- CL-21

def test_CL_21_no_substring_of_a_study_type_picks_an_outline():
    assert not hasattr(NarrativeReportGenerator, "_get_report_outline")


# ----------------------------------------------------------------------------- CL-22

def _finding(item_id, detail, severity=SeverityLevel.MAJOR):
    return RubricItemOutputSchema(
        item_id=item_id, status=ItemStatus.COMPLETED, verdict=VerdictType.FAIL, confidence=0.8,
        severity=severity, missing_detail=detail,
    )


@settings(max_examples=200, deadline=None)
@given(detail=TEXT, severity=st.sampled_from([SeverityLevel.CRITICAL, SeverityLevel.MAJOR]))
@example(detail="the abstract does not report the sample size", severity=SeverityLevel.MAJOR)
@example(detail="随机化方法未描述", severity=SeverityLevel.MAJOR)
def test_CL_22_a_finding_goes_where_its_rubric_id_puts_it_not_where_its_prose_does(detail, severity):
    editor = EditorSynthesizerAgent.__new__(EditorSynthesizerAgent)
    scores = SimpleNamespace(rigor=50, reporting=50)
    for item_id, family in (("consort_item_8a_randomization", "methodological"), ("consort_item_1b_reporting", "reporting")):
        block = BlockReviewResult(block_id="b", block_name="b", results=[_finding(item_id, detail, severity)])
        for language in ("zh", "en"):
            text = editor._generate_methodology_assessment([block], scores, 1, 0, language)
            snippet = detail[:100]
            assert (snippet in text) is True, "a critical/major finding with a detail is never dropped from both paragraphs"
            marker = {
                ("methodological", "zh"): "主要方法学问题包括", ("methodological", "en"): "Key methodological concern",
                ("reporting", "zh"): "主要撰写规范问题", ("reporting", "en"): "Key reporting concern",
            }[(family, language)]
            assert marker in text
    # The same classification feeds the editor's two lists.
    assert editor._issue_family(_finding("consort_item_8a_randomization", detail)) == "methodological"
    assert editor._issue_family(_finding("x_reporting_1", detail)) == "reporting"


# ----------------------------------------------------------------------------- CL-23

@settings(max_examples=200, deadline=None)
@given(paragraphs=st.lists(TEXT, min_size=1, max_size=8), keywords=st.lists(st.sampled_from(["random", "allocation", "blind"]), min_size=1, max_size=3))
@example(paragraphs=["Patients were allocated by a computer-generated sequence.", "随机分组", "other"], keywords=["random"])
def test_CL_23_a_subsection_slot_holds_every_paragraph_of_its_section(paragraphs, keywords):
    analyzer = DocumentAnalyzerAgent.__new__(DocumentAnalyzerAgent)
    text = "\n\n".join(paragraphs)
    subsection = analyzer._extract_subsection(text, keywords)
    assert sorted(subsection.split("\n\n")) == sorted(paragraphs)
    # Keyword paragraphs come first (an ordering hint only).
    parts = subsection.split("\n\n")
    flags = [any(k in p.lower() for k in keywords) for p in parts]
    assert flags == sorted(flags, reverse=True)


@settings(max_examples=100, deadline=None)
@given(paragraphs=st.lists(TEXT, min_size=1, max_size=6))
def test_CL_23_the_evaluator_reads_the_manuscript_text_when_the_exact_section_is_short(paragraphs):
    reviewer = MethodologyReviewerAgent.__new__(MethodologyReviewerAgent)
    document_ir = DocumentIR()
    document_ir.methods.full_text = SectionText(text=list(paragraphs))
    item = _item()
    context, quality, strategy = reviewer._get_evidence_context(item, document_ir, None)
    assert quality == "full_text" and strategy == "full_text_scan"
    assert all(paragraph[:50] in context for paragraph in paragraphs)
    assert not hasattr(MethodologyReviewerAgent, "_fuzzy_match_section")
