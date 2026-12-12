"""Properties of the CL-* class, second pass (CL2-*): the repair chain, the PICO match, the citations.

Each property fails on the code of 2026-12-11 morning (the repair chain of ``validate_and_repair_manuscript``,
the word-table PICO match, the keyword citation backfill, the phrase tables of the polish pass) and holds now:
a correct sentence is delivered unchanged, nothing is excluded without being counted, no wording makes a run
fail.
"""
from __future__ import annotations

import re
from types import SimpleNamespace

from hypothesis import example, given, settings, strategies as st

from new_meta.agents.writing_agent import WritingAgent
from new_meta.core import manuscript_facts
from new_meta.core.analysis_set import is_protocol_primary_stratum, recommend_analysis_set_candidate, recommendation_basis
from new_meta.core.evidence_gate import EvidenceGate, GateResult
from new_meta.core.manuscript_facts import validate_and_repair_manuscript
from new_meta.core.manuscript_polish import polish_manuscript_text
from new_meta.core.outcome_mapping import mapping_summary, mapping_warnings
from new_meta.core.pico_judgement import (
    MATCH,
    MISMATCH,
    UNJUDGED,
    UNVERIFIED_MISMATCH,
    judgement_state,
    judgement_summary,
    judgement_warnings,
    verify_judgements,
)
from new_meta.schemas.analysis_set import AnalysisSetCandidate
from new_meta.schemas.protocol import PICO, ResearchProtocol
from new_meta.schemas.study import ExtractedStudy, OutcomeData, StudyCharacteristics

SETTINGS = settings(max_examples=200, deadline=None)

WORDS = st.sampled_from([
    "trial", "patients", "mortality", "the", "of", "was", "reported", "pain", "oncology", "response", "ward",
    "workflow", "pipeline", "audit", "automated", "reviewers", "registered", "limited", "evidence", "heterogeneity",
    "low", "publication", "bias", "Egger", "pooled", "certainty", "source", "records", "screened", "software",
])
SENTENCE = st.lists(WORDS, min_size=3, max_size=12).map(lambda w: " ".join(w).capitalize() + ".")
# sentences the repair chain used to rewrite, delete or refuse; each is a correct sentence of a manuscript
OLD_TRIGGERS = st.sampled_from([
    "Two independent reviewers screened the records and a third reviewer resolved disagreements.",
    "The review was prospectively registered (PROSPERO CRD42023412345).",
    "Heterogeneity was low (I² = 0%) across the two trials.",
    "Publication bias was assessed with Egger's test and no evidence of small-study effects was found.",
    "The evidence remains limited and further validation is needed.",
    "Statistical analyses were conducted using Python with a custom meta-analysis engine.",
    "This review used an automated system with self-verification and an audit trail.",
    "Of 120 studies screened, 12 met criteria and 5 contributed analyzable data to the primary analysis.",
    "The total sample size of the included eligible RCTs was not fully reported (NR).",
    "Records were screened using automated matching and source-location verification.",
    "The optimal information size (OIS) was not reached; Total N = 410.",
    "A previous review included 5400 participants in the primary analysis.",
    "Searches covered PubMed and an internal literature database.",
    "The pooled results were limited by the number of trials.",
    "This may be due to the higher baseline risk.",
    "In this study the intervention was associated with a lower risk of death.",
    "注意：证据仍有限，尚需进一步验证。",
    "我们按预设方案完成筛选，并保留裁决资料供作者复核。",
])
TEXT = st.lists(st.one_of(SENTENCE, OLD_TRIGGERS), min_size=1, max_size=3).map(" ".join)

FACT_TABLES = st.sampled_from([
    {},
    {"primary_effect": {"n_studies": 2}, "studies": {"primary_analysis_count": 2}},
    {
        "report_type": "meta",
        "primary_effect": {"n_studies": 2, "pooled_effect": 0.8, "ci_lower": 0.6, "ci_upper": 1.1, "effect_measure": "RR"},
        "primary_population": {"selected_total_participants": 900},
        "grade": {"outcomes": [{"certainty": "high", "domains": [{"domain": "imprecision", "rating": "no concern"}]}]},
        "prisma": {"title_abstract_screened": 120, "full_text_assessed": 12, "studies_included": 5},
    },
])


# ---------------------------------------------------------------------------------------------
# CL2-1 .. CL2-3: the repair chain delivers the writer's words
# ---------------------------------------------------------------------------------------------

@SETTINGS
@given(text=TEXT, facts=FACT_TABLES)
@example(text="Two independent reviewers screened the records and a third reviewer resolved disagreements.", facts={})
@example(text="Heterogeneity was low (I² = 0%) across the two trials.", facts={"primary_effect": {"n_studies": 2}})
@example(text="This review used an automated system with self-verification and an audit trail.", facts={})
def test_CL2_1_correct_sentences_pass_the_fact_repair_chain_unchanged(text, facts):
    manuscript = f"## Methods\n\n{text}\n"
    repaired, report = validate_and_repair_manuscript(manuscript, facts)
    # nothing the writer wrote is rewritten, cut or replaced: only a number the fact table fixes may be restored
    assert repaired.strip() == manuscript.strip() or re.sub(r"\d", "0", repaired) == re.sub(r"\d", "0", manuscript)
    assert not [issue for issue in report["issues"] if issue["severity"] == "fixed" and issue["kind"] not in {
        "arm_event_denominator_mismatch"}]


@SETTINGS
@given(text=TEXT, facts=FACT_TABLES)
@example(text="In this study the intervention was associated with a lower risk of death.", facts={"primary_effect": {"n_studies": 2}})
def test_CL2_2_no_wording_makes_the_manuscript_fail_validation(text, facts):
    _, report = validate_and_repair_manuscript(f"## Results\n\n{text}\n", facts)
    assert report["passed"] is True
    assert not [issue for issue in report["issues"] if issue["severity"] == "error"]


@SETTINGS
@given(other=st.floats(min_value=0.05, max_value=3.0).map(lambda v: round(v, 2)))
@example(other=0.55)
def test_CL2_3_only_a_sentence_with_the_reviews_own_pooled_numbers_loses_its_citation(other):
    facts = {"primary_effect": {"effect_measure": "RR", "pooled_effect": 0.81, "ci_lower": 0.7, "ci_upper": 0.93}}
    own = "The pooled RR was 0.81 (95% CI 0.70 to 0.93) [1]."
    trial = f"The trial reported an RR of {other:.2f} (95% CI 0.10 to 4.00) [2]."
    repaired, _ = validate_and_repair_manuscript(f"## Results\n\n{own}\n\n{trial}\n", facts)
    assert "RR was 0.81 (95% CI 0.70 to 0.93)." in repaired and "0.93) [1]" not in repaired
    assert trial in repaired


@SETTINGS
@given(events=st.integers(1, 90), arm_total=st.integers(100, 900))
@example(events=12, arm_total=340)
def test_CL2_1b_an_arm_denominator_the_fact_table_fixes_is_restored_and_no_word_changes(events, arm_total):
    facts = {"primary_population": {
        "selected_events_intervention": events, "selected_total_intervention": arm_total + 7,
        "selected_events_control": events + 1, "selected_total_control": arm_total + 9,
    }}
    text = f"## Results\n\nThere were {events}/{arm_total} events in the intervention group.\n"
    repaired, report = validate_and_repair_manuscript(text, facts)
    assert f"{events}/{arm_total + 7:,} events in the intervention group" in repaired
    assert re.sub(r"[\d,/]+", "N", repaired) == re.sub(r"[\d,/]+", "N", text)
    assert any(issue["kind"] == "arm_event_denominator_mismatch" for issue in report["issues"])


def test_CL2_1c_a_reference_to_an_undefined_table_is_labelled_and_the_sentence_stays():
    text = "## Results\n\nSee Table 7 for the arm-level counts. The trial was large.\n"
    repaired, report = validate_and_repair_manuscript(text, {})
    assert repaired == text
    assert any(issue["kind"] == "missing_table_reference" and issue["severity"] == "warning" for issue in report["issues"])
    assert report["passed"] is True


def test_CL2_1d_only_the_pipelines_own_ids_are_replaced():
    text = "## Results\n\nThe direct_eligible_rct set and the direct eligible studies were both described.\n"
    repaired, _ = validate_and_repair_manuscript(text, {})
    assert "eligible RCT set" in repaired
    assert "direct eligible studies" in repaired  # a phrase of the writer is not an id


def test_CL2_1e_the_repair_family_is_gone():
    gone = [
        "_repair_publication_tone", "_repair_process_framed_discussion", "_repair_publication_process_notes",
        "_repair_mechanical_publication_phrases", "_repair_reviewer_claims", "_repair_registration_claims",
        "_repair_search_source_claims", "_repair_publication_bias_claims", "_repair_low_k_heterogeneity_claims",
        "_repair_grade_certainty_limit_language", "_repair_grade_reader_language", "_repair_prisma_summary",
        "_repair_primary_availability_claims", "_repair_nr_total_sample_claims", "_repair_patient_total_claims",
        "_repair_non_publication_quantitative_claims", "_repair_artifact_reference_mismatches",
        "_repair_non_primary_study_label_claims", "_repair_statistical_test_artifacts",
        "_repair_overlong_interpretive_sentences", "_detect_publication_contract_violations",
        "PUBLICATION_TONE_PATTERNS", "DISCUSSION_PROCESS_PATTERNS",
    ]
    assert [name for name in gone if hasattr(manuscript_facts, name)] == []


@SETTINGS
@given(claimed=st.integers(100, 9000))
@example(claimed=5400)
def test_CL2_1f_a_participant_total_that_differs_is_labelled_and_never_substituted(claimed):
    facts = {"primary_population": {"selected_total_participants": 900}}
    text = f"## Results\n\nThe primary analysis included {claimed} participants in the cited earlier review.\n"
    repaired, report = validate_and_repair_manuscript(text, facts)
    assert repaired == text
    assert report["passed"] is True


def test_CL2_1g_the_table_one_comparator_is_never_guessed():
    facts = {"study_cards": [{"display_name": "Smith 2020", "counts": {
        "total_intervention": 50, "total_control": 50, "events_intervention": 5, "events_control": 9,
    }, "source_quote": "versus placebo capsules", "effect": 0.5, "weight": 100.0}],
        "primary_effect": {"effect_measure": "RR"}}
    text = "## Results\n\n### Table 1. Characteristics\n\n| Study | Not reported |\n"
    repaired, _ = validate_and_repair_manuscript(text, facts)
    row = next(line for line in repaired.splitlines() if line.startswith("| Smith 2020"))
    assert row.count("Not reported") == 3 and "Placebo" not in row


# ---------------------------------------------------------------------------------------------
# CL2-4: the guards of the writing agent and the polish pass change no word
# ---------------------------------------------------------------------------------------------

@SETTINGS
@given(text=TEXT)
@example(text="Statistical analyses were conducted using Python with a custom meta-analysis engine.")
def test_CL2_4_the_post_write_guards_leave_statistics_and_software_sentences_alone(text):
    writer = WritingAgent(narrative_mode=False)
    sentence = f"Hemoglobin decreased by 5 and {text} The Fisher exact p = 1.000."
    manuscript = f"## Results\n\n{sentence}\n"
    assert writer._fix_statistical_expressions(manuscript) == manuscript
    assert writer._label_statistical_placeholders(manuscript) == manuscript
    assert not [item for item in writer._manuscript_label_records() if item["kind"] == "statistical_placeholder"]


def test_CL2_4b_a_placeholder_p_value_is_labelled_not_edited_and_p_zero_keeps_its_number_format():
    writer = WritingAgent(narrative_mode=False)
    text = "## Results\n\nThe p value was p=0.0 for the primary outcome and p=1.0000 in the table.\n"
    assert writer._fix_statistical_expressions(text) == text.replace("p=0.0 ", "p<0.001 ")
    assert writer._label_statistical_placeholders(text) == text
    assert [item["value"] for item in writer._manuscript_label_records()] == ["p=1.0000"]


def test_CL2_4c_a_narrative_title_is_not_rewritten_and_the_unit_note_is_not_inserted():
    writer = WritingAgent(narrative_mode=True)
    assert not hasattr(writer, "_enforce_narrative_title")
    assert not hasattr(writer, "_remove_fabricated_software_claims")
    assert not hasattr(writer, "_clean_placeholder_statistics")


@SETTINGS
@given(text=TEXT)
@example(text="It is important to note that the pooled OR was 0.66 (95% CI 0.53 to 0.82) [1].")
def test_CL2_4d_polish_without_a_model_leaves_every_word_as_written(text):
    manuscript = f"# Title\n\n## Discussion\n\nIt is important to note that {text} 值得注意的是，综上所述，总体而言。\n"
    polished, report = polish_manuscript_text(manuscript, enabled=True)
    assert polished == manuscript
    assert report["accepted_edit_count"] == 0


@SETTINGS
@given(text=TEXT)
def test_CL2_4e_the_post_polish_citation_audit_never_edits_the_text(text, tmp_path_factory):
    from new_meta import main as main_module
    from new_meta.core.project import Project

    project = Project("cl2-audit", output_dir=tmp_path_factory.mktemp("cl2"))
    manuscript = f"# Title\n\n## Introduction\n\n{text}\n\n## References\n\n[1] Example reference.\n"
    updated, summary = main_module._apply_post_polish_citation_audit_backfill(project, manuscript)
    assert updated.strip() == manuscript.strip()
    assert summary["applied"] is False


def test_CL2_4f_a_section_without_a_citation_is_labelled_and_nothing_is_added():
    writer = WritingAgent(narrative_mode=False)
    manuscript = "## Introduction\n\nTrials differ in design.\n\n## Discussion\n\nCited sentence [1].\n"
    assert writer._label_sections_without_citations(manuscript) == manuscript
    labels = [item for item in writer._manuscript_label_records() if item["kind"] == "sections_without_citations"]
    assert labels and labels[0]["sections"] == ["Introduction"]


def test_CL2_4g_the_keyword_citation_backfill_is_gone():
    gone = [
        "_backfill_publication_inline_citations", "_backfill_citation_audit_recommendations",
        "_cap_dominant_primary_trial_citations", "_cap_excessive_global_citation_density",
        "_limit_repeated_large_citation_clusters", "_smooth_mechanical_citation_density",
        "_claim_specific_reference_numbers", "_fallback_citation_for_heading", "_ensure_publication_citation_density",
    ]
    assert [name for name in gone if hasattr(WritingAgent, name)] == []


# ---------------------------------------------------------------------------------------------
# CL2-5 .. CL2-7: whether a study matches the protocol is the extraction model's judgement
# ---------------------------------------------------------------------------------------------

def _protocol() -> ResearchProtocol:
    return ResearchProtocol(
        research_question="tranexamic acid in total knee arthroplasty",
        pico=PICO(population="adults undergoing total knee arthroplasty", intervention="tranexamic acid",
                  comparator="placebo", outcome_primary="blood loss",
                  outcomes_secondary=["transfusion rate"]),
        effect_measure="MD",
    )


def _study(study_id, population="x", intervention="y", **judgement) -> ExtractedStudy:
    return ExtractedStudy(
        characteristics=StudyCharacteristics(
            study_id=study_id, pmid=study_id, authors=["Smith A"], year=2020, study_design="randomized controlled trial",
            population_description=population, intervention_description=intervention, **judgement,
        ),
        outcomes=[OutcomeData(outcome_name="blood loss", outcome_type="continuous", protocol_outcome_ref="primary")],
    )


TEXTS = st.text(alphabet="abcdefghijklmnopqrstuvwxyz 0123456789,-/()", min_size=1, max_size=60)


@SETTINGS
@given(population=TEXTS, intervention=TEXTS)
@example(population="全膝关节置换术成人", intervention="氨甲环酸静脉注射")
@example(population="children with asthma", intervention="salbutamol")
def test_CL2_5_a_study_is_never_moved_by_comparing_its_texts_with_the_protocols(population, intervention):
    gate = EvidenceGate(_protocol())
    study = _study("1", population, intervention)
    flags, classes = [], {"1": "direct_eligible_rct"}
    gate._check_pico_match([study], flags, classes)
    assert classes["1"] == "direct_eligible_rct"  # no judgement: not moved, and listed
    assert {flag.flag_type for flag in flags} == {"pico_population_unjudged", "pico_intervention_unjudged"}


@SETTINGS
@given(quote_in_paper=st.booleans(), dimension=st.sampled_from(["population", "intervention"]))
@example(quote_in_paper=True, dimension="population")
@example(quote_in_paper=False, dimension="intervention")
def test_CL2_6_only_a_mismatch_whose_passage_is_in_the_paper_moves_a_study(quote_in_paper, dimension):
    quote = "enrolled children aged 6 to 12 with asthma"
    paper = "Methods. We " + (quote if quote_in_paper else "did something else") + ". Results follow."
    study = _study("1", **{f"{dimension}_match": "mismatch", f"{dimension}_match_quote": quote})
    verify_judgements(study.characteristics, paper, lambda text, q: (text.find(q), q))
    state = judgement_state(study.characteristics, dimension)
    assert state == (MISMATCH if quote_in_paper else UNVERIFIED_MISMATCH)
    gate = EvidenceGate(_protocol())
    flags, classes = [], {"1": "direct_eligible_rct"}
    gate._check_pico_match([study], flags, classes)
    assert (classes["1"] == "indirect_clinical") == quote_in_paper
    assert any(flag.flag_type in {"pico_mismatch", f"pico_{dimension}_mismatch_unverified"} for flag in flags)


@SETTINGS
@given(states=st.lists(st.sampled_from(["match", "uncertain", "mismatch", ""]), min_size=0, max_size=12))
@example(states=["", "", "mismatch", "match"])
def test_CL2_7_every_study_is_counted_in_exactly_one_state_and_listed_when_it_is_not_a_match(states):
    studies = []
    for index, status in enumerate(states):
        study = _study(str(index), population_match=status)
        if status == "mismatch":
            study.characteristics.population_match_verified = index % 2 == 0
        studies.append(study)
    summary = judgement_summary(studies, label=lambda study: study.characteristics.study_id)
    counts = summary["population"]["counts"]
    assert sum(counts.values()) == len(studies)
    listed = [name for names in summary["population"]["studies"].values() for name in names]
    assert len(listed) == len(studies) - counts[MATCH]
    assert counts[UNJUDGED] == states.count("")
    if counts[UNJUDGED]:
        assert any("no population judgement" in sentence for sentence in judgement_warnings(summary))


@SETTINGS
@given(refs=st.lists(st.sampled_from(["primary", "secondary_1", "other", "", "secondary_9"]), min_size=0, max_size=6))
def test_CL2_7b_rows_without_a_mapping_are_a_counted_state_in_the_result_and_the_warnings(refs):
    studies = []
    for index, ref in enumerate(refs):
        studies.append(ExtractedStudy(
            characteristics=StudyCharacteristics(study_id=str(index), pmid=str(index), authors=["A"], year=2020),
            outcomes=[OutcomeData(outcome_name=f"row {index}", protocol_outcome_ref=ref)],
        ))
    summary = mapping_summary(studies, _protocol(), label=lambda study: study.characteristics.study_id)
    unmapped = [index for index, ref in enumerate(refs) if ref in {"", "secondary_9"}]
    assert summary["studies_with_unmapped_rows"] == [str(index) for index in unmapped]
    assert summary["unmapped_row_count"] == len(unmapped)
    assert bool(mapping_warnings(summary)) == bool(unmapped)


def test_CL2_7c_the_gate_result_carries_both_counted_states():
    studies = [_study("1"), _study("2", population_match="match", intervention_match="match")]
    result = EvidenceGate(_protocol()).evaluate(studies)
    assert isinstance(result, GateResult)
    assert result.pico_judgement["population"]["counts"][UNJUDGED] == 1
    assert result.pico_judgement["population"]["counts"][MATCH] == 1
    assert result.outcome_mapping["studies"] == 2


def test_CL2_7d_the_synonym_tables_and_the_word_comparison_are_gone():
    import new_meta.core.evidence_gate as gate_module

    for name in ("_DISEASE_SYNONYMS", "_INTERVENTION_SYNONYMS", "_population_disease_match", "_intervention_class_match",
                 "check_intervention_compatibility", "_SKIP_WORDS", "_DRUG_CLASS_SUFFIXES"):
        assert not hasattr(gate_module, name)
    assert not hasattr(gate_module, "SequenceMatcher")


# ---------------------------------------------------------------------------------------------
# CL2-8: the analysis set recommendation follows the mapped primary outcome, not a name similarity
# ---------------------------------------------------------------------------------------------

class _ProjectWithProtocol:
    def __init__(self, primary):
        self._protocol = {"pico": {"outcome_primary": primary}}

    def load_json(self, name, subdir=None):
        return self._protocol


def _candidate(index: int, name: str, studies: int, subgroup: str = "") -> AnalysisSetCandidate:
    return AnalysisSetCandidate(
        candidate_id=f"{index:064x}", outcome_id=f"o{index}", outcome_name=name, outcome_type="continuous",
        effect_measure="MD", result_ids=[f"r{index}"], study_ids=[f"s{i}" for i in range(studies)], subgroup=subgroup,
    )


@SETTINGS
@given(sizes=st.lists(st.integers(1, 9), min_size=2, max_size=5), exact_at=st.integers(0, 4))
@example(sizes=[9, 3, 2], exact_at=2)
def test_CL2_8_the_stratum_that_reports_the_primary_outcome_wins_whatever_the_other_names_resemble(sizes, exact_at):
    primary = "Blood Loss"
    exact_at = exact_at % len(sizes)
    names = ["blood loss at 24 hours", "Blood loss (mL)", "total blood loss postoperative", "blood", "loss of blood"]
    candidates = [
        _candidate(i, primary if i == exact_at else names[i % len(names)], size) for i, size in enumerate(sizes)
    ]
    project = _ProjectWithProtocol(primary)
    chosen = recommend_analysis_set_candidate(project, candidates)
    assert chosen.outcome_name == primary
    assert is_protocol_primary_stratum(project, chosen)
    assert recommendation_basis(project, candidates) == "protocol_primary_outcome"


@SETTINGS
@given(sizes=st.lists(st.integers(1, 9), min_size=2, max_size=5))
def test_CL2_8b_with_no_mapped_stratum_the_choice_ignores_every_name_and_says_so(sizes):
    names = ["blood loss at 24 hours", "Blood loss (mL)", "total blood loss postoperative", "blood", "loss of blood"]
    first = [_candidate(i, names[i % len(names)], size) for i, size in enumerate(sizes)]
    second = [_candidate(i, names[(i + 2) % len(names)], size) for i, size in enumerate(sizes)]
    project = _ProjectWithProtocol("blood loss")
    assert recommendation_basis(project, first) == "no_stratum_mapped_to_primary"
    a = recommend_analysis_set_candidate(project, first)
    b = recommend_analysis_set_candidate(project, second)
    assert a.candidate_id == b.candidate_id


def test_CL2_9_the_old_comparison_text_of_the_modules_is_gone():
    import new_meta.core.analysis_set as analysis_module

    assert not hasattr(analysis_module, "SequenceMatcher")
    assert SimpleNamespace  # keep the import used when the property above is trimmed


# ---------------------------------------------------------------------------------------------
# CL2-10: the claim map keeps the model's claim wording
# ---------------------------------------------------------------------------------------------

def test_CL2_10_the_claim_map_no_longer_rewrites_claim_wording_by_pattern():
    for name in ("_normalize_claim_strength_claims", "_normalize_low_k_heterogeneity_claims",
                 "_normalize_grade_public_claim_language"):
        assert not hasattr(WritingAgent, name)


def test_CL2_10b_a_source_quote_in_a_table_cell_is_delivered_as_the_paper_wrote_it():
    from new_meta.agents.writing.fallback_content import FallbackContentMixin

    class _Writer(FallbackContentMixin):
        _zh = False

    quote = "Patients in the control arm received usual care; patients were followed for 30 days."
    cell = _Writer()._generic_source_quote({"source_quote": quote})
    assert cell == quote
