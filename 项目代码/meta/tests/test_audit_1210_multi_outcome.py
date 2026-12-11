"""audit-1210 D5-5: every eligible outcome of the review is synthesized, not only the primary one."""
from __future__ import annotations

from pathlib import Path

import pytest
from hypothesis import example, given, settings, strategies as st

from new_meta.core.analysis_set import additional_outcome_strata
from new_meta.core.extraction_ledger import migrate_extractions_to_ledger
from new_meta.core.method_certainty import build_method_certainty_draft
from new_meta.core.method_manuscript import _additional_outcomes_table, build_method_manuscript
from new_meta.core.method_planning import compile_project_method_plan
from new_meta.core.pipeline_runner import PipelineRunner
from new_meta.core.project import Project
from new_meta.schemas.analysis_set import AnalysisSetCandidate, AnalysisSetCandidates
from new_meta.schemas.protocol import PICO, ResearchProtocol
from new_meta.schemas.study import ExtractedStudy, StudyCharacteristics
from new_meta.schemas.synthesis_result import SynthesisResultEnvelope
from test_complex_rct_delivery import _outcome


def _project(tmp_path: Path, second_outcome_studies=("C1", "X1", "Z1")):
    project = Project("Two outcomes", output_dir=tmp_path / "project")
    protocol = ResearchProtocol(
        research_question="Does Drug improve treatment response and avoid serious adverse events compared with Control?",
        pico=PICO(population="Adults with condition X", intervention="Drug", comparator="Control",
                  outcome_primary="Treatment response at 12 weeks", outcomes_secondary=["Serious adverse events"]),
        review_family="intervention_rct", study_designs=["cluster RCT", "crossover RCT"],
        primary_outcome_type="dichotomous", effect_measure="RR", databases=["PubMed"],
    )
    base = {"C1": ("cluster RCT", {}), "X1": ("crossover RCT", {
        "comparative_design": "crossover_rct", "precision_basis": "reported_paired_effect", "paired_analysis": True}),
        "Z1": ("cluster RCT", {})}
    effects = {"C1": (0.80, 0.65, 0.98, 0.5, 0.3, 0.9), "X1": (0.74, 0.58, 0.95, 1.2, 0.8, 1.8), "Z1": (0.9, 0.7, 1.15, 0.4, 0.2, 0.8)}
    studies = []
    for study_id, (design, extra) in base.items():
        rr, lo, hi, rr2, lo2, hi2 = effects[study_id]
        rows = [_outcome(effect_size=rr, ci_lower=lo, ci_upper=hi, contrast_id=f"{study_id}:drug-control", **extra)]
        if study_id in second_outcome_studies:
            rows.append(_outcome(outcome_name="Serious adverse events", effect_size=rr2, ci_lower=lo2, ci_upper=hi2,
                                 contrast_id=f"{study_id}:drug-control:sae", estimand_id="drug-vs-control-sae", **extra))
        studies.append(ExtractedStudy(characteristics=StudyCharacteristics(
            study_id=study_id, title=f"{study_id} trial", study_design=design, total_sample_size=200), outcomes=rows))
    migrate_extractions_to_ledger(project, protocol=protocol, extracted_studies=studies)
    plan = compile_project_method_plan(project, protocol, enforce=True)
    from primary_alignment_fixture import approve_synthetic_method_fixture
    approve_synthetic_method_fixture(project, protocol, studies)
    phase = PipelineRunner(project).run_compiled_method_synthesis(auto_select_ambiguous=True)
    return project, protocol, studies, phase


def test_D5_5_the_other_outcome_is_pooled_certainty_rated_and_reported(tmp_path):
    project, protocol, studies, phase = _project(tmp_path)
    assert phase.status.value == "succeeded"
    envelope = SynthesisResultEnvelope.model_validate(project.load_json("synthesis_result.json", subdir="analysis"))
    assert [a.outcome_label for a in envelope.additional_syntheses] != []
    extra = envelope.additional_syntheses[0]
    assert extra.status == "synthesized" and extra.n_studies == 3 and extra.estimate is not None
    assert extra.estimate.estimate > 0 and extra.estimate.ci_lower < extra.estimate.estimate < extra.estimate.ci_upper
    certainty = build_method_certainty_draft(project)
    labels = [o.outcome_label for o in certainty.outcomes]
    assert len(labels) == 2 and extra.outcome_label in labels
    row = next(o for o in certainty.outcomes if o.outcome_label == extra.outcome_label)
    assert {d.domain for d in row.domains} == {"risk_of_bias", "inconsistency", "indirectness", "imprecision", "publication_bias"}
    table = _additional_outcomes_table(envelope, zh=False)
    assert extra.outcome_label in table and "Pooled effect" in table
    assert extra.outcome_label in _additional_outcomes_table(envelope, zh=True)
    from new_meta.core.method_certainty import complete_method_certainty_unattended
    complete_method_certainty_unattended(project, certainty)
    manuscript = build_method_manuscript(project=project, protocol=protocol, extracted_studies=studies, rob_results=[],
                                         prisma_data={}, search_query="", lang="en")
    assert "### Other outcomes of the review" in manuscript and extra.outcome_label in manuscript


def test_D5_5_an_outcome_with_one_study_is_declined_in_the_open_and_never_stops_the_primary(tmp_path):
    project, protocol, studies, phase = _project(tmp_path, second_outcome_studies=("C1",))
    assert phase.status.value == "succeeded"  # the primary result is delivered whatever the other outcome does
    envelope = SynthesisResultEnvelope.model_validate(project.load_json("synthesis_result.json", subdir="analysis"))
    assert envelope.primary_estimates and envelope.additional_syntheses == []  # fewer than two studies: no stratum at all


@st.composite
def candidate_lists(draw):
    items = []
    for i in range(draw(st.integers(0, 8))):
        outcome = f"o{draw(st.integers(0, 3))}"
        studies = [f"s{j}" for j in range(draw(st.integers(1, 4)))]
        items.append(AnalysisSetCandidate(
            candidate_id=f"{i:064x}", outcome_id=outcome, outcome_name=outcome, outcome_type="dichotomous",
            effect_measure="RR", result_ids=[f"r{i}{j}" for j in studies], study_ids=studies,
            eligible=draw(st.booleans())))
    return items


@given(items=candidate_lists(), selected=st.integers(0, 7))
@example(items=[], selected=0)
@settings(max_examples=200, deadline=None)
def test_D5_5_one_stratum_per_other_outcome_with_two_studies_and_never_the_selected_one(items, selected):
    class P:
        def load_json(self, *a, **k):
            return {}
    chosen = items[selected % len(items)] if items else None
    chosen_id = chosen.candidate_id if chosen else ""
    chosen_outcome = chosen.outcome_id if chosen else ""
    found = AnalysisSetCandidates(plan_fingerprint="p", ledger_head_hash="0" * 64, candidates=items)
    strata = additional_outcome_strata(P(), found, chosen_id, chosen_outcome)
    outcomes = [s.outcome_id for s in strata]
    assert len(outcomes) == len(set(outcomes)) and chosen_outcome not in outcomes
    assert all(s.eligible and len(set(s.study_ids)) >= 2 and s.candidate_id != chosen_id for s in strata)
    expected = {i.outcome_id for i in items if i.eligible and i.outcome_id != chosen_outcome and len(set(i.study_ids)) >= 2}
    assert set(outcomes) == expected
