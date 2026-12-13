from itertools import product

import pytest

from new_meta.core.comparison_population import comparison_participant_total
from new_meta.core.extraction_ledger import result_entity_id
from new_meta.core.manuscript_facts import build_manuscript_facts
from new_meta.core.method_planning import compile_project_method_plan
from new_meta.core.project import Project
from new_meta.core.synthesis_results import persist_pairwise_synthesis_envelope
from new_meta.schemas.meta_result import MetaAnalysisResults, PooledEffect, StudyEffect
from new_meta.schemas.protocol import PICO, ResearchProtocol
from new_meta.schemas.study import ExtractedStudy, OutcomeData, StudyCharacteristics


@pytest.mark.parametrize(
    "sizes,excluded,expected",
    [
        ([(13, 14), (35, 34), (78, 78)], 34, 252),
        ([(63, 64), (133, 133), (142, 141)], 75, 676),
        ([(13, 14), (35, 34), (78, 78)], 0, 252),
    ],
    ids=["candidate-286-to-252", "baseline-751-to-676", "two-arm-control"],
)
@pytest.mark.parametrize("route", ["compiled", "pairwise"])
def test_manuscript_facts_only_count_selected_arms(tmp_path, sizes, excluded, expected, route):
    project = Project("Comparison sample size", output_dir=tmp_path)
    protocol = ResearchProtocol(
        research_question="Intervention versus control",
        pico=PICO(population="Adults", intervention="Intervention", comparator="Control", outcome_primary="Blood loss"),
        study_designs=["parallel RCT"],
        primary_outcome_type="continuous",
        effect_measure="MD",
    )
    studies, inputs = [], []
    for index, (left, right) in enumerate(sizes):
        sid = f"s{index}"
        outcomes = [
            OutcomeData(
                outcome_name="Blood loss", outcome_type="continuous",
                n_intervention=left, n_control=right, treatment_arm="Intervention", reference_arm="Control",
            )
        ]
        if index == 0 and excluded:
            outcomes.append(outcomes[0].model_copy(update={"treatment_arm": "Other treatment", "n_intervention": excluded}))
        studies.append(ExtractedStudy(
            characteristics=StudyCharacteristics(
                study_id=sid, title=sid, total_sample_size=left + right + (excluded if index == 0 else 0),
            ),
            outcomes=outcomes,
        ))
        inputs.append({
            "result_id": result_entity_id(studies[-1], 0), "study_id": f"study:{sid}", "outcome_id": "Blood loss",
            "raw_data": {"data_type": "comparative_effect", "treatment": "Intervention", "comparator": "Control"},
        })
    meta_results = None
    if route == "compiled":
        project.save_json("method_input_audit.json", {"inputs": inputs}, subdir="analysis")
        project.save_json("synthesis_result.json", {
            "family": "intervention_rct", "n_studies": len(studies), "primary_estimates": [
                {"estimate": -1, "ci_lower": -2, "ci_upper": 0, "measure": "MD"},
            ],
        }, subdir="analysis")
    else:
        rows = [
            {**item, "study_id": study.characteristics.study_id, "in_final_primary_analysis": True}
            for item, study in zip(inputs, studies, strict=True)
        ]
        if excluded:
            rows.append({
                **rows[0], "result_id": result_entity_id(studies[0], 1), "in_final_primary_analysis": False,
                "decision": "selected_within_study",
            })
        project.save_json("effect_selection_audit.json", rows, subdir="analysis")
        effects = [
            StudyEffect(study_id=study.characteristics.study_id, study_label="Synthetic trial", yi=-1, vi=1, se=1)
            for study in studies
        ]
        meta_results = MetaAnalysisResults(primary_outcome=PooledEffect(
            outcome_name="Blood loss", n_studies=len(effects), effect_measure="MD",
            pooled_effect=-1, ci_lower=-2, ci_upper=0, p_value=0.05, studies=effects,
        ))
        envelope = persist_pairwise_synthesis_envelope(
            project, plan=compile_project_method_plan(project, protocol),
            results=meta_results, extracted_studies=studies,
        )
        assert envelope.n_participants == expected

    facts = build_manuscript_facts(
        protocol=protocol, extracted_studies=studies, project=project, meta_results=meta_results,
    )

    assert sum(study.characteristics.total_sample_size for study in studies) == expected + excluded
    assert facts["primary_population"]["selected_total_participants"] == expected


@pytest.mark.parametrize("first,second,control,other", list(product((17, 31), repeat=4)))
def test_participant_count_is_the_union_of_selected_arms(first, second, control, other):
    def comparison(study_id, treatment, n_treatment, n_control):
        return {
            "study_id": study_id, "treatment_arm": treatment, "reference_arm": "Control",
            "n_intervention": n_treatment, "n_control": n_control,
        }

    rows = [
        comparison("multi-arm", "Dose one", first, control),
        comparison("multi-arm", "Dose two", second, control),
        comparison("two-arm", "Dose one", other, control),
    ]
    expected = first + second + other + 2 * control
    assert comparison_participant_total(rows) == comparison_participant_total(rows[::-1]) == expected
    assert comparison_participant_total([*rows, rows[0]]) == expected
    assert comparison_participant_total(rows[1:]) == expected - first


def test_missing_or_conflicting_arm_counts_leave_the_pooled_total_unknown():
    row = {
        "study_id": "trial", "treatment_arm": "A", "reference_arm": "Placebo",
        "total_intervention": 15, "total_control": 20,
    }
    assert comparison_participant_total([row]) == 35
    assert comparison_participant_total([row], study_ids={"trial", "missing"}) is None
    assert comparison_participant_total([row, {**row, "total_control": 21}]) is None
    assert comparison_participant_total([{**row, "total_control": None}]) is None
