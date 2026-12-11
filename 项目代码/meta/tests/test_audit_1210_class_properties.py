"""Properties of the CL-* class: code never rewrites, drops or refuses language by pattern.

Each property fails on the code of 2026-12-10 (the old rewriters changed, dropped or refused
the sentences below) and holds now: a correct sentence, finding or record is delivered
unchanged, nothing is excluded without being counted, no wording makes a run fail.
"""
from __future__ import annotations

import re
from pathlib import Path
from types import SimpleNamespace

from hypothesis import example, given, settings, strategies as st

from new_meta.agents.writing_agent import WritingAgent
from new_meta.core.evidence_gate import EvidenceGate, OutcomeTier
from new_meta.core.outcome_mapping import benefit_direction, outcome_ref, reports_primary, reports_secondary
from new_meta.core.study_direction import effect_side_of_null, study_direction_summary
from new_meta.schemas.protocol import PICO, ResearchProtocol
from new_meta.schemas.study import ExtractedStudy, OutcomeData, StudyCharacteristics

SETTINGS = settings(max_examples=200, deadline=None)

# ---------------------------------------------------------------------------------------------
# generators
# ---------------------------------------------------------------------------------------------

WORDS = st.sampled_from([
    "trial", "patients", "mortality", "the", "of", "was", "reported", "pain", "oncology", "tumour",
    "response", "ward", "nursing", "workflow", "pipeline", "audit", "agents", "clinical", "cohort",
    "registry", "insertion", "deletion", "Todorov", "polymorphism", "NOS", "iNOS", "expression",
    "Egger", "Begg", "subgroup", "heterogeneity", "effective", "improves", "proves", "demonstrates",
])
SENTENCE = st.lists(WORDS, min_size=3, max_size=12).map(lambda w: " ".join(w).capitalize() + ".")
# the sentences the old tables rewrote, deleted or refused, each of them a correct sentence
OLD_TRIGGERS = st.sampled_from([
    "两项研究方向一致，均提示死亡率降低。",
    "干预显著改善了生存，合并RR 0.62 (95% CI 0.51–0.75)。",
    "The intervention is effective and the trial proves that mortality fell.",
    "Results were consistent across the two included trials.",
    "The pooled effect direction is a lower risk of death.",
    "This may be due to the higher baseline risk in ICU cohorts.",
    "The ACE insertion/deletion (I/D) polymorphism was assessed [12].",
    "Todorov et al. reported a longer stay.",
    "Egger M, Davey Smith G, Schneider M, Minder C. Bias in meta-analysis detected by a simple, graphical test. BMJ 1997.",
    "The protocol was registered in PROSPERO (CRD42023412345).",
    "iNOS expression was an outcome in several trials.",
    "A previous meta-analysis reported substantial heterogeneity (I² = 78%) [5]",
    "Nursing workflow in the ICU was observed on every ward.",
    "Several agents remain in the clinical pipeline for this disease.",
    "A review that included only RCTs reached the same conclusion [14].",
    "These trials cannot be compared and the results can only be interpreted independently.",
    "The patients were audited by a pipeline of nurses.",
])


def _writer(*, narrative: bool, n_direct: int = 5, report_type: str = "meta") -> WritingAgent:
    writer = WritingAgent(narrative_mode=narrative)
    writer._report_state = SimpleNamespace(report_type=report_type, n_direct_eligible=n_direct, outcome_tiers={})
    writer._manuscript_facts = {}
    return writer


def _after_the_post_write_checks(writer: WritingAgent, text: str) -> str:
    """Every post-write step that still touches prose, in the order the writing agent applies them."""
    text = writer._validate_consistency(text)
    text = writer._fix_structure(text)
    text = writer._polish_publication_body_language(text)
    text = writer._check_report_state_consistency(text)
    text = writer._check_language_uniformity(text)
    if writer._narrative_mode:
        text = writer._label_narrative_placeholder_effects(text)
    text = writer._check_outliers(text, [])
    text = writer._check_dose_groups(text, [])
    manuscript, _issues = writer._final_consistency_check(text, writer._report_state, {})
    return manuscript


# ---------------------------------------------------------------------------------------------
# CL-29 .. CL-44: the writer's words are delivered unchanged
# ---------------------------------------------------------------------------------------------

@SETTINGS
@given(sentences=st.lists(st.one_of(SENTENCE, OLD_TRIGGERS), min_size=1, max_size=2), narrative=st.booleans())
@example(sentences=["两项研究方向一致，均提示死亡率降低。"], narrative=True)
@example(sentences=["The ACE insertion/deletion (I/D) polymorphism was assessed [12]."], narrative=False)
@example(sentences=["Todorov et al. reported a longer stay."], narrative=False)
@example(sentences=["The protocol was registered in PROSPERO (CRD42023412345)."], narrative=False)
def test_CL_29_to_CL_44_correct_sentences_pass_every_post_write_check_unchanged(sentences, narrative):
    paragraph = " ".join(sentences)
    text = f"## Discussion\n\n{paragraph}\n"
    assert _after_the_post_write_checks(_writer(narrative=narrative), text).strip() == text.strip()


def test_CL_29_to_CL_44_the_pattern_rewriters_are_gone():
    gone = [
        "_enforce_hedged_language", "_enforce_narrative_constraints", "_enforce_narrative_final",
        "_enforce_no_cross_study_synthesis", "_enforce_no_speculation", "_enforce_rob_tool_constraint",
        "_enforce_pub_bias_limit", "_clean_registration_placeholders", "_clean_narrative_meta_content",
        "_clean_placeholder_text", "_fix_meta_contradiction", "_check_effect_direction",
        "_check_unit_consistency", "_check_medical_plausibility", "_check_pico_consistency",
        "_check_inclusion_criteria", "_remove_process_framed_publication_paragraphs",
        "_remove_methods_results_meta_narration", "_drop_meta_narration_sentences",
        "_compress_overlong_publication_discussions", "_repair_covid_contextual_citation_attribution",
        "_covid_corticosteroid_publication_sections_en", "_is_covid_corticosteroid_topic",
        "_allow_legacy_topic_template",
    ]
    assert [name for name in gone if hasattr(WritingAgent, name)] == []


@SETTINGS
@given(
    prefix=st.text(alphabet="abcdefghijklmnopqrstuvwxyz ", min_size=0, max_size=30),
    word=st.sampled_from(["Todorov", "insertion", "tbdomain", "Intodo", "INSERTION", "tbd2"]),
)
@example(prefix="The ACE ", word="insertion")
@example(prefix="", word="Todorov")
def test_CL_32_a_word_containing_a_placeholder_token_is_never_cut(prefix, word):
    text = f"{prefix}{word}/deletion (I/D) polymorphism was assessed [12]. {word} et al. reported it.\n"
    writer = _writer(narrative=False)
    assert writer._validate_consistency(text) == text
    assert writer._manuscript_label_records() == []


def test_CL_32_only_the_exact_bracketed_template_tokens_are_labelled_and_none_is_removed():
    writer = _writer(narrative=False)
    text = "Methods [TODO] and Results [待补充] and [INSERT search date] but Todorov [12] stays.\n"
    assert writer._validate_consistency(text) == text
    labels = [item for item in writer._manuscript_label_records() if item["kind"] == "unresolved_placeholder_tokens"]
    assert len(labels) == 1 and labels[0]["tokens"] == ["[INSERT search date]", "[TODO]", "[待补充]"]


@SETTINGS
@given(claimed=st.integers(1, 99), fact=st.integers(1, 99))
@example(claimed=12, fact=5)
def test_CL_33_a_count_sentence_is_labelled_against_the_fact_table_and_never_rewritten(claimed, fact):
    text = f"## Discussion\n\nA 2021 meta-analysis that included {claimed} RCTs [8] found the same direction.\n"
    writer = _writer(narrative=False, n_direct=fact)
    assert writer._check_report_state_consistency(text) == text
    manuscript, issues = writer._final_consistency_check(text, writer._report_state, {})
    assert manuscript == text
    labels = [item for item in writer._manuscript_label_records() if item["kind"] == "study_count_differs_from_fact_table"]
    if claimed != fact:
        assert labels and labels[0]["claimed"] == claimed and labels[0]["fact_table"] == fact
    else:
        assert labels == []


def test_CL_33_evidence_gap_mode_keeps_the_sentence_about_a_prior_review():
    text = "## Discussion\n\n12 RCTs were included in a prior review [8] on this question.\n"
    writer = _writer(narrative=False, n_direct=0, report_type="evidence_gap")
    assert writer._check_report_state_consistency(text) == text
    labels = [item for item in writer._manuscript_label_records()
              if item["kind"] == "evidence_gap_report_states_included_trials"]
    assert labels and "12 RCTs" in labels[0]["sentence"]


@SETTINGS
@given(effect=st.floats(0.05, 20.0, allow_nan=False), measure=st.sampled_from(["OR", "RR", "HR", "MD", "SMD", "RD"]))
@example(effect=0.62, measure="RR")
def test_CL_38_the_direction_of_a_pooled_estimate_is_a_label_of_the_number_never_text_in_the_body(effect, measure):
    null = 1.0 if measure in {"OR", "RR", "HR"} else 0.0
    value = effect if null == 1.0 else effect - 1.0
    side = effect_side_of_null(measure, value, value - 0.1, value + 0.1)
    expected = "below_null" if value < null else "above_null" if value > null else "at_null"
    assert side["side"] == expected
    writer = _writer(narrative=False)
    meta = SimpleNamespace(primary_outcome=SimpleNamespace(
        outcome_name="mortality", effect_measure=measure, pooled_effect=value,
        ci_lower=value - 0.1, ci_upper=value + 0.1), secondary_outcomes=[])
    body = "## Results\n\nMortality was 12% lower; no reduction in hospitalisation.\n\n## Discussion\n\nText.\n"
    writer._label_pooled_effect_directions(meta)
    assert any(item["kind"] == "pooled_effect_direction" and item["side"] == expected
               for item in writer._manuscript_label_records())
    assert writer._check_report_state_consistency(body) == body


@SETTINGS
@given(effects=st.lists(st.floats(0.05, 5.0, allow_nan=False), min_size=1, max_size=8), measure=st.sampled_from(["OR", "RR", "MD"]))
@example(effects=[0.7, 0.8], measure="RR")
def test_CL_30_agreement_between_studies_is_a_count_from_the_effects_not_a_sentence(effects, measure):
    rows = [{"study_label": f"S{i}", "effect": value} for i, value in enumerate(effects)]
    summary = study_direction_summary(measure, rows)
    assert len(summary["below_null"]) + len(summary["above_null"]) + len(summary["at_null"]) == len(effects)
    null = 1.0 if measure in {"OR", "RR"} else 0.0
    assert summary["all_on_one_side"] == (all(v < null for v in effects) or all(v > null for v in effects))


def test_CL_30_two_trials_that_both_lower_mortality_are_reported_as_agreeing():
    writer = _writer(narrative=True)
    writer._manuscript_facts = {"primary_effect": {"effect_measure": "RR", "studies": [
        {"study_label": "A 2020", "effect": 0.7}, {"study_label": "B 2021", "effect": 0.8}]}}
    sentence = "## Results\n\n两项研究方向一致。\n"
    assert _after_the_post_write_checks(writer, sentence).strip() == sentence.strip()
    writer._label_study_direction_agreement()
    label = next(item for item in writer._manuscript_label_records() if item["kind"] == "study_direction_summary")
    assert label["all_on_one_side"] is True and label["n_studies"] == 2


@SETTINGS
@given(
    n_paragraphs=st.integers(1, 40),
    topic=st.sampled_from(["oncology response rate", "knee pain score", "sepsis lactate", "stroke recovery"]),
)
@example(n_paragraphs=30, topic="oncology response rate")
def test_CL_43_polish_keeps_every_discussion_paragraph_whatever_the_topic(n_paragraphs, topic):
    paragraphs = [f"Paragraph {i} discusses {topic} and its meaning for patients [{i % 9 + 1}]." for i in range(n_paragraphs)]
    manuscript = "# Title\n\n## Discussion\n\n" + "\n\n".join(paragraphs) + "\n\n## Conclusion\n\nDone.\n"
    polished = WritingAgent._polish_publication_body_language(manuscript)
    assert polished == manuscript


@SETTINGS
@given(text=st.lists(SENTENCE, min_size=1, max_size=4).map(" ".join))
def test_CL_41_polish_changes_no_word_of_model_text(text):
    manuscript = f"## Methods\n\n{text}\n"
    assert WritingAgent._polish_publication_body_language(manuscript) == manuscript


# ---------------------------------------------------------------------------------------------
# CL-45 / CL-49 / CL-50: the extraction model's judgement, not a string match
# ---------------------------------------------------------------------------------------------

def _protocol(primary: str, secondary=()):
    return ResearchProtocol(
        research_question="q",
        pico=PICO(population="adults", intervention="drug", comparator="placebo", outcome_primary=primary,
                  outcomes_secondary=list(secondary)),
        study_design="Randomized Controlled Trial", study_designs=["Randomized Controlled Trial"],
        effect_measure="RR",
    )


def _study(study_id: str, rows: list[OutcomeData]) -> ExtractedStudy:
    return ExtractedStudy(
        characteristics=StudyCharacteristics(
            study_id=study_id, pmid=study_id, title="Randomized trial", authors=["A B"], year=2020,
            study_design="Randomized controlled trial", population_description="adults",
            intervention_description="drug", control_description="placebo"),
        outcomes=rows,
    )


def _row(name: str, **extra) -> OutcomeData:
    return OutcomeData(
        outcome_name=name, outcome_type="dichotomous", events_intervention=10, total_intervention=100,
        events_control=20, total_control=100, source_quote_verified=True, **extra)


NAME_PAIRS = st.sampled_from([
    ("major adverse cardiovascular events", "MACE"),
    ("stroke", "cerebrovascular accident"),
    ("postoperative pain score", "Pain intensity (VAS)"),
    ("all-cause mortality", "death from any cause"),
    ("心肌梗死", "myocardial infarction"),
])


@SETTINGS
@given(pair=NAME_PAIRS, swap=st.booleans())
@example(pair=("major adverse cardiovascular events", "MACE"), swap=False)
@example(pair=("stroke", "cerebrovascular accident"), swap=True)
def test_CL_45_a_row_the_extractor_mapped_to_the_primary_outcome_is_matched_whatever_it_is_called(pair, swap):
    protocol_name, row_name = pair[::-1] if swap else pair
    protocol = _protocol(protocol_name)
    study = _study("S1", [_row(row_name, protocol_outcome_ref="primary")])
    result = EvidenceGate(protocol).evaluate([study])
    assert result.outcome_tiers["S1"] == OutcomeTier.OUTCOME_EXTRACTABLE
    assert "S1" not in [flag.study_id for flag in result.flagged_studies if flag.flag_type == "indirect_evidence"]


@SETTINGS
@given(names=st.lists(st.sampled_from(["mortality", "death", "MACE", "stroke", "pain score"]), min_size=1, max_size=4, unique=True))
def test_CL_45_every_study_left_out_of_the_pool_is_listed_with_its_rows_and_nothing_is_dropped_silently(names):
    protocol = _protocol("28-day all-cause mortality")
    studies = [_study(f"S{i}", [_row(name, protocol_outcome_ref="other")]) for i, name in enumerate(names)]
    result = EvidenceGate(protocol).evaluate(studies)
    left_out = {flag.study_id: flag for flag in result.flagged_studies if flag.flag_type == "indirect_evidence"}
    assert set(left_out) == {f"S{i}" for i in range(len(names))}
    for i, name in enumerate(names):
        assert name in left_out[f"S{i}"].detail and "other" in left_out[f"S{i}"].detail


def test_CL_45_an_unmapped_row_counts_only_when_its_name_is_identical_and_is_otherwise_named_as_unmapped():
    protocol = _protocol("MACE")
    same = _study("S1", [_row("mace")])
    different = _study("S2", [_row("major adverse cardiovascular events")])
    result = EvidenceGate(protocol).evaluate([same, different])
    assert result.outcome_tiers["S1"] == OutcomeTier.OUTCOME_EXTRACTABLE
    assert result.outcome_tiers["S2"] == OutcomeTier.OUTCOME_MISMATCH
    detail = next(flag.detail for flag in result.flagged_studies if flag.study_id == "S2")
    assert "major adverse cardiovascular events" in detail and "未映射" in detail


@SETTINGS
@given(ref=st.text(alphabet="abcdefghijklmnopqrstuvwxyz_0123456789", min_size=0, max_size=14))
def test_CL_45_an_id_the_protocol_does_not_have_is_unmapped_never_reinterpreted(ref):
    protocol = _protocol("mortality", secondary=["pain"])
    row = _row("something else", protocol_outcome_ref=ref)
    mapped = outcome_ref(row, protocol)
    assert mapped in {"primary", "secondary_1", "other"} if ref in {"primary", "secondary_1", "other"} else mapped == ""
    assert reports_primary(row, protocol) == (ref == "primary")
    assert reports_secondary(row, protocol, 1) == (ref == "secondary_1")


@SETTINGS
@given(direction=st.sampled_from(["lower", "higher", "unspecified"]),
       name=st.sampled_from(["hospital-free days", "days alive and out of hospital", "adverse-event-free survival", "mortality"]))
@example(direction="higher", name="hospital-free days")
def test_CL_49_the_direction_of_benefit_is_the_planners_not_a_word_in_the_outcome_name(direction, name):
    protocol = _protocol("x")
    object.__setattr__(protocol, "outcome_direction", direction)
    assert benefit_direction(protocol, primary=False) == "context_dependent"
    expected = {"lower": "lower_is_better", "higher": "higher_is_better"}.get(direction, "context_dependent")
    assert benefit_direction(protocol, primary=True) == expected


# ---------------------------------------------------------------------------------------------
# CL-47 / CL-48: the planner's protocol is not overwritten from words in the question
# ---------------------------------------------------------------------------------------------

@SETTINGS
@given(question=st.sampled_from([
    "28-day survival (alive/dead at day 28) of ICU patients",
    "Does treatment improve overall survival?",
    "cardiovascular death or heart failure hospitalisation",
    "time to first event",
]), measure=st.sampled_from(["RR", "OR", "HR", "MD"]))
@example(question="28-day survival (alive/dead at day 28) of ICU patients", measure="RR")
def test_CL_47_the_effect_measure_the_planner_chose_is_never_replaced_from_the_questions_words(question, measure):
    from new_meta.agents.research_planner import ResearchPlanner
    protocol = _protocol("survival")
    protocol.effect_measure = measure
    ResearchPlanner._apply_effect_measure_rules(protocol, question)
    assert protocol.effect_measure == measure
    assert not hasattr(ResearchPlanner, "_endpoint_prefers_hr")
    assert not hasattr(ResearchPlanner, "_apply_language_scope_rules")


@SETTINGS
@given(language=st.sampled_from(["English", "仅纳入英语发表的研究", "No language restriction", "Chinese"]))
def test_CL_48_the_protocols_language_field_is_the_planners_to_state(language):
    protocol = _protocol("x")
    protocol.language = language
    from new_meta.agents.research_planner import ResearchPlanner
    ResearchPlanner._apply_effect_measure_rules(protocol, "仅纳入英语发表的研究")
    assert protocol.language == language


# ---------------------------------------------------------------------------------------------
# CL-46: no production module carries a topic
# ---------------------------------------------------------------------------------------------

TOPIC = re.compile(r"covid|corticosteroid|dexamethasone|sglt|empagliflozin|dapagliflozin|hfpef|hfmref|who react", re.I)
# The MeSH abbreviation vocabulary is the one closed terminology table left (it names no benchmark topic today;
# the disease / drug-class synonym groups of the PICO comparison were deleted with the word comparison).
TERMINOLOGY_FILES = {"tools/mesh.py"}


def test_CL_46_no_production_module_names_a_benchmark_topic():
    root = Path(__file__).resolve().parents[1] / "new_meta"
    offenders: dict[str, int] = {}
    for path in root.rglob("*.py"):
        relative = path.relative_to(root).as_posix()
        if relative in TERMINOLOGY_FILES:
            continue
        hits = len(TOPIC.findall(path.read_text(encoding="utf-8")))
        if hits:
            offenders[relative] = hits
    assert offenders == {}


def test_CL_46_the_package_ships_no_known_answer_data():
    root = Path(__file__).resolve().parents[1] / "new_meta"
    assert not (root / "data" / "registry_seed_trials.json").exists()
    assert not (root / "core" / "known_source_recovery.py").exists()


# ---------------------------------------------------------------------------------------------
# CL-46 (retrieval) and D5-5 (more than one outcome)
# ---------------------------------------------------------------------------------------------

@SETTINGS
@given(blocks=st.lists(
    st.lists(st.sampled_from(["knee osteoarthritis", "gonarthrosis", "hyaluronic acid", "viscosupplement", "pain", "WOMAC",
                              "randomized controlled trial"]), min_size=1, max_size=3, unique=True),
    min_size=1, max_size=4))
@example(blocks=[["knee osteoarthritis", "gonarthrosis"], ["hyaluronic acid"], ["pain", "WOMAC"]])
def test_CL_46_the_compact_academic_query_takes_the_first_term_of_every_concept_block_and_names_no_topic(blocks):
    from new_meta.agents.paper_retriever import _candidate_queries_for_academic_search, _compact_query_for_academic_search
    query = " AND ".join("(" + " OR ".join(f'"{term}"[tiab]' for term in block) + ")" for block in blocks)
    compact = _compact_query_for_academic_search(query)
    expected = []
    for block in blocks:
        if block[0].lower() not in [e.lower() for e in expected]:
            expected.append(block[0])
    assert compact == " ".join(expected)[:260]
    assert compact in _candidate_queries_for_academic_search(query)


def test_D5_5_one_failing_outcome_is_declined_and_never_stops_the_primary_or_the_others(tmp_path, monkeypatch):
    from new_meta.core.method_executor import MethodExecutor
    from new_meta.core.pipeline_runner import MULTI_OUTCOME_FAMILIES
    from new_meta.schemas.method_policy import ReviewFamily
    from test_audit_1210_multi_outcome import _project

    assert ReviewFamily.INTERVENTION_RCT in MULTI_OUTCOME_FAMILIES
    assert ReviewFamily.DIAGNOSTIC_ACCURACY not in MULTI_OUTCOME_FAMILIES
    original = MethodExecutor.execute_project

    def failing(self, plan, **kwargs):
        if kwargs.get("stratum") is not None:
            raise RuntimeError("engine blew up for this outcome")
        return original(self, plan, **kwargs)

    monkeypatch.setattr(MethodExecutor, "execute_project", failing)
    project, _protocol_, _studies, phase = _project(tmp_path)
    assert phase.status.value == "succeeded"
    envelope = project.load_json("synthesis_result.json", subdir="analysis")
    extra = envelope["additional_syntheses"]
    assert extra and extra[0]["status"] == "declined" and "engine blew up" in extra[0]["reason"]
    assert envelope["n_studies"] >= 2
