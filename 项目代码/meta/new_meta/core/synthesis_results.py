"""Persistence helpers for the review-family-neutral synthesis contract."""
from __future__ import annotations

from collections.abc import Sequence

from new_meta.core.comparison_population import comparison_participant_total, comparison_rows_with_extractions
from new_meta.schemas.method_policy import MethodPlan
from new_meta.schemas.study import ExtractedStudy
from new_meta.schemas.synthesis_result import SynthesisResultEnvelope


def persist_pairwise_synthesis_envelope(
    project,
    *,
    plan: MethodPlan,
    results,
    extracted_studies: Sequence[ExtractedStudy] = (),
) -> SynthesisResultEnvelope:
    audit = project.load_json("effect_selection_audit.json", subdir="analysis") or []
    selected_rows = [row for row in audit if row.get("in_final_primary_analysis")]
    result_ids = list(dict.fromkeys(
        str(row.get("result_id"))
        for row in selected_rows
        if str(row.get("result_id") or "").strip()
    ))
    envelope = SynthesisResultEnvelope.from_pairwise_meta(
        plan=plan,
        results=results,
        input_result_ids=result_ids,
        n_participants=comparison_participant_total(
            comparison_rows_with_extractions(selected_rows, extracted_studies),
            study_ids={study.study_id for study in results.primary_outcome.studies},
        ),
    )
    project.save_json("synthesis_result.json", envelope, subdir="analysis")
    return envelope
