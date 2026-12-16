"""Shared pipeline runner seams for CLI and Web orchestration."""
from __future__ import annotations

import logging
from typing import Any

from new_meta.core.comparison_population import comparison_fields
from new_meta.core.project import Project
from new_meta.core.extraction_status import IncompletePhaseError, require_complete_extraction
from new_meta.core.provenance import annotate_source_provenance
from new_meta.core.run_mode import load_benchmark_reference_manifest
from new_meta.schemas.method_policy import ReviewFamily



#: A compiled synthesis with too few independent studies or contrasts to pool.
INSUFFICIENT_STUDIES_CODE = "insufficient_studies_for_synthesis"

#: Compiled-synthesis stops that are an answer about the evidence, not a
#: question for a person: with nobody to answer (``--skip-confirm``) the run
#: writes the narrative / evidence-gap report the pairwise route writes.
#: ``verified_method_inputs_required`` means no result was verified (all left
#: out and named); interactively it stays a request to adjudicate.
NARRATIVE_FALLBACK_CODES = frozenset({INSUFFICIENT_STUDIES_CODE})
UNATTENDED_NARRATIVE_FALLBACK_CODES = frozenset({
    INSUFFICIENT_STUDIES_CODE, "verified_method_inputs_required", "trial_independence_required",
    "analysis_set_adjudication_required", "transitivity_assessment_required", "method_inputs_invalid",
    "method_execution_blocked", "primary_analysis_alignment_required", "primary_result_choice_required",
    "primary_alignment_mismatch", "method_result_rob_required", "ipd_data_required",
})


def compiled_synthesis_falls_back_to_narrative(phase, *, unattended: bool) -> bool:
    """Whether a compiled-synthesis stop is answered with the narrative report."""
    code = str(getattr(phase, "error_code", "") or "")
    return code in (UNATTENDED_NARRATIVE_FALLBACK_CODES if unattended else NARRATIVE_FALLBACK_CODES)

# Review families whose results are pooled per outcome: each further outcome the protocol asked for gets
# its own synthesis beside the primary one (audit-1210 D5-5). The other families pool one construct per
# review (a test's accuracy, a model's performance, a network, an IPD set, a dose-response curve), so they
# keep the single analysis set.
MULTI_OUTCOME_FAMILIES = frozenset({
    ReviewFamily.INTERVENTION_RCT,
    ReviewFamily.INTERVENTION_NRSI,
    ReviewFamily.PREVALENCE_INCIDENCE,
})


class PipelineRunner:
    """Small shared runner for deterministic downstream steps.

    This class intentionally starts with effect selection, the most dangerous
    CLI/Web drift point. Full phase orchestration can be migrated here step by
    step without changing the public CLI or Web APIs.
    """

    def __init__(self, project: Project, *, logger: logging.Logger | None = None):
        self.project = project
        self.logger = logger or logging.getLogger("metaagent.pipeline_runner")

    def project_protocol(self):
        from new_meta.schemas.protocol import ResearchProtocol
        return ResearchProtocol.model_validate(self.project.load_json("protocol.json"))

    def _ensure_synthesis_route(self, protocol):
        from new_meta.core.method_planning import compile_project_method_plan
        from new_meta.core.synthesis_routing import load_synthesis_route

        try:
            return load_synthesis_route(self.project)
        except FileNotFoundError:
            compile_project_method_plan(self.project, protocol)
            return load_synthesis_route(self.project)

    def _ensure_pairwise_route(self, protocol):
        from new_meta.core.synthesis_routing import SynthesisRoute, SynthesisRouteError

        decision = self._ensure_synthesis_route(protocol)
        if decision.route is not SynthesisRoute.PAIRWISE_AGGREGATE:
            raise SynthesisRouteError(decision)
        return decision

    def assess_risk_and_select_primary_effects(
        self,
        *,
        protocol,
        extracted_studies: list,
        parsed_papers: dict,
        included_papers: list,
        required_study_ids: list[str] | None = None,
        rob_agent: Any | None = None,
    ) -> tuple[list, list, list[dict[str, Any]]]:
        """Run result-level RoB before the strict primary-effect selector.

        Entry points must use this contract rather than computing effects in
        parallel with risk-of-bias assessment. The selector deliberately receives
        the completed RoB results and the full-text screening records so its
        provenance and admissibility gates cannot be bypassed.
        """
        require_complete_extraction(self.project, extracted_studies, included_papers)
        if rob_agent is None:
            from new_meta.agents.rob_agent import RoBAgent

            rob_agent = RoBAgent()

        rob_results = rob_agent.run(
            extracted_studies,
            parsed_papers,
            self.project,
            required_study_ids=required_study_ids,
        )
        self.project.save_checkpoint("rob")
        study_effects, selection_audit = self.compute_primary_effect_selection(
            protocol=protocol,
            extracted_studies=extracted_studies,
            rob_results=rob_results,
            included_papers=included_papers,
        )
        # Keep the orchestration contract explicit even when the selector is
        # replaced by a test double or a future method-family plugin.
        self.project.save_checkpoint("effect_sizes")
        return rob_results, study_effects, selection_audit

    def run_primary_effect_selection(
        self,
        *,
        protocol,
        extracted_studies: list,
        rob_results: list | None = None,
        included_papers: list | None = None,
    ):
        """Return the strict selector through the public typed execution contract."""
        from new_meta.schemas.phase_result import (
            ArtifactRef,
            ExecutionStatus,
            NextAction,
            PhaseName,
            PhaseIssue,
            PhaseResult,
        )

        from new_meta.core.method_planning import ProtocolInputRequired
        try:
            require_complete_extraction(self.project, extracted_studies, included_papers)
            route = self._ensure_synthesis_route(protocol)
        except (ProtocolInputRequired, IncompletePhaseError) as exc:
            return exc.phase
        from new_meta.core.synthesis_routing import SynthesisRoute

        if route.route is not SynthesisRoute.PAIRWISE_AGGREGATE:
            issue_code = (
                "method_plugin_route_required"
                if route.route is SynthesisRoute.METHOD_PLUGIN
                else "synthesis_route_blocked"
            )
            return PhaseResult(
                run_id=self.project.base_dir.name,
                phase=PhaseName.EFFECT_SELECTION,
                status=ExecutionStatus.BLOCKED,
                summary=(
                    f"Pairwise effect selection is not valid for compiled route "
                    f"{route.route.value}."
                ),
                issues=[
                    PhaseIssue(
                        code=issue_code,
                        message=(
                            "; ".join(route.blocking_reasons)
                            or f"Use the {route.route.value} synthesis route."
                        ),
                        blocking=True,
                        context={"route": route.route.value, "capability_id": route.capability_id},
                    )
                ],
                next_actions=[
                    NextAction(
                        action_id=(
                            "execute_method_plugin"
                            if route.route is SynthesisRoute.METHOD_PLUGIN
                            else "resolve_method_capability"
                        ),
                        title=(
                            "Execute the compiled method plugin"
                            if route.route is SynthesisRoute.METHOD_PLUGIN
                            else "Resolve the blocked method capability"
                        ),
                    )
                ],
                error_code="wrong_synthesis_route",
            )

        from new_meta.core.primary_analysis_alignment import PrimaryAlignmentRequired
        try:
            effects, selection_audit = self.compute_primary_effect_selection(
                protocol=protocol,
                extracted_studies=extracted_studies,
                rob_results=rob_results,
                included_papers=included_papers,
            )
        except PrimaryAlignmentRequired as exc:
            return exc.phase
        excluded_rows = sum(
            1 for row in selection_audit if str(row.get("decision") or "") == "excluded"
        )
        return PhaseResult(
            run_id=self.project.base_dir.name,
            phase=PhaseName.EFFECT_SELECTION,
            status=ExecutionStatus.SUCCEEDED,
            summary=f"Selected {len(effects)} admissible primary effect(s).",
            checkpoint="effect_sizes",
            metrics={
                "selected_effects": len(effects),
                "audit_rows": len(selection_audit),
                "excluded_rows": excluded_rows,
            },
            artifacts=[
                ArtifactRef(
                    artifact_id="effect_selection_audit",
                    kind="audit",
                    path=str(self.project.get_path("effect_selection_audit.json", subdir="analysis")),
                    media_type="application/json",
                ),
                ArtifactRef(
                    artifact_id="effect_sizes",
                    kind="dataset",
                    path=str(self.project.get_path("effect_sizes.json", subdir="analysis")),
                    media_type="application/json",
                ),
            ],
            data={
                "effects": effects,
                "selection_audit": selection_audit,
            },
        )

    def run_compiled_method_synthesis(
        self,
        *,
        options: dict[str, Any] | None = None,
        auto_select_ambiguous: bool = False,
    ):
        """Execute the compiled non-pairwise method route from admissible ledger results."""
        from new_meta.core.analysis_set import AnalysisSetAdjudicationRequired
        from new_meta.core.method_executor import (
            InsufficientSynthesisInputs,
            MethodExecutionBlocked,
            MethodExecutionNeedsInput,
            MethodExecutor,
        )
        from new_meta.core.synthesis_routing import SynthesisRoute, load_synthesis_route
        from new_meta.schemas.method_policy import MethodPlan, ReviewFamily
        from new_meta.schemas.phase_result import (
            ArtifactRef,
            ExecutionStatus,
            NextAction,
            PhaseIssue,
            PhaseName,
            PhaseResult,
        )
        from new_meta.schemas.synthesis_result import SynthesisResultEnvelope

        try:
            require_complete_extraction(self.project)
        except IncompletePhaseError as exc:
            return exc.phase
        route = load_synthesis_route(self.project)
        if route.route is not SynthesisRoute.METHOD_PLUGIN:
            return PhaseResult(
                run_id=self.project.base_dir.name,
                phase=PhaseName.SYNTHESIS,
                status=ExecutionStatus.BLOCKED,
                summary=f"Compiled synthesis route is {route.route.value}, not method_plugin.",
                issues=[
                    PhaseIssue(
                        code="wrong_synthesis_route",
                        message="Method-plugin execution is not valid for this compiled plan.",
                        blocking=True,
                    )
                ],
                next_actions=[
                    NextAction(
                        action_id="use_compiled_synthesis_route",
                        title="Use the compiled synthesis route",
                    )
                ],
                error_code="wrong_synthesis_route",
            )
        plan_payload = self.project.load_json("method_plan.json", subdir="analysis")
        if not plan_payload:
            raise FileNotFoundError("analysis/method_plan.json is required")
        plan = MethodPlan.model_validate(plan_payload)
        executor = MethodExecutor()
        from new_meta.core.autonomous_analysis import resolve_analysis_judgments, judgment_for_row
        from new_meta.schemas.study import ExtractedStudy
        from new_meta.core.primary_analysis_alignment import project_is_unattended
        source_studies = [ExtractedStudy.model_validate(item) for item in
                          self.project.load_json("all_extractions.json", subdir="extraction") or []]
        if source_studies and project_is_unattended(self.project):
            resolve_analysis_judgments(self.project, self.project_protocol(), source_studies)
        try:
            result_ids = executor.eligible_project_result_ids(
                plan,
                project=self.project,
                auto_select_ambiguous=auto_select_ambiguous,
            )
        except AnalysisSetAdjudicationRequired as exc:
            if plan.family is ReviewFamily.IPD_META and not exc.candidates.candidates:
                return self._ipd_data_required()
            from new_meta.core.analysis_set import analysis_set_option_payload

            choice_payload = analysis_set_option_payload(self.project, exc.candidates)
            return PhaseResult(
                run_id=self.project.base_dir.name,
                phase=PhaseName.SYNTHESIS,
                status=ExecutionStatus.NEEDS_INPUT,
                summary=str(exc),
                issues=[
                    PhaseIssue(
                        code="analysis_set_adjudication_required",
                        message=str(exc),
                        blocking=True,
                        context={
                            "candidate_count": len(exc.candidates.candidates),
                            "candidates_artifact": str(
                                self.project.get_path(
                                    "analysis_set_candidates.json", subdir="analysis"
                                )
                            ),
                        },
                    )
                ],
                next_actions=[
                    NextAction(
                        action_id="adjudicate_analysis_set",
                        title="Select one outcome, timepoint, subgroup, and effect-measure stratum",
                        description=(
                            "Review the versioned candidates and record the clinical rationale "
                            "for the synthesis analysis set."
                        ),
                    )
                ],
                error_code="analysis_set_adjudication_required",
                data=choice_payload,
            )
        except MethodExecutionBlocked as exc:
            return self._method_synthesis_blocked(
                str(exc), code="method_inputs_invalid"
            )
        if not result_ids:
            if plan.family is ReviewFamily.IPD_META:
                return self._ipd_data_required()
            return PhaseResult(
                run_id=self.project.base_dir.name,
                phase=PhaseName.SYNTHESIS,
                status=ExecutionStatus.NEEDS_INPUT,
                summary="No verified or adjudicated typed results are available for synthesis.",
                issues=[
                    PhaseIssue(
                        code="verified_method_inputs_required",
                        message=(
                            "Review source locators and adjudicate the extracted result rows "
                            "before statistical execution."
                        ),
                        blocking=True,
                    )
                ],
                next_actions=[
                    NextAction(
                        action_id="adjudicate_extraction_results",
                        title="Adjudicate extracted result rows",
                    )
                ],
                error_code="verified_method_inputs_required",
            )
        from new_meta.core.primary_analysis_alignment import PrimaryAlignmentRequired, alignment_status, is_verified_direct_ipd, needs_input_phase
        from new_meta.core.extraction_ledger import result_entity_id
        from new_meta.schemas.study import ExtractedStudy

        source_studies = [ExtractedStudy.model_validate(item) for item in
                          self.project.load_json("all_extractions.json", subdir="extraction") or []]
        source_rows = {result_entity_id(study, index): (study, index)
                       for study in source_studies for index in range(len(study.outcomes))}
        unresolved = []
        direct_ipd = is_verified_direct_ipd(self.project, plan, result_ids)
        alignment_protocol = self.project_protocol() if source_rows else None
        for result_id in ([] if direct_ipd else result_ids):
            source_row = source_rows.get(result_id)
            verdict = alignment_status(self.project, alignment_protocol, *source_row) if source_row else {"status": "unknown"}
            judgment = judgment_for_row(self.project, alignment_protocol, *source_row) if source_row else None
            if judgment and judgment.get("include"):
                continue
            if verdict["status"] == "mismatch":
                return self._method_synthesis_blocked(
                    f"Selected result {result_id} does not match the review outcome, population or contrast.",
                    code="primary_alignment_mismatch",
                )
            if verdict["status"] != "match":
                unresolved.append({"row_id": f"{source_row[0].characteristics.pmid or source_row[0].characteristics.study_id}:{source_row[1]}" if source_row else result_id, "result_id": result_id, "alignment": verdict})
        assumed_trials = []
        if not direct_ipd and plan.family is ReviewFamily.INTERVENTION_RCT and not unresolved:
            from new_meta.core.primary_analysis_alignment import project_trial_unit_issues
            trial_candidates = []
            for result_id in result_ids:
                study, index = source_rows[result_id]
                if (judgment_for_row(self.project, alignment_protocol, study, index) or {}).get("include"):
                    continue
                trial_candidates.append((f"{study.characteristics.pmid or study.characteristics.study_id}:{index}",
                                         study.outcomes[index].primary_analysis_alignment.assessment))
            unresolved.extend(project_trial_unit_issues(self.project, trial_candidates, assumed=assumed_trials))
        if unresolved:
            phase = needs_input_phase(self.project, unresolved)
            self.project.save_json("primary_alignment_status.json", phase, subdir="analysis")
            return phase
        from new_meta.core.primary_analysis_alignment import report_assumed_trial_identities
        report_assumed_trial_identities(self.project, assumed_trials)
        try:
            execution = executor.execute_project(
                plan,
                project=self.project,
                result_ids=result_ids,
                options=options,
                auto_select_ambiguous=auto_select_ambiguous,
            )
        except PrimaryAlignmentRequired as exc:
            return exc.phase
        except MethodExecutionNeedsInput as exc:
            return PhaseResult(
                run_id=self.project.base_dir.name,
                phase=PhaseName.SYNTHESIS,
                status=ExecutionStatus.NEEDS_INPUT,
                summary=str(exc),
                issues=[
                    PhaseIssue(
                        code="transitivity_assessment_required",
                        message=str(exc),
                        blocking=True,
                    )
                ],
                next_actions=[
                    NextAction(
                        action_id="assess_transitivity",
                        title="Assess effect-modifier comparability",
                        description=(
                            "Record the prespecified effect modifiers and choose whether to "
                            "confirm transitivity or revise the treatment network."
                        ),
                    )
                ],
                error_code="transitivity_assessment_required",
                data=exc.payload,
            )
        except InsufficientSynthesisInputs as exc:
            # Evidence, not a defect: the caller writes the narrative report.
            return self._method_synthesis_blocked(str(exc), code=INSUFFICIENT_STUDIES_CODE)
        except MethodExecutionBlocked as exc:
            return self._method_synthesis_blocked(str(exc), code="method_execution_blocked")
        envelope = SynthesisResultEnvelope.from_method_execution(execution)
        additional = self._additional_outcome_syntheses(
            plan, executor, options, source_rows, alignment_protocol, direct_ipd)
        if additional:
            envelope = envelope.model_copy(update={"additional_syntheses": additional})
        self.project.save_json("synthesis_result.json", envelope, subdir="analysis")
        from new_meta.core.primary_analysis_alignment import save_method_pool_binding
        save_method_pool_binding(self.project, plan, execution, envelope, source_studies, direct_ipd=direct_ipd)
        self.project.save_checkpoint("meta_analysis")
        return PhaseResult(
            run_id=self.project.base_dir.name,
            phase=PhaseName.SYNTHESIS,
            status=ExecutionStatus.SUCCEEDED,
            summary=(
                f"Executed {envelope.estimator} for {envelope.n_studies} admissible result(s)."
            ),
            checkpoint="meta_analysis",
            metrics={
                "n_studies": envelope.n_studies,
                "input_results": len(envelope.input_result_ids),
                "converged": envelope.execution_converged,
            },
            artifacts=[
                ArtifactRef(
                    artifact_id="method_result",
                    kind="analysis",
                    path=str(self.project.get_path("method_result.json", subdir="analysis")),
                    media_type="application/json",
                ),
                ArtifactRef(
                    artifact_id="synthesis_result",
                    kind="analysis",
                    path=str(self.project.get_path("synthesis_result.json", subdir="analysis")),
                    media_type="application/json",
                ),
            ],
            data={"synthesis": envelope, "method_execution": execution,
                  "primary_alignment_scope": "direct_ipd_dataset_contract" if direct_ipd else "source_verified_literature"},
        )

    def _additional_outcome_syntheses(self, plan, executor, options, source_rows, alignment_protocol, direct_ipd):
        """Synthesize every other eligible outcome of the review beside the primary one (audit-1210 D5-5).

        Each stratum goes through the same admissibility, source-alignment and ledger checks as the primary;
        one that cannot be pooled is recorded as declined with its reason and never stops the others or the
        primary result (platform principle 14).
        """
        from new_meta.core.analysis_set import additional_outcome_strata, protocol_outcomes_without_analysis
        from new_meta.core.method_executor import (
            InsufficientSynthesisInputs,
            MethodExecutionBlocked,
            MethodExecutionNeedsInput,
        )
        from new_meta.core.autonomous_analysis import judgment_for_row
        from new_meta.core.primary_analysis_alignment import PrimaryAlignmentRequired, alignment_status
        from new_meta.schemas.method_policy import ReviewFamily
        from new_meta.schemas.synthesis_result import SynthesisResultEnvelope
        from new_meta.schemas.analysis_set import AnalysisSetCandidates, AnalysisSetDecision
        from new_meta.schemas.synthesis_result import (
            additional_synthesis_from,
            declined_synthesis,
            unpooled_protocol_outcome,
        )

        decision = self.project.load_json("analysis_set.json", subdir="analysis")
        found = self.project.load_json("analysis_set_candidates.json", subdir="analysis")
        if not decision or not found or plan.family not in MULTI_OUTCOME_FAMILIES:
            return []
        selected = AnalysisSetDecision.model_validate(decision)
        strata = additional_outcome_strata(
            self.project, AnalysisSetCandidates.model_validate(found), selected.candidate_id, selected.outcome_id)
        results = []
        for stratum in strata:
            try:
                for result_id in stratum.result_ids:
                    source_row = source_rows.get(result_id)
                    if not source_row:
                        raise MethodExecutionBlocked(f"result {result_id} has no extraction row to check against its source")
                    verdict = alignment_status(self.project, alignment_protocol, *source_row)
                    judgment = judgment_for_row(self.project, alignment_protocol, *source_row)
                    if not (judgment and judgment.get("include")) and verdict["status"] != "match":
                        raise MethodExecutionBlocked(
                            f"result {result_id} is not verified against the review outcome ({verdict['status']})")
                execution = executor.execute_project(
                    plan, project=self.project, result_ids=stratum.result_ids, options=options, stratum=stratum)
                results.append(additional_synthesis_from(stratum, SynthesisResultEnvelope.from_method_execution(execution)))
            except (InsufficientSynthesisInputs, MethodExecutionBlocked, MethodExecutionNeedsInput,
                    PrimaryAlignmentRequired, ValueError) as exc:
                self.logger.warning("Outcome %s was not synthesized: %s", stratum.outcome_name, exc)
                results.append(declined_synthesis(stratum, str(exc)[:400]))
            except Exception as exc:  # one outcome's failure never stops the primary result or the other outcomes
                self.logger.exception("Outcome %s failed during synthesis", stratum.outcome_name)
                results.append(declined_synthesis(stratum, f"unexpected {type(exc).__name__}: {str(exc)[:360]}"))
        # A prespecified outcome with fewer than two studies forms no stratum; it is still reported, with its count.
        covered = set(selected.result_ids) | {result_id for stratum in strata for result_id in stratum.result_ids}
        for item in protocol_outcomes_without_analysis(
                alignment_protocol or self.project_protocol(), source_rows, covered,
                AnalysisSetCandidates.model_validate(found)):
            results.append(unpooled_protocol_outcome(
                item["ref"], item["label"], n_studies=item["n_studies"],
                result_ids=item["result_ids"], issues=item["issues"]))
        return results

    def _ipd_data_required(self):
        from new_meta.schemas.phase_result import (
            ExecutionStatus,
            NextAction,
            PhaseIssue,
            PhaseName,
            PhaseResult,
        )

        return PhaseResult(
            run_id=self.project.base_dir.name,
            phase=PhaseName.SYNTHESIS,
            status=ExecutionStatus.NEEDS_INPUT,
            summary=(
                "No participant-level study datasets are available for the compiled "
                "IPD meta-analysis."
            ),
            issues=[
                PhaseIssue(
                    code="ipd_data_required",
                    message=(
                        "IPD analysis cannot be reconstructed from aggregate article results; "
                        "provide verified participant rows or change the analysis family."
                    ),
                    blocking=True,
                )
            ],
            next_actions=[
                NextAction(
                    action_id="resolve_ipd_data_availability",
                    title="Choose the available data source",
                )
            ],
            error_code="ipd_data_required",
            data={
                "decision_type": "ipd_data_availability",
                "question": (
                    "Are participant-level datasets available for at least three eligible "
                    "parallel randomized studies?"
                ),
                "recommended_option_id": "provide_ipd_dataset",
                "options": [
                    {
                        "option_id": "provide_ipd_dataset",
                        "label": "Provide IPD datasets",
                        "description": (
                            "Import participant rows and continue with the compiled two-stage "
                            "IPD analysis."
                        ),
                    },
                    {
                        "option_id": "switch_to_aggregate_data",
                        "label": "Use aggregate data",
                        "description": (
                            "Recompile the question for an aggregate-data method when "
                            "participant datasets are unavailable."
                        ),
                    },
                ],
            },
        )

    def _method_synthesis_blocked(self, message: str, *, code: str):
        from new_meta.schemas.phase_result import (
            ExecutionStatus,
            NextAction,
            PhaseIssue,
            PhaseName,
            PhaseResult,
        )

        return PhaseResult(
            run_id=self.project.base_dir.name,
            phase=PhaseName.SYNTHESIS,
            status=ExecutionStatus.BLOCKED,
            summary=message,
            issues=[PhaseIssue(code=code, message=message, blocking=True)],
            next_actions=[
                NextAction(
                    action_id="resolve_method_inputs",
                    title="Resolve method input blockers",
                )
            ],
            error_code=code,
        )

    def compute_primary_effect_selection(
        self,
        *,
        protocol,
        extracted_studies: list,
        rob_results: list | None = None,
        included_papers: list | None = None,
    ) -> tuple[list, list[dict[str, Any]]]:
        """Compute and persist primary effect rows with shared safety gates."""
        require_complete_extraction(self.project, extracted_studies, included_papers)
        self._ensure_pairwise_route(protocol)
        from new_meta.core.effect_selection import (
            build_paper_source_lookup,
            build_rob_lookup,
            compute_study_effect,
            dedupe_primary_effect_candidates,
            effect_is_poolable,
            filter_benchmark_reference_primary_candidates,
            primary_candidate_rank,
            primary_candidate_block_reason,
            primary_population_rank,
            rob_for_study,
            source_record_for_study,
        )
        from new_meta.core.primary_analysis_alignment import (
            PrimaryAlignmentRequired, alignment_status, current_primary_choice, needs_input_phase,
            primary_effect_identity, save_selection_binding, selection_gate_fingerprint, selection_input_fingerprint,
        )
        from new_meta.engines import meta_engine as _meta_engine
        from new_meta.tools.utils import first_author_lastname as _first_author

        from new_meta.core.autonomous_analysis import resolve_analysis_judgments, judgment_for_row
        resolve_analysis_judgments(self.project, protocol, extracted_studies)
        source_gate_fingerprint = selection_gate_fingerprint(self.project)
        from new_meta.core.primary_analysis_alignment import project_is_unattended, report_unverified_results_left_out
        unattended = project_is_unattended(self.project)
        left_out: dict[str, str] = {}
        primary_candidates = []
        verified_trial_candidates = []
        primary_selection_audit: list[dict[str, Any]] = []
        paper_source_lookup = build_paper_source_lookup(included_papers or [])
        from new_meta.core.result_rob import load_effective_rob_assessments

        effective_rob_results = load_effective_rob_assessments(
            self.project,
            rob_results or [],
        )
        rob_lookup = build_rob_lookup(effective_rob_results)
        benchmark_reference_manifest = load_benchmark_reference_manifest(self.project)
        from new_meta.core.extraction_ledger import result_entity_id

        for study in extracted_studies:
            study_candidates = []
            c = study.characteristics
            study_id = c.pmid or c.study_id or c.doi
            source_record = source_record_for_study(study, paper_source_lookup)
            for outcome_index, outcome in enumerate(study.outcomes):
                audit_row = {
                    "row_id": f"{study_id}:{outcome_index}",
                    "result_id": result_entity_id(study, outcome_index),
                    "study_id": study_id,
                    "study_label": f"{_first_author(c.authors)} {c.year}",
                    "outcome_index": outcome_index,
                    "outcome_name": outcome.outcome_name,
                    "subgroup": outcome.subgroup,
                    "source_location": outcome.source_location,
                    "source_section": outcome.source_section,
                    "source_page": outcome.source_page,
                    "source_quote": outcome.source_quote,
                    "source_quote_verified": outcome.source_quote_verified,
                    "extraction_confidence": outcome.extraction_confidence,
                    "text_availability": source_record.get("text_availability") or "",
                    "fulltext_source": source_record.get("fulltext_source") or "",
                    "pdf_path": source_record.get("pdf_path") or "",
                    "fulltext_path": source_record.get("fulltext_path") or "",
                    "timepoint": getattr(outcome, "timepoint", None),
                    "accepted_timepoint": getattr(outcome, "accepted_timepoint", None),
                    "timepoint_adjudication": getattr(outcome, "timepoint_adjudication", None),
                    "timepoint_adjudication_note": getattr(outcome, "timepoint_adjudication_note", None),
                    "manual_adjudication": getattr(outcome, "manual_adjudication", None),
                    "user_override_applied": getattr(outcome, "user_override_applied", None),
                    "events_intervention": outcome.events_intervention,
                    "total_intervention": outcome.total_intervention,
                    "events_control": outcome.events_control,
                    "total_control": outcome.total_control,
                    **comparison_fields(outcome),
                    "decision": "candidate",
                    "reason": "",
                    "population_rank": None,
                    "outcome_rank": None,
                    "effect": None,
                    "se": None,
                    "in_final_primary_analysis": False,
                    "selection_input_sha256": selection_input_fingerprint(study, outcome_index),
                    "selection_gate_sha256": source_gate_fingerprint,
                }
                annotate_source_provenance(audit_row)
                alignment = alignment_status(self.project, protocol, study, outcome_index)
                audit_row["alignment"] = alignment
                judgment = judgment_for_row(self.project, protocol, study, outcome_index)
                admitted_with_uncertainty = bool(judgment and judgment.get("include"))
                if judgment:
                    audit_row["analysis_judgment"] = judgment
                    if not admitted_with_uncertainty:
                        audit_row.update(decision="excluded", reason=judgment["reason"])
                        left_out[audit_row["row_id"]] = judgment["reason"]
                        primary_selection_audit.append(audit_row)
                        continue
                if alignment["status"] == "mismatch" and not admitted_with_uncertainty:
                    audit_row["decision"] = "excluded"
                    audit_row["reason"] = "primary_alignment_mismatch"
                    primary_selection_audit.append(audit_row)
                    continue
                effect = compute_study_effect(study, outcome, protocol, self.logger, audit_row=audit_row)
                if effect:
                    if alignment["status"] != "match" and unattended and not admitted_with_uncertainty:
                        # Nobody will adjudicate it: leave the row out, named, and never pool it.
                        audit_row.update({"decision": "excluded", "reason": "unverified_in_unattended_run"})
                        left_out[audit_row["row_id"]] = alignment.get("reason") or "primary_alignment_required"
                        primary_selection_audit.append(audit_row)
                        continue
                    if alignment["status"] != "match" and not admitted_with_uncertainty:
                        audit_row.update({"decision": "needs_input", "reason": "primary_analysis_alignment_required",
                                          "requires_adjudication": True,
                                          "next_action": "Adjudicate outcome, population and contrast against current source evidence."})
                        primary_selection_audit.append(audit_row)
                        continue
                    audit_row["population_rank"] = 1
                    rob = rob_for_study(study, effect, rob_lookup, outcome=outcome)
                    audit_row["risk_of_bias_judgment"] = getattr(rob, "overall_judgment", "") if rob else ""
                    audit_row["risk_of_bias_is_synthetic"] = bool(getattr(rob, "is_synthetic", False)) if rob else False
                    audit_row["risk_of_bias_result_id"] = getattr(rob, "result_id", "") if rob else ""
                    audit_row["risk_of_bias_scope"] = (
                        "result" if getattr(rob, "is_result_specific", False) else "study_legacy"
                    ) if rob else "missing"
                    block_reason = primary_candidate_block_reason(
                        audit_row,
                        outcome,
                        rob,
                        benchmark_reference_manifest=benchmark_reference_manifest,
                    )
                    if unattended and block_reason in {"missing_risk_of_bias_assessment", "synthetic_risk_of_bias_assessment", "empty_risk_of_bias_judgment"}:
                        audit_row["risk_of_bias_limitation"] = block_reason
                        block_reason = ""
                    if admitted_with_uncertainty:
                        # Source support was checked against the preserved source;
                        # its independent verification remains unknown in the audit.
                        block_reason = ""
                    if block_reason:
                        audit_row["decision"] = "excluded"
                        audit_row["reason"] = block_reason
                        primary_selection_audit.append(audit_row)
                        continue
                    # All candidates have explicit clinical alignment; lexical similarity is not authority.
                    rank = ()
                    audit_row["outcome_rank"] = list(rank)
                    audit_row["effect"] = _meta_engine._to_original(effect.yi, protocol.effect_measure, effect.vi)
                    audit_row["se"] = effect.se
                    study_candidates.append((rank, study, outcome, effect, audit_row["row_id"]))
                    if not admitted_with_uncertainty:
                        verified_trial_candidates.append((audit_row["row_id"], outcome.primary_analysis_alignment.assessment))
                else:
                    unresolved_reported_precision = (
                        alignment["status"] == "match"
                        and audit_row["reason"] == "reported_effect_precision_requires_adjudication"
                    )
                    audit_row["decision"] = "needs_input" if unresolved_reported_precision or audit_row["reason"] in {
                        "reported_effect_measure_required", "outcome_type_requires_adjudication",
                        "reported_effect_scale_requires_adjudication",
                    } else "excluded"
                    audit_row["reason"] = audit_row["reason"] or "insufficient_data_to_compute_effect_size"
                primary_selection_audit.append(audit_row)
            if study_candidates:
                candidate_ids = {item[4] for item in study_candidates}
                identities = {primary_effect_identity(item[2], item[3]) for item in study_candidates}
                choice = current_primary_choice(self.project, protocol, study, candidate_ids)
                chosen = choice["row_id"] if choice["status"] == "current" else None
                if (len(identities) > 1 and chosen is None) or choice["status"] in {"stale", "unavailable"}:
                    for row in primary_selection_audit:
                        if row["row_id"] in candidate_ids:
                            row.update({"decision": "needs_input", "reason": "primary_result_choice_required",
                                        "requires_adjudication": True,
                                        "next_action": "Choose the primary result through the version-bound extraction review decision."})
                    continue
                study_candidates.sort(key=lambda item: (item[4] != chosen, item[4]))
                _, selected_study, selected_outcome, selected_effect, selected_row_id = study_candidates[0]
                if len(study_candidates) > 1:
                    selected_ids = {selected_row_id}
                    candidate_ids = {item[4] for item in study_candidates}
                    for row in primary_selection_audit:
                        if row["row_id"] in candidate_ids and row["row_id"] not in selected_ids:
                            row["decision"] = "excluded"
                            row["reason"] = "explicit_primary_choice_excluded" if chosen else "duplicate_equivalent_primary_result"
                for row in primary_selection_audit:
                    if row["row_id"] == selected_row_id:
                        row["decision"] = "selected_within_study"
                        row["reason"] = "explicit_primary_choice" if chosen else "unique_aligned_primary_result"
                primary_candidates.append((selected_study, selected_outcome, selected_effect, selected_row_id))

        from new_meta.core.method_planning import infer_review_family
        from new_meta.schemas.method_policy import ReviewFamily
        from new_meta.core.primary_analysis_alignment import (
            project_trial_unit_issues, report_assumed_trial_identities,
        )
        rct_review = infer_review_family(protocol) is ReviewFamily.INTERVENTION_RCT
        if rct_review:
            assumed_trials = []
            trial_issues = project_trial_unit_issues(self.project, verified_trial_candidates, assumed=assumed_trials)
            report_assumed_trial_identities(
                self.project, [row_id for row_id in assumed_trials if row_id not in {item["row_id"] for item in trial_issues}])
            by_row = {}
            for item in trial_issues:
                by_row.setdefault(item["row_id"], []).append(item)
            if unattended:
                # A row whose own trial cannot be identified is left out and
                # named, not a stop for the whole synthesis; overlapping trial
                # units still need a person.
                for row in primary_selection_audit:
                    issues = by_row.get(row["row_id"]) or []
                    if issues and all(item["reason"] == "trial_identity_required" and "overlapping_rows" not in item
                                      for item in issues):
                        row.update({"decision": "excluded", "reason": "trial_identity_unresolved",
                                    "trial_unit_issues": issues, "in_final_primary_analysis": False})
                        left_out[row["row_id"]] = "trial_identity_unresolved"
                        by_row.pop(row["row_id"])
            for row in primary_selection_audit:
                if row["row_id"] in by_row:
                    row.update({"decision": "needs_input", "reason": by_row[row["row_id"]][0]["reason"],
                        "trial_unit_issues": by_row[row["row_id"]], "requires_adjudication": True,
                        "in_final_primary_analysis": False,
                        "next_action": "Clarify contributing trial units and restart with an explicit independent analysis set; a within-publication choice cannot resolve overlap."})
            primary_candidates = [item for item in primary_candidates if item[3] not in by_row and item[3] not in left_out]

        primary_candidates = filter_benchmark_reference_primary_candidates(
            primary_candidates,
            benchmark_reference_manifest,
            primary_selection_audit,
            self.logger,
        )
        if rct_review:
            # The source-backed trial gate, not totals/title/manual-reference
            # heuristics, establishes independent RCT contributions.
            by_row = {}
            duplicate_conflicts = set()
            for study, outcome, effect, row_id in primary_candidates:
                index = int(row_id.rsplit(":", 1)[1])
                fingerprint = (selection_input_fingerprint(study, index),
                               outcome.primary_analysis_alignment.proof_id if outcome.primary_analysis_alignment else None)
                if row_id in by_row and by_row[row_id][0] != fingerprint:
                    duplicate_conflicts.add(row_id)
                else:
                    by_row[row_id] = (fingerprint, effect)
            for row in primary_selection_audit:
                if row["row_id"] in duplicate_conflicts:
                    row.update({"decision": "needs_input", "reason": "duplicate_publication_result_conflict",
                                "requires_adjudication": True, "in_final_primary_analysis": False,
                                "next_action": "Resolve contradictory copies of the same publication/result before synthesis."})
            study_effects = [value[1] for row_id, value in by_row.items() if row_id not in duplicate_conflicts]
        else:
            study_effects = dedupe_primary_effect_candidates(
                [(study, outcome, effect) for study, outcome, effect, _ in primary_candidates],
                self.logger,
            )
        final_primary_ids = {effect.study_id for effect in study_effects}
        for row in primary_selection_audit:
            if row["decision"] == "selected_within_study":
                row["in_final_primary_analysis"] = row["study_id"] in final_primary_ids
                if not row["in_final_primary_analysis"]:
                    row["decision"] = "excluded"
                    row["reason"] = "deduplicated_before_primary_meta_analysis"
            annotate_source_provenance(row)

        valid_effects = []
        invalid_effect_reasons: dict[str, str] = {}
        for effect in study_effects:
            ok, reason = effect_is_poolable(effect)
            if ok:
                valid_effects.append(effect)
            else:
                invalid_effect_reasons[effect.study_id] = reason
        if invalid_effect_reasons:
            for row in primary_selection_audit:
                if row.get("study_id") in invalid_effect_reasons and row.get("in_final_primary_analysis"):
                    row["decision"] = "excluded"
                    row["reason"] = invalid_effect_reasons[row.get("study_id")]
                    row["in_final_primary_analysis"] = False
        missing_rob = [row["row_id"] for row in primary_selection_audit
                       if row.get("in_final_primary_analysis") and row.get("risk_of_bias_scope") == "missing"]
        self.project.clear_warnings(code="risk_of_bias_unavailable")
        if missing_rob:
            self.project.add_warning("synthesis", "Risk of bias could not be assessed for " + ", ".join(missing_rob)
                                    + "; their estimates are retained with unknown risk of bias.",
                                    code="risk_of_bias_unavailable", context={"rows": missing_rob})
        if unattended:
            for row in primary_selection_audit:
                if row.get("decision") == "needs_input":
                    row.update(decision="excluded", requires_adjudication=False, in_final_primary_analysis=False)
                    row.pop("next_action", None)
                    left_out[row["row_id"]] = row["reason"]
        report_unverified_results_left_out(self.project, left_out)
        unresolved = [row for row in primary_selection_audit if row.get("decision") == "needs_input"]
        self.project.save_json("effect_selection_audit.json", primary_selection_audit, subdir="analysis")
        if unresolved:
            self.project.clear_downstream("effect_sizes", include_self=True)
            phase = needs_input_phase(self.project, unresolved)
            self.project.save_json("primary_alignment_status.json", phase, subdir="analysis")
            raise PrimaryAlignmentRequired(phase)
        save_selection_binding(self.project, protocol, extracted_studies, primary_selection_audit, valid_effects)
        self.project.save_json("effect_sizes.json", [item.model_dump() for item in valid_effects], subdir="analysis")
        self.project.save_checkpoint("effect_sizes")
        return valid_effects, primary_selection_audit
