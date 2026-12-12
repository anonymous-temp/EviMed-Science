from types import SimpleNamespace

import new_meta.main as main_module
from new_meta.agents.writing_agent import WritingAgent
from new_meta.core.manuscript_facts import validate_and_repair_manuscript
from new_meta.core.project import Project
from new_meta.schemas.protocol import PICO, ResearchProtocol


def test_narrative_pooled_effect_placeholder_is_labelled_and_the_paragraph_is_untouched() -> None:
    writer = WritingAgent(narrative_mode=True)
    manuscript = (
        "## Results\n\n"
        "One eligible randomized trial was included. "
        "No pooled effect was calculated: RR NR (95% CI NR to NR). "
        "The trial result is described individually.\n"
    )

    delivered = writer._label_narrative_placeholder_effects(manuscript)

    assert delivered == manuscript
    labels = [item for item in writer._manuscript_label_records() if item["kind"] == "pooled_effect_placeholder_in_narrative_report"]
    assert len(labels) == 1
    assert "No pooled effect was calculated" in labels[0]["sentence"]


def test_a_participant_count_is_never_a_reason_to_flag_a_manuscript() -> None:
    manuscript = "One randomized trial enrolled 700 participants. The primary synthesis included 0 participants."
    _, report = validate_and_repair_manuscript(manuscript, {"primary_effect": {}})

    assert report["passed"] is True
    assert not any(issue["severity"] == "error" for issue in report["issues"])


def test_placeholder_shapes_are_labelled_and_a_small_real_p_value_is_not() -> None:
    writer = WritingAgent(narrative_mode=True)
    text = "The study reported p=0.0001. The pooled estimate was reported as p=0.0000."

    delivered = writer._label_statistical_placeholders(text)

    assert delivered == text
    shapes = [item["value"] for item in writer._manuscript_label_records() if item["kind"] == "statistical_placeholder"]
    assert shapes == ["p=0.0000"]


def test_narrative_study_summary_preserves_reported_effect_measure_and_operator() -> None:
    writer = WritingAgent(narrative_mode=True)
    outcome = SimpleNamespace(
        outcome_name="Postoperative delirium",
        effect_size=0.35,
        ci_lower=0.22,
        ci_upper=0.54,
        p_value=0.0001,
        reported_effect_measure="OR",
        source_quote="OR 0.35, 95% CI 0.22-0.54; p<0.0001",
        mean_intervention=None,
        sd_intervention=None,
        n_intervention=None,
        mean_control=None,
        events_intervention=32,
        total_intervention=350,
        events_control=79,
        total_control=350,
        hazard_ratio=None,
        hr_ci_lower=None,
        hr_ci_upper=None,
        events=None,
        total_n=None,
        correlation_r=None,
        correlation_n=None,
    )
    study = SimpleNamespace(
        characteristics=SimpleNamespace(authors=["Su Xian"], year=2016, total_sample_size=700),
        outcomes=[outcome],
    )

    summary = writer._build_study_results_text([study])

    assert "OR=0.35" in summary
    assert "p<0.0001" in summary


def test_CL_41_polish_leaves_the_writers_words_alone_including_a_true_automation_statement() -> None:
    manuscript = (
        "## Methods\n\n"
        "Records were screened using an automated systematic review platform. "
        "The same automated process verified values through automated quote extraction."
    )

    polished = WritingAgent._polish_publication_body_language(manuscript)

    assert polished.strip() == manuscript.strip()


def test_cached_narrative_artifacts_allow_manuscript_only_rerun(tmp_path) -> None:
    project = Project("cached narrative", output_dir=tmp_path)
    protocol = ResearchProtocol(
        research_question="Does dexmedetomidine prevent postoperative delirium?",
        pico=PICO(
            population="Older adults undergoing noncardiac surgery",
            intervention="Intravenous dexmedetomidine",
            comparator="Placebo",
            outcome_primary="Postoperative delirium",
        ),
        effect_measure="RR",
    )
    project.save_json("protocol.json", protocol)
    project.save_text("search_query.txt", "dexmedetomidine AND postoperative delirium")
    project.save_json("all_extractions.json", [], subdir="extraction")
    project.save_json("report_state.json", {"report_type": "narrative"}, subdir="analysis")

    assert main_module._can_write_narrative_manuscript_from_cached_artifacts(project) is True
    assert main_module._can_rerun_manuscript_only(project) is True
