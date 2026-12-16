"""Deterministic evidence-gap and meta fallback reports."""
from __future__ import annotations

import re

from new_meta.core.project import Project
from new_meta.core.quality_gates import run_quality_gate
from new_meta.schemas.protocol import ResearchProtocol
from new_meta.schemas.study import ExtractedStudy
from new_meta.schemas.grade import GRADEProfile
from new_meta.core.manuscript_facts import validate_and_repair_manuscript
from new_meta.core.manuscript_text_metrics import remove_near_duplicate_sentences
from new_meta.tools.reference_manager import ReferenceManager

from new_meta.agents.writing.citation_repair import CitationRepairMixin


class FallbackReportsMixin:
    """Deterministic evidence-gap and meta fallback reports."""

    def _write_evidence_gap_report(
        self,
        *,
        protocol: ResearchProtocol,
        facts: dict,
        extracted_studies: list[ExtractedStudy],
        prisma_data: dict,
    ) -> str:
        """Build a deterministic evidence-gap artifact without LLM prose."""
        readiness = facts.get("evidence_readiness") or {}
        blockers = readiness.get("blockers", [])
        warnings = readiness.get("warnings", [])
        primary = facts.get("primary_effect") or {}
        prisma = facts.get("prisma") or {}
        studies = facts.get("studies") or {}
        selected_rows = readiness.get("selected_primary_rows") or []
        source_names = facts.get("search", {}).get("source_names") or []

        if self._zh:
            title = "系统评价证据缺口报告"
            status = readiness.get("status", "blocked")
            lines = [
                f"# {title}",
                "",
                "## 研究问题",
                protocol.research_question,
                "",
                "## 当前结论",
                (
                    f"本次运行被判定为 `{facts.get('report_type', 'evidence_gap')}`，状态为 `{status}`。"
                    "系统已阻止生成投稿式 Meta 分析正文；需要先完成证据核验、全文补充或人工裁决。"
                ),
                "",
                "## PICO",
                f"- 人群：{protocol.pico.population or 'NR'}",
                f"- 干预：{protocol.pico.intervention or 'NR'}",
                f"- 对照：{protocol.pico.comparator or 'NR'}",
                f"- 主要结局：{protocol.pico.outcome_primary or 'NR'}",
                "",
                "## 检索与筛选概况",
                f"- 检索/来源：{', '.join(source_names) if source_names else 'NR'}",
                f"- 识别记录：{prisma.get('records_identified', 0)}",
                f"- 去重后记录：{prisma.get('records_after_dedup', 0)}",
                f"- 题名/摘要筛选：{prisma.get('title_abstract_screened', 0)}",
                f"- 全文评估：{prisma.get('full_text_assessed', 0)}",
                f"- 综述层面纳入/提取：{studies.get('extracted_count', 0)}",
                f"- 主结局可合并研究：{studies.get('primary_analysis_count', 0)}",
            ]
            if primary:
                lines.extend([
                    "",
                    "## 已计算但未放行的统计结果",
                    (
                        f"主结局当前可计算 {primary.get('n_studies', 0)} 个效应量，"
                        f"{primary.get('effect_measure', protocol.effect_measure)} "
                        f"{primary.get('pooled_effect', 'NR')} "
                        f"(95% CI {primary.get('ci_lower', 'NR')} 到 {primary.get('ci_upper', 'NR')})。"
                        "该结果仅用于调试和人工核验，不应作为投稿结论。"
                    ),
                ])
            lines.extend([
                "",
                "## 阻断原因",
                *[f"- `{item.get('code', 'unknown')}`: {item.get('message', '')}" for item in blockers],
                "",
                "## 待复核警告",
                *([f"- `{item.get('code', 'unknown')}`: {item.get('message', '')}" for item in warnings] or ["- 无"]),
                "",
                "## 入池候选行审计",
            ])
            lines.extend(self._selected_row_lines(selected_rows, zh=True))
            lines.extend([
                "",
                "## 下一步处理建议",
                "1. 补充或重新上传被标记为 abstract-only 的全文 PDF。",
                "2. 在 extraction review 界面核验每个主结局数字、页码、表格和原文引用。",
                "3. 对目标时间点不明确的行进行人工裁决，必要时改为 narrative-only。",
                "4. 所有 blockers 清零后再生成投稿式 manuscript。",
            ])
            return "\n".join(lines).strip() + "\n"

        lines = [
            "# Systematic Review Evidence-Gap Report",
            "",
            "## Research Question",
            protocol.research_question,
            "",
            "## Current Conclusion",
            (
                f"This run is classified as `{facts.get('report_type', 'evidence_gap')}` with status "
                f"`{readiness.get('status', 'blocked')}`. The pipeline blocked publication-style "
                "meta-analysis writing until source verification, full-text recovery, or user adjudication is completed."
            ),
            "",
            "## PICO",
            f"- Population: {protocol.pico.population or 'NR'}",
            f"- Intervention: {protocol.pico.intervention or 'NR'}",
            f"- Comparator: {protocol.pico.comparator or 'NR'}",
            f"- Primary outcome: {protocol.pico.outcome_primary or 'NR'}",
            "",
            "## Search and Screening Overview",
            f"- Sources: {', '.join(source_names) if source_names else 'NR'}",
            f"- Records identified: {prisma.get('records_identified', 0)}",
            f"- Records after deduplication: {prisma.get('records_after_dedup', 0)}",
            f"- Title/abstract screened: {prisma.get('title_abstract_screened', 0)}",
            f"- Full texts assessed: {prisma.get('full_text_assessed', 0)}",
            f"- Review-level extracted studies: {studies.get('extracted_count', 0)}",
            f"- Studies contributing to the primary synthesis: {studies.get('primary_analysis_count', 0)}",
        ]
        if primary:
            lines.extend([
                "",
                "## Computed but Not Released as Publication Evidence",
                (
                    f"The current primary analysis has {primary.get('n_studies', 0)} computable effect(s): "
                    f"{primary.get('effect_measure', protocol.effect_measure)} {primary.get('pooled_effect', 'NR')} "
                    f"(95% CI {primary.get('ci_lower', 'NR')} to {primary.get('ci_upper', 'NR')}). "
                    "This estimate is retained for audit/debugging only and must not be used as a clinical conclusion."
                ),
            ])
        lines.extend([
            "",
            "## Blocking Reasons",
            *[f"- `{item.get('code', 'unknown')}`: {item.get('message', '')}" for item in blockers],
            "",
            "## Review Warnings",
            *([f"- `{item.get('code', 'unknown')}`: {item.get('message', '')}" for item in warnings] or ["- None"]),
            "",
            "## Selected Primary-Row Audit",
        ])
        lines.extend(self._selected_row_lines(selected_rows, zh=False))
        lines.extend([
            "",
            "## Recommended Next Actions",
            "1. Upload or recover full-text PDFs for records marked as abstract-only.",
            "2. Review every primary-outcome value against its page/table/source quote in the extraction review UI.",
            "3. Adjudicate rows whose source text does not verify the target timepoint; move them to narrative-only if needed.",
            "4. Regenerate the manuscript only after all evidence-readiness blockers are cleared.",
        ])
        return "\n".join(lines).strip() + "\n"

    def _handle_publication_style_generation_failure(
        self,
        *,
        protocol: ResearchProtocol,
        facts: dict,
        prisma_data: dict,
        project: Project | None,
        error: Exception,
        grade_profile: GRADEProfile | None,
        ref_manager: ReferenceManager | None = None,
    ) -> str:
        """Downgrade LLM write failures into a deterministic manuscript."""
        message = f"Publication-style writing failed: {error}"
        self.log(message, level="error")
        if project:
            project.add_warning(
                "writing",
                message,
                code="manuscript_llm_failed",
                severity="error",
                context={"report_type": facts.get("report_type", "meta")},
            )
        manuscript = self._write_meta_fallback_report(
            protocol=protocol,
            facts=facts,
            prisma_data=prisma_data,
            grade_profile=grade_profile,
            project=project,
            ref_manager=ref_manager,
        )
        manuscript, fact_validation = validate_and_repair_manuscript(manuscript, facts)
        manuscript = self._backfill_after_fact_repair(manuscript)
        manuscript, fact_validation = validate_and_repair_manuscript(manuscript, facts)
        # The one genuine fallback: the model wrote no draft at all. It is
        # labelled as such in the validation record and the release report.
        fact_validation.setdefault("issues", []).append({
            "kind": "deterministic_fallback_manuscript",
            "severity": "warning",
            "message": ("The model produced no manuscript draft; this is the deterministic fact-locked "
                        "fallback manuscript."),
        })
        manuscript = self._normalize_citation_marker_style(manuscript, lang=self._lang)
        manuscript = self._normalize_figure_heading_spacing(manuscript)
        manuscript = remove_near_duplicate_sentences(manuscript)
        if project:
            manuscript = self._normalize_structured_abstract_spacing(manuscript)
            fact_validation, _, _ = self._quality_checked_validation(
                manuscript,
                facts,
                fact_validation,
                project=project,
            )
            manuscript = getattr(self, "_quality_checked_manuscript", manuscript)
            manuscript = self._normalize_structured_abstract_spacing(manuscript)
            project.save_text("draft.md", manuscript, subdir="manuscript")
            try:
                from new_meta.core.real_smoke import write_real_smoke_manifest
                write_real_smoke_manifest(project.base_dir)
                quality_gate = run_quality_gate(project.base_dir)
                project.save_json("quality_gate.json", quality_gate, subdir="manuscript")
            except Exception as exc:
                self.log(f"Could not run manuscript quality gate: {exc}", level="warning")
            project.save_checkpoint("manuscript")
        for issue in fact_validation.get("issues", []):
            level = "warning" if issue.get("severity") != "error" else "error"
            self.log(f"MANUSCRIPT FACT CHECK: {issue.get('message')}", level=level)
        return manuscript

    def _write_meta_fallback_report(
        self,
        *,
        protocol: ResearchProtocol,
        facts: dict,
        prisma_data: dict,
        grade_profile: GRADEProfile | None,
        project: Project | None = None,
        ref_manager: ReferenceManager | None = None,
    ) -> str:
        """Build a deterministic publication-style manuscript when the LLM is unavailable."""
        return self._write_generic_meta_fallback_report(
            protocol=protocol,
            facts=facts,
            prisma_data=prisma_data,
            grade_profile=grade_profile,
            project=project,
            ref_manager=ref_manager,
        )

    @staticmethod
    def _outcome_looks_composite(outcome: str) -> bool:
        text = str(outcome or "").strip().lower()
        if not text:
            return False
        if any(term in text for term in ("composite", "combined", "复合", "组合")):
            return True
        has_english_joiner = bool(re.search(r"\b(or|and)\b", text))
        has_chinese_joiner = "或" in text or "和" in text or "及" in text
        component_terms = (
            "death", "mortality", "hospital", "hospitalization", "hospitalisation",
            "worsening", "stroke", "myocardial", "infarction", "event",
            "死亡", "住院", "恶化", "卒中", "梗死", "事件",
        )
        component_hits = sum(1 for term in component_terms if term in text)
        return bool((has_english_joiner or has_chinese_joiner) and component_hits >= 2)

    def _write_generic_meta_fallback_report_zh(
        self,
        *,
        protocol: ResearchProtocol,
        facts: dict,
        prisma_data: dict,
        grade_profile: GRADEProfile | None,
        project: Project | None = None,
        ref_manager: ReferenceManager | None = None,
    ) -> str:
        """Build a Chinese fact-locked manuscript from structured analysis records."""
        primary = facts.get("primary_effect") or {}
        studies = facts.get("studies") or {}
        prisma = facts.get("prisma") or {}
        search = facts.get("search") or {}
        readiness = facts.get("evidence_readiness") or {}
        selected_rows = readiness.get("selected_primary_rows") or []
        compiled_text = self._compiled_method_article_text(facts, zh=True)
        compiled_active = bool(compiled_text.get("active"))
        population = facts.get("primary_population") or {}
        grade_outcomes = (facts.get("grade") or {}).get("outcomes") or []
        grade = grade_outcomes[0] if grade_outcomes else {}
        certainty = self._zh_grade_certainty(grade.get("certainty") or "未正式评价")
        downgrade_text = self._fallback_grade_downgrade_text_zh(grade)
        effect_measure = primary.get("effect_measure", protocol.effect_measure)
        effect_measure_key = str(effect_measure or "").upper()
        outcome_is_continuous = effect_measure_key in {"MD", "SMD", "WMD"}
        effect_text = self._fallback_effect_text(primary, effect_measure)
        outcome = self._reporting_outcome_label(facts, protocol, zh=True)
        intervention = protocol.pico.intervention or "干预措施"
        comparator = protocol.pico.comparator or "对照"
        target_population = protocol.pico.population or "目标人群"
        short_intervention = self._zh_concise_intervention_label(intervention)
        short_comparator = self._zh_concise_comparator_label(comparator)
        short_outcome = self._zh_concise_outcome_label(outcome)
        short_outcome_risk_phrase = f"{short_outcome}风险" if "复合终点" in short_outcome else f"{short_outcome}复合风险"
        short_population = self._zh_concise_population_label(target_population)
        n_primary = self._int(primary.get("n_studies")) or studies.get("primary_analysis_count", 0)
        total_n = self._int(population.get("selected_total_participants"))
        population_suffix = f"、共{total_n:,}名参与者" if total_n else ""
        population_sentence = f"入池比较臂共纳入{total_n:,}名参与者" if total_n else "入池比较臂的总样本量未完整报告"
        events_i = self._int(population.get("selected_events_intervention"))
        total_i = self._int(population.get("selected_total_intervention"))
        events_c = self._int(population.get("selected_events_control"))
        total_c = self._int(population.get("selected_total_control"))
        event_text = (
            f"{short_outcome}的研究层面均值差估计"
            if outcome_is_continuous else
            f"干预组{events_i}例事件/{total_i}名参与者、对照组{events_c}例事件/{total_c}名参与者"
            if total_i and total_c else
            "选定的主要分析行均有可追溯的结局数据"
        )
        source_names = self._source_names_for_manuscript(search)
        source_label = self._zh_source_label_list(source_names)
        source_counts = self._fallback_source_counts(search.get("source_counts") or {})
        search_date_text = self._fallback_search_date(search)
        search_query = search.get("query") or ""
        full_query_block = f"```text\n{search_query.strip()}\n```" if search_query.strip() else "未记录。"
        meta_json = project.load_json("meta_results.json", subdir="analysis") if project and not compiled_active else {}
        method_heterogeneity = (facts.get("synthesis_result") or {}).get("heterogeneity") or {}
        q_stat = method_heterogeneity.get("q") if compiled_active else self._maybe_get(meta_json, "primary_outcome", "q_statistic")
        q_p = method_heterogeneity.get("q_p_value") if compiled_active else self._maybe_get(meta_json, "primary_outcome", "q_p_value")
        i2 = primary.get("i_squared")
        tau2 = primary.get("tau_squared")
        if i2 is not None and n_primary < 3:
            heterogeneity = (
                f"异质性统计量为I²={self._fmt(i2, 1)}%、Cochran Q={self._fmt(q_stat, 2)}、"
                f"{self._p_text(q_p)}、tau²={self._fmt(tau2, 3)}；由于仅纳入{n_primary}项研究，"
                "这些指标仅作描述性参考，不能排除临床或方法学差异。"
            )
        elif i2 is not None:
            heterogeneity = (
                f"异质性统计量为I²={self._fmt(i2, 1)}%、Cochran Q={self._fmt(q_stat, 2)}、"
                f"{self._p_text(q_p)}、tau²={self._fmt(tau2, 3)}。"
            )
        else:
            heterogeneity = "未获得完整异质性统计量。"
        refs_text, cite_map = self._generic_references(ref_manager)
        prisma_cite = self._cite_ids(cite_map, "methodology:prisma_2020")
        search_method_cite = self._cite_ids(cite_map, "methodology:prisma_search")
        stats_method_cite = self._cite_ids(
            cite_map,
            "methodology:cochrane_handbook",
            "methodology:dersimonian_laird",
            "methodology:heterogeneity_i2",
        )
        certainty_method_cite = self._cite_ids(cite_map, "methodology:rob2", "methodology:grade_handbook")
        bias_method_cite = self._cite_ids(cite_map, "methodology:egger_bias")
        framework_method_cite = self._merge_citation_suffixes(prisma_cite, certainty_method_cite)
        certainty_bias_method_cite = self._merge_citation_suffixes(certainty_method_cite, bias_method_cite)
        primary_source_cite = self._cite_ids_for_rows(cite_map, selected_rows)
        background_cites = self._background_citation_groups(cite_map)
        implementation_context_cite = self._cite_suffix(background_cites, 0) or primary_source_cite
        pico_context_cite = self._cite_suffix(background_cites, 1) or primary_source_cite
        mechanism_context_cite = self._cite_suffix(background_cites, 2) or self._cite_suffix(background_cites, 1)
        positioning_intro = self._positioning_paragraph(facts, cite=pico_context_cite or self._cite_suffix(background_cites, 0))
        study_table = self._generic_study_table(selected_rows, cite_map, effect_measure)
        effect_table = (
            self._compiled_method_effect_table(facts, selected_rows, effect_measure)
            if compiled_active else
            self._generic_effect_table(selected_rows, primary.get("studies") or [], effect_measure)
        )
        grade_table = (
            self._compiled_method_certainty_table(facts)
            if compiled_active else self._fallback_grade_table(grade)
        )
        absolute_effects = facts.get("absolute_effects") or {}
        absolute_table = self._generic_absolute_effect_table(absolute_effects)
        loo_table = self._fallback_leave_one_out_table(meta_json or {})
        has_loo_table = bool(str(loo_table or "").strip())
        loo_table_number = 5 if absolute_table else 4
        absolute_result_text = self._absolute_effect_result_text(absolute_effects)
        absolute_discussion_text = self._absolute_effect_discussion_text(absolute_effects)
        source_table = self._generic_source_audit_table(selected_rows)
        figure_section = self._generic_figures_section(project, short_outcome, prisma=prisma, n_primary=n_primary)
        figure_numbers = self._defined_figure_numbers(figure_section)
        figure_text = self._figure_results_summary(figure_numbers, zh=True)
        warning_text = self._fallback_warning_text_zh(readiness.get("warnings") or [])
        extraction_backlog = readiness.get("extraction_backlog") or {}
        non_primary_backlog = self._int(extraction_backlog.get("non_primary_review_rows")) + self._int(
            extraction_backlog.get("non_primary_conflict_rows")
        )
        backlog_status_text = (
            "存在需复核的非主要分析提取行；这些记录保留在补充材料中，不改变主要合并估计。"
            if non_primary_backlog else
            "所有进入主要合成的数据行均满足当前来源核验标准。"
        )
        title = self._generic_title(
            protocol,
            intervention,
            outcome,
            report_type=facts.get("report_type"),
            facts=facts,
            allow_llm=self._runtime_llm_title_enabled(project),
        )
        model_text = self._zh_model_label(self._actual_primary_model_label(facts, primary=primary) or "random")
        null_text = "1.00" if effect_measure_key in {"OR", "RR", "HR", "IRR"} else "0"
        ci_crosses_null = (
            primary.get("ci_lower") is not None
            and primary.get("ci_upper") is not None
            and float(primary.get("ci_lower")) <= float(null_text) <= float(primary.get("ci_upper"))
        )
        p_text = self._p_text(primary.get("p_value"))
        records_identified = self._int(prisma.get("records_identified"))
        records_after_dedup = self._int(prisma.get("records_after_dedup"))
        duplicates_removed = self._int(prisma.get("duplicates_removed"))
        if not duplicates_removed and records_identified and records_after_dedup:
            duplicates_removed = max(records_identified - records_after_dedup, 0)
        dedup_phrase = (
            f"经跨来源去重和同源记录合并（移除{duplicates_removed}条）后剩余{records_after_dedup}条"
            if duplicates_removed else
            f"经去重后剩余{records_after_dedup}条"
        )
        title_abstract_screened = self._int(prisma.get("title_abstract_screened")) or records_after_dedup
        screening_entry_phrase = self._screening_entry_phrase(prisma, dedup_phrase)
        full_text_assessed = self._int(prisma.get("full_text_assessed"))
        studies_included = self._int(prisma.get("studies_included")) or n_primary
        non_primary_retained = max(0, studies_included - n_primary)
        non_primary_retained_text = (
            f"其余{non_primary_retained}条保留记录提供背景、方案、注册或次要结局信息，但未提供用于合并的主要结局数据行。"
            if non_primary_retained else
            ""
        )
        zh_question = f"在{short_population}中，{short_intervention}相较于{short_comparator}是否影响{short_outcome}"
        outcome_is_composite = self._outcome_looks_composite(short_outcome)
        outcome_is_time_to_event = effect_measure_key == "HR"
        abstract_importance = (
            f"**重要性：** {short_population}的治疗决策依赖于与目标表型、比较方式、结局定义和随访时间一致的证据。若不同研究使用相近但并不完全相同的复合终点，Meta分析需要先确认被合并的行确实回答同一个临床问题。"
            if outcome_is_composite else
            f"**重要性：** {short_population}的治疗决策依赖于与目标表型、比较方式、结局定义和随访时间一致的证据。对于{short_outcome}这类临床硬终点，Meta分析需要同时说明相对效应、绝对获益、事件判定和适用人群。"
        )
        endpoint_interpretation_intro = (
            f"如果{short_outcome}为复合终点或时间到事件结局，则需要同时关注组成事件、事件判定、随访长度和删失方式。复合终点可以提高统计效率，但若总体效应主要由较常见或较轻的组成事件驱动，其临床含义不同于关键结局同步改善。"
            if outcome_is_composite else
            f"如果{short_outcome}为连续结局，解释重点应放在测量尺度、基线值、随访时间和具有临床意义的差异阈值，而不是只看均值差是否达到统计学显著。"
            if outcome_is_continuous else
            f"如果{short_outcome}为死亡率或其它硬临床终点，解释重点应放在事件判定是否一致、随访时间是否可比、基线风险如何影响绝对获益，以及干预是否带来需要权衡的安全性问题。"
        )
        effect_measure_interpretation_intro = (
            f"对于连续结局，{effect_measure}应在原始测量尺度上解释；临床读者需要同时看到基线值、随访时间、单位和最小重要差异，才能判断均值差是否真正影响患者决策。"
            if outcome_is_continuous else
            f"对于时间到事件结局，{effect_measure}比简单事件率更能反映随访和删失信息；但不同试验的随访时间、事件判定和复合终点构成仍需在解释中保留。对于临床读者，合并{effect_measure}应与基线风险、绝对风险差和患者偏好一起理解。"
            if outcome_is_time_to_event else
            f"对于二分类或事件型结局，{effect_measure}有助于表达相对效应方向和大小，但不能替代绝对风险差、需要治疗人数和安全性权衡。对于临床读者，合并{effect_measure}应与基线风险和患者偏好一起理解。"
        )
        outcome_hierarchy_intro = (
            f"结局层级需要特别清楚。{short_outcome}若包含多个组成部分，应避免只报告总体方向而忽略组成事件的临床权重。死亡、严重不可逆事件、住院、症状变化和实验室指标变化对患者和医生的意义并不相同，合并结果应放在这个层级框架内解释。"
            if outcome_is_composite else
            f"结局层级需要特别清楚。{short_outcome}作为患者直接相关的临床结局，比替代指标更容易解释，但仍需要说明事件定义、观察窗口、失访处理和判定方式是否在研究间足够一致。"
        )
        participant_context_text = (
            "参与者总数应与事件数、随访长度和效应量尺度一起解释。大型试验通常提高精确度，但临床可信度还取决于终点定义是否一致、事件判定是否相近、背景治疗是否可比，以及主要终点是否由患者更重视的组成事件驱动。"
            if outcome_is_composite else
            "参与者总数应与事件数、随访长度和效应量尺度一起解释。大型试验通常提高精确度，但临床可信度还取决于终点定义是否一致、事件判定是否相近、背景治疗是否可比，以及事件数是否足以支持稳定估计。"
        )
        component_discussion_text = (
            f"作为复合终点的一般解释原则，{short_outcome}需要结合组成事件理解。原始试验可能报告心血管死亡、心力衰竭住院或紧急就诊等组成事件，但本综述未把组成事件作为预设次要结局分别合并；因此，总体效应不应被解释为每个组成事件均同步改善。临床应用时仍需回到原始试验的组成事件报告。"
            if outcome_is_composite else
            f"{short_outcome}属于患者直接相关的临床结局，解释时应重点关注事件判定、随访时间、基线风险和绝对效应。若不同研究在人群严重程度或背景治疗上存在差异，同一相对效应可能对应不同的绝对获益。"
        )
        component_depth_text = (
            "复合终点的组成事件尤其需要分开理解。死亡、不可逆器官损伤、住院、症状恶化和实验室指标变化的临床分量不同；如果总体效应主要来自较轻或较常见的组成事件，就应避免把结果简单解释为所有关键结局均同步改善。"
            if outcome_is_composite else
            f"对于{short_outcome}这类硬终点，读者更关心效应大小是否足以改变治疗选择，以及该获益是否在不同严重程度、年龄、合并症和背景治疗条件下仍然合理。讨论应避免把平均相对效应直接等同于所有患者的固定绝对获益。"
        )
        result_scale_text = (
            f"对于时间到事件结局，{effect_measure}保留了随访时间和删失信息，不能简单等同于臂水平事件比例。臂水平事件数有助于理解临床规模和方向，但主要效应估计仍应以研究报告的{effect_measure}及其标准误为准。"
            if outcome_is_time_to_event else
            f"对于二分类或事件型结局，{effect_measure}应解释为报告随访窗口内事件发生的相对比较。臂水平事件数有助于理解临床规模和方向，但主要效应估计仍应结合研究层面方差和逆方差权重解释。"
        )
        strength_scope_text = (
            f"本综述的优势是聚焦于明确PICO、使用随机试验中的时间到事件{effect_measure}，并把主要分析限制在直接回答{short_outcome}的研究。这样的范围有助于避免把邻近人群、二级终点或重复报告混入主要估计。"
            if outcome_is_time_to_event else
            f"本综述的优势是聚焦于明确PICO、使用随机试验中的预设{effect_measure}，并把主要分析限制在直接回答{short_outcome}的研究。这样的范围有助于避免把邻近人群、二级终点或重复报告混入主要估计。"
        )
        calculation_scale_text = (
            f"臂水平事件计数用于核对事件方向和参与者规模；对于时间到事件结局，主要合并估计以研究层面{effect_measure}及其标准误为准。"
            if outcome_is_time_to_event else
            f"臂水平事件计数用于核对事件方向和参与者规模；对于二分类或事件型结局，主要合并估计以研究层面{effect_measure}、方差和逆方差权重为准。"
        )
        if compiled_active and compiled_text.get("calculation"):
            calculation_scale_text = compiled_text["calculation"]
        model_decision_text = self._model_decision_paragraph(facts)
        model_sensitivity_text = self._model_sensitivity_sentence(facts)
        process_transparency_text = self._review_process_transparency_sentence(zh=True)
        study_intervention_text = (
            self._primary_study_intervention_sentence(facts)
            or (self._primary_study_names_sentence(facts) + self._primary_intervention_examples_sentence(facts))
        )
        abstract_downgrade_text = downgrade_text
        if "发表偏倚" in str(downgrade_text or "") and n_primary < 10:
            abstract_downgrade_text = f"仅{n_primary}项研究贡献主要合并，限制了小样本效应、发表偏倚和异质性判断"
        if compiled_active:
            model_decision_text = ""
        compiled_result_summary = str(compiled_text.get("result_summary") or "").strip()

        abstract = "\n".join([
            abstract_importance,
            f"**目的：** 评价{short_intervention}相较于{short_comparator}对{short_outcome}的影响。",
            f"**资料来源：** 检索覆盖{source_label}；检索日期为{search_date_text}；完整布尔检索式见附录1。",
            f"**研究选择：** {compiled_text.get('study_selection') if compiled_active else '纳入符合预设人群、干预、对照和主要结局的随机试验或试验结果行；相关但不满足主要分析条件的记录保留为背景或补充证据。'}",
            f"**数据提取与合成：** {compiled_text.get('abstract_synthesis') if compiled_active else f'从全文报告、注册记录和公开汇总结果中提取结局数据。研究层面{effect_measure}及标准误采用{model_text}逆方差模型进行主要合并；模型选择依据见方法部分。'}",
            f"**主要结局和指标：** {short_outcome}。",
            f"**结果：** 检索识别{records_identified}条记录，{screening_entry_phrase}，全文评估{full_text_assessed}篇。主要Meta分析纳入{n_primary}项研究{population_suffix}；{study_intervention_text}{non_primary_retained_text}入选试验记录{event_text}。{('预设合成估计为：' + compiled_result_summary) if compiled_active else f'合并效应为{effect_text}（{p_text}）。'} {heterogeneity}",
            f"**结论和意义：** 在本系统综述和Meta分析中，{('结果方向应结合预设结局编码、效应量、区间和确定性解释' if compiled_active else f'{short_intervention}相较于{short_comparator}可能与较低的{short_outcome_risk_phrase}相关')}；证据确定性评为{certainty}，主要受{abstract_downgrade_text}影响。{warning_text}",
        ])

        introduction = "\n\n".join(part for part in [
            f"{short_population}的治疗选择通常受疾病严重程度、合并症、背景治疗和随访目标影响；因此，{short_intervention}相较于{short_comparator}的证据需要放在明确人群和明确结局中解释{self._cite_suffix(background_cites, 0)}。",
            f"{short_outcome}是本综述的核心临床结局。{endpoint_interpretation_intro} {effect_measure_interpretation_intro}",
            positioning_intro,
            f"本综述的问题为：{zh_question}{pico_context_cite}。定量合成限定于直接回答这一PICO的随机试验证据，并将安全性、绝对效应和证据确定性作为临床解释的边界。",
            f"因此，本研究旨在合成{short_intervention}相较于{short_comparator}对{short_outcome}的疗效证据，并说明该估计对适用患者、决策强度和后续研究的意义。",
        ] if part)

        methods = "\n\n".join([
            "### 方案与报告框架\n"
            f"本研究遵循结构化系统综述流程，包括预设纳入标准、检索与筛选、有出处依据的数据提取、预设效应量计算、证据确定性评价和图表呈现{framework_method_cite}。本综述未进行前瞻性注册；方案要素、检索式、效应量设定和分析事实保存在导出包中。报告内容以最终纳入研究、效应量和证据确定性资料为依据{framework_method_cite}。",
            "### 纳入与排除标准\n"
            f"符合条件的记录需纳入{short_population}，比较{short_intervention}与{short_comparator}，并报告{short_outcome}或由报告文本支持其等价性的临床结局。PICO细节由方案和完整检索式限定；相关人群、二次分析、设计论文和替代结局可作为背景材料保留，但不作为独立主要分析研究。",
            "同一临床试验的多份报告在合成前进行协调。优先选择最直接报告预设主要终点的主要论文或注册结果；相近但不等同的结局、仅提供设计信息的记录或资料不足的摘要记录不进入主要合成。",
            "### 信息来源与检索策略\n"
            f"检索覆盖{source_label}；各来源初检记录数为{source_counts}。检索日期为{search_date_text}。数据库来源、全文可得性和检索日期均被记录，以支持检索过程复现；检索报告在资料允许范围内参照PRISMA-S原则{search_method_cite}。"
            # A retrieval limit or relevance cap that removed records is stated with its numbers.
            + self._screening_cap_methods_text(prisma),
            "跨来源去重和同源记录合并在记录层面完成：同一临床试验的正式论文、注册结果、二次分析、预印本或重复索引记录被视为关联记录，而不是独立研究。PRISMA中的记录数反映筛选记录，纳入研究数则反映进入主要分析的独立随机化比较。",
            "### 研究选择与数据提取\n"
            ""
            + process_transparency_text
            + "对每项可能纳入的研究，提取研究标识、结局名称、干预组和对照组事件数及分母、报告效应量、标准误和报告位置。",
            "只有与预设主要结局匹配、且为该研究最直接可用结局资料的数据，才进入定量合成。因缺失数据、重复终点层级、二级结局、原始报告信息不足或统计尺度不合适而排除的数据，保留在补充提取表中并说明原因；若不同报告给出冲突数值，应在进一步来源核实前避免把冲突较大的资料用于主要合并。",
            "### 原始报告核对\n"
            "附录2列出主要分析数据的报告位置和依据。主要分析数据应同时说明结局语境、干预与对照、用于分析的数值以及可查阅的位置。",
            "若某个数值经来源核对后需要修订，修正值应同步用于效应量计算、Meta分析、GRADE评价和正文报告。这样可以避免正文与分析数据不一致，并便于读者判断修订对最终估计的影响。",
            "### 分析单位与重复处理\n"
            + (
                compiled_text.get("unit")
                if compiled_active else
                "分析单位为独立随机化试验比较，或预设匹配综述问题的试验亚组。同一试验的论文、注册结果和二次分析视为关联来源而非独立研究，避免重复计数，并保证摘要、结果、表格和图形中的研究数指向同一组分析单位。"
            ),
            "### 统计分析\n"
            + (
                compiled_text.get("statistics") + stats_method_cite
                if compiled_active else
                f"研究层面效应量按{effect_measure}尺度保存；比值类指标在计算层使用对数尺度，报告层还原至原始尺度。逆方差权重由每条研究效应量的标准误计算；异质性以I²、Cochran Q和tau²描述。统计计算按预设统计方法完成{stats_method_cite}"
            ),
            model_decision_text,
            "若贡献研究数较少，异质性指标和小样本效应检验仅作描述性解释，不作为不存在临床差异或发表偏倚的证据。",
            "### 证据确定性与偏倚评估\n"
            f"GRADE框架用于整理偏倚风险、间接性、不一致性、不精确性和发表偏倚信息。若某些领域资料不完整，确定性评价采用保守降级并在领域理由中明确说明{certainty_bias_method_cite}",
            "间接性判断结合人群、干预、对照、结局和研究设计与研究问题的一致程度；若只是报告字段不完整但入选研究已经明确匹配，则不因字段缺失单独降低确定性。",
        ])

        results = "\n\n".join([
            f"### 检索与筛选结果\n"
            f"检索共识别{records_identified}条记录，{screening_entry_phrase}；全文评估{full_text_assessed}篇，最终纳入{studies_included}项研究，其中{n_primary}项研究进入主要Meta分析。{non_primary_retained_text}PRISMA流程见{self._figure_reference_label_zh([1]) if figure_numbers else '补充材料'}。",
            f"### 纳入研究和主要结局\n"
            f"{population_sentence}，其中{event_text}。表1列出入选研究和臂水平事件数；表2列出研究层面{effect_measure}、标准误和权重。",
            f"### 主要Meta分析\n" + (
                f"预设合成估计为：{compiled_result_summary} 效应方向按预设结局编码和效应量解释，并结合置信区间、可得的预测区间及证据确定性判断。{heterogeneity} {figure_text}"
                if compiled_active else
                f"主要合并结果为{effect_text}（{p_text}）。在本结局中，低于无效值{null_text}的比值表示干预方向更有利；因此该估计提示{short_intervention}相较于{short_comparator}可能降低{short_outcome}风险。{heterogeneity} {figure_text}"
            ),
            "",
            absolute_result_text,
            model_sensitivity_text,
            f"{n_primary}项研究的研究层面估计方向与合并结果总体一致，未见单项研究提示足以推翻主要结论的相反方向主要效应。表2给出每项研究的效应量、标准误和权重。",
            f"### 证据确定性\n"
            f"GRADE摘要见表3。当前确定性评为{certainty}，主要考虑因素为{downgrade_text}。这一判断应与文献资料完整性和风险偏倚资料一起解释，而不是仅由统计显著性决定。",
            f"由于主要合并仅纳入{n_primary}项研究，单项试验对总体估计的影响较大；异质性和发表偏倚检验的判断能力仍然有限。",
        ])

        discussion = "\n\n".join([
            (
                f"本系统综述和Meta分析的预设合成估计为：{compiled_result_summary} 主要分析纳入{n_primary}项研究；效应方向按预设结局编码解释{self._cite_suffix(background_cites, 0)}。"
                if compiled_active else
                f"本系统综述和Meta分析显示，{short_intervention}相较于{short_comparator}对{short_outcome}的合并{effect_measure}为{self._fmt(primary.get('pooled_effect'), 2)}，95% CI为{self._fmt(primary.get('ci_lower'), 2)}至{self._fmt(primary.get('ci_upper'), 2)}，{'跨越' if ci_crosses_null else '未跨越'}无效值{null_text}；{population_sentence}{self._cite_suffix(background_cites, 0)}。"
            ),
            "### 结果的临床解释\n"
            + (
                "效应大小、方向、置信区间、可得的预测区间和证据确定性需要一并解释；数值排序本身不能直接等同于临床获益。"
                if compiled_active else
                f"该相对效应提示{short_intervention}可能降低{short_outcome}风险，但临床意义取决于患者的基线风险、随访时间和结局本身的重要性。对于病情较重、近期事件风险较高或伴有多种不良预后因素的患者，相同{effect_measure}可能转化为更大的绝对获益；对于低风险或病情较稳定者，绝对获益则可能较小。"
            ),
            component_discussion_text,
            "### 与既有证据和指南的关系\n"
            f"本结果应与既有随机试验、指南背景和疾病机制一并解释{self._cite_suffix(background_cites, 1)}。由于本综述仅纳入少数研究，效应方向、临床合理性和方法学质量应作为解释背景，而不能替代更多独立研究对稳健性的确认{mechanism_context_cite}。",
            "### 临床应用\n"
            f"临床实施时，应把合并{effect_measure}转化为具体人群的绝对风险差、需要治疗人数和不良事件权衡{implementation_context_cite}。适用性较强的场景是与纳入研究在人群、干预、对照、结局定义和随访时间上相似的患者；若患者存在明显禁忌证、脆弱状态、严重合并症或监测条件不足，治疗选择需要更谨慎。",
            absolute_discussion_text,
            f"{short_intervention}还应与背景治疗、费用、可及性、患者偏好和随访监测能力共同考虑。相对效应支持总体获益方向时，临床医生仍需判断该疗效是否足以改变当前患者的治疗选择。",
            f"安全性结局未在本综述中进行定量合并，因此需要与疗效结局分开解释。即使主要终点显示有利方向，不良事件、治疗中断、器官功能变化或监测负担仍可能影响个体患者的净获益{implementation_context_cite}。",
            f"因此，本结果支持一个平衡的信息：{short_intervention}对{short_outcome}的方向有利；但最佳应用方式是将平均相对效应与患者的事件风险、合并症、监测条件、安全性边界和治疗目标相匹配{primary_source_cite}。",
            "### 优势与局限性\n",
            strength_scope_text,
            f"主要局限是合并研究数仅为{n_primary}项。即使其中部分试验规模较大，研究数过少仍限制了异质性来源、发表偏倚和亚组一致性的评价；当研究少于10项时，漏斗图不对称检验最多只能作为描述性信息{bias_method_cite}",
            compiled_text.get("limitations") if compiled_active else "此外，聚合数据Meta分析不能可靠回答个体层面的效应修饰问题。年龄、性别、疾病严重度、合并症、基线风险、地区差异和背景治疗可能改变绝对获益，但若缺少个体参与者数据或一致的亚组报告，本综述只能在试验层面谨慎讨论这些因素。",
            "### 未来研究\n",
            f"未来研究应继续区分{short_population}内部不同疾病严重程度、基线风险层级和合并症状态，并一致报告{short_outcome}、患者重要结局、生活质量和不良事件。若新试验报告与{short_outcome}一致的结果，可纳入更新合成；若新资料主要补充安全性或亚组信息，则更适合改变临床解释和证据确定性，而不一定改变主要合并估计。",
        ])

        intervention_scope_text = self._intervention_scope_sentence(facts)
        conclusion = (
            f"在{short_population}中，预设合成得到以下比较效应：{compiled_result_summary} "
            f"证据确定性为{certainty}；结果方向应按预设结局编码解释，并结合区间估计、适用性和安全性作出临床判断。"
            if compiled_active else
            f"在{short_population}中，{short_intervention}相较于{short_comparator}可能与较低的{short_outcome_risk_phrase}相关，"
            f"合并结果为{effect_text}。在证据确定性为{certainty}且仅纳入{n_primary}项研究的前提下，"
            f"{intervention_scope_text}"
            f"该结果可作为与纳入试验相似患者中是否使用{short_intervention}的依据之一；"
            "最终决策仍应结合基线风险、绝对获益、安全性、监测条件、费用和患者偏好。"
        )
        computation_record_notes = (
            self._computation_record_notes(facts, selected_rows) if compiled_active else []
        )
        calculation_notes = "\n\n".join(
            [*computation_record_notes, "表2列出用于计算的研究层面数值，附录2列出相应来源位置。"]
            if computation_record_notes else
            [
                compiled_text.get("calculation") if compiled_active else f"主要计算使用{n_primary}项主要分析研究{population_suffix}。臂水平事件计数为干预组{events_i}/{total_i}、对照组{events_c}/{total_c}。",
                f"研究层面{effect_measure}和标准误用于逆方差加权；合并估计在正文中报告为{effect_text}。",
                f"{heterogeneity} 表2列出用于计算的研究层面数值，附录2列出相应来源位置。",
                calculation_scale_text,
            ]
        )

        sections = [
            f"# {title}",
            "",
            f"## {self._t('abstract')}",
            abstract,
            "",
            f"## {self._t('introduction')}",
            introduction,
            "",
            f"## {self._t('methods')}",
            methods,
            "",
            f"## {self._t('results')}",
            results,
            "",
            f"## {self._t('discussion')}",
            discussion,
            "",
            f"## {self._t('conclusion')}",
            conclusion,
            "",
            f"## {self._t('tables')}",
            "### 表1. 选定主要分析行的基本特征",
            study_table,
            "",
            f"### 表2. {compiled_text.get('table2_title') if compiled_active else f'研究层面{effect_measure}估计值和权重'}",
            effect_table,
            "",
            "### 表3. GRADE证据概要",
            grade_table,
            "",
            *([
                "### 表4. 绝对效应解释",
                absolute_table,
                "",
            ] if absolute_table else []),
            *([
                f"### 表{loo_table_number}. 逐一剔除敏感性分析",
                loo_table,
                "",
            ] if has_loo_table else []),
            f"## {self._t('figures')}",
            figure_section,
            "",
            f"## {self._t('supplementary')}",
            "### 附录1. 完整检索式",
            full_query_block,
            "",
            "### 附录2. 主要分析记录的来源核验",
            source_table,
            "",
            "### 附录3. 主要Meta分析计算说明",
            calculation_notes,
            "",
            "### 附录4. PRISMA 2020清单",
            self._fallback_prisma_2020_checklist(prisma=prisma, search_date=search_date_text, has_rob=True, has_grade=bool(grade_outcomes)),
            "",
            "### 附录5. PRISMA-S清单",
            self._fallback_prisma_s_checklist(search=search, search_date=search_date_text),
            "",
            "### 附录6. ROBIS评价",
            self._fallback_robis_assessment(readiness=readiness, n_primary=n_primary),
            "",
            "### 附录7. 未进入主要合成的上下文来源记录",
            "除主要合成记录外，未保留其它需要编号引用的上下文来源记录。",
            "",
            self._declarations_section(),
            "",
            f"## {self._t('references')}",
            refs_text,
        ]
        manuscript_text = "\n".join(sections).strip() + "\n"
        if outcome_is_continuous:
            manuscript_text = self._adapt_continuous_outcome_language(manuscript_text, outcome=short_outcome)
        manuscript = self._polish_publication_body_language(manuscript_text, template_vocabulary=True)
        manuscript = self._backfill_publication_figure_references(manuscript)
        manuscript = self._backfill_publication_figure_legends(manuscript)
        manuscript = self._backfill_publication_table_notes(manuscript)
        manuscript = self._normalize_citation_marker_style(manuscript, lang=self._lang)
        return self._normalize_structured_abstract_spacing(manuscript)

    def _write_generic_meta_fallback_report(
        self,
        *,
        protocol: ResearchProtocol,
        facts: dict,
        prisma_data: dict,
        grade_profile: GRADEProfile | None,
        project: Project | None = None,
        ref_manager: ReferenceManager | None = None,
    ) -> str:
        """Build a domain-neutral fact-locked manuscript from structured analysis records."""
        if self._zh:
            return self._write_generic_meta_fallback_report_zh(
                protocol=protocol,
                facts=facts,
                prisma_data=prisma_data,
                grade_profile=grade_profile,
                project=project,
                ref_manager=ref_manager,
            )

        primary = facts.get("primary_effect") or {}
        studies = facts.get("studies") or {}
        prisma = facts.get("prisma") or {}
        search = facts.get("search") or {}
        readiness = facts.get("evidence_readiness") or {}
        selected_rows = readiness.get("selected_primary_rows") or []
        compiled_text = self._compiled_method_article_text(facts, zh=False)
        compiled_active = bool(compiled_text.get("active"))
        population = facts.get("primary_population") or {}
        grade_outcomes = (facts.get("grade") or {}).get("outcomes") or []
        grade = grade_outcomes[0] if grade_outcomes else {}
        certainty = grade.get("certainty") or "Not assessed"
        downgrade_text = self._fallback_grade_downgrade_text(grade)
        effect_measure = primary.get("effect_measure", protocol.effect_measure)
        effect_measure_key = str(effect_measure or "").upper()
        outcome_is_continuous = effect_measure_key in {"MD", "SMD", "WMD"}
        effect_text = self._fallback_effect_text(primary, effect_measure)
        outcome = self._reporting_outcome_label(facts, protocol, zh=False)
        intervention = protocol.pico.intervention or "the intervention"
        comparator = protocol.pico.comparator or "the comparator"
        target_population = protocol.pico.population or "the target population"
        short_intervention = self._concise_intervention_label(intervention)
        short_comparator = self._concise_comparator_label(comparator)
        short_outcome = self._concise_outcome_label(outcome)
        short_population = self._concise_population_label(target_population)
        intervention_verb = self._was_were_for_label(short_intervention)
        intervention_auxiliary = self._has_have_for_label(short_intervention)
        intervention_risk_verb = "lower" if intervention_verb == "were" else "lowers"
        sentence_initial_outcome = self._sentence_initial_label(short_outcome)
        n_primary = self._int(primary.get("n_studies")) or studies.get("primary_analysis_count", 0)
        total_n = self._int(population.get("selected_total_participants"))
        population_suffix = f" and {total_n:,} participants" if total_n else ""
        population_sentence = (
            f"Contributing arms included {total_n:,} participants"
            if total_n else "The total sample size of the contributing arms was not fully reported"
        )
        events_i = self._int(population.get("selected_events_intervention"))
        total_i = self._int(population.get("selected_total_intervention"))
        events_c = self._int(population.get("selected_events_control"))
        total_c = self._int(population.get("selected_total_control"))
        primary_event_label = self._generic_event_label(effect_measure)
        event_text = (
            f"study-level mean-difference estimates for {short_outcome}"
            if outcome_is_continuous else
            f"{events_i}/{total_i} {primary_event_label} in the intervention groups and "
            f"{events_c}/{total_c} {primary_event_label} in the control groups"
            if total_i and total_c else
            "source-linked arm-level data were available for the selected primary rows"
        )
        source_names = self._source_names_for_manuscript(search)
        source_label = self._en_source_label_list(source_names)
        source_counts = self._fallback_source_counts(search.get("source_counts") or {})
        source_reproducibility_methods_note = self._source_reproducibility_methods_note(source_names)
        search_date_text = self._fallback_search_date(search)
        search_query = search.get("query") or ""
        full_query_block = f"```text\n{search_query.strip()}\n```" if search_query.strip() else "Not available."
        meta_json = project.load_json("meta_results.json", subdir="analysis") if project and not compiled_active else {}
        method_heterogeneity = (facts.get("synthesis_result") or {}).get("heterogeneity") or {}
        q_stat = method_heterogeneity.get("q") if compiled_active else self._maybe_get(meta_json, "primary_outcome", "q_statistic")
        q_p = method_heterogeneity.get("q_p_value") if compiled_active else self._maybe_get(meta_json, "primary_outcome", "q_p_value")
        i2 = primary.get("i_squared")
        tau2 = primary.get("tau_squared")
        if i2 is not None and n_primary < 3:
            heterogeneity = (
                f"Heterogeneity statistics were I²={self._fmt(i2, 1)}%, Cochran Q={self._fmt(q_stat, 2)}, "
                f"{self._p_text(q_p)}, and tau²={self._fmt(tau2, 3)}; because only {n_primary} studies "
                "contributed, these statistics were descriptive and could not exclude clinically important differences."
            )
        elif i2 is not None:
            heterogeneity = (
                f"Heterogeneity statistics were I²={self._fmt(i2, 1)}%, Cochran Q={self._fmt(q_stat, 2)}, "
                f"{self._p_text(q_p)}, and tau²={self._fmt(tau2, 3)}."
            )
        else:
            heterogeneity = "Heterogeneity statistics were not available."
        refs_text, cite_map = self._generic_references(ref_manager)
        prisma_cite = self._cite_ids(cite_map, "methodology:prisma_2020")
        search_method_cite = self._cite_ids(cite_map, "methodology:prisma_search")
        stats_method_cite = self._cite_ids(
            cite_map,
            "methodology:cochrane_handbook",
            "methodology:dersimonian_laird",
            "methodology:heterogeneity_i2",
        )
        certainty_method_cite = self._cite_ids(cite_map, "methodology:rob2", "methodology:grade_handbook")
        bias_method_cite = self._cite_ids(cite_map, "methodology:egger_bias")
        primary_source_cite = self._cite_ids_for_rows(cite_map, selected_rows)
        study_table = self._generic_study_table(selected_rows, cite_map, effect_measure)
        effect_table = (
            self._compiled_method_effect_table(facts, selected_rows, effect_measure)
            if compiled_active else
            self._generic_effect_table(selected_rows, primary.get("studies") or [], effect_measure)
        )
        grade_table = (
            self._compiled_method_certainty_table(facts)
            if compiled_active else self._fallback_grade_table(grade)
        )
        absolute_effects = facts.get("absolute_effects") or {}
        absolute_table = self._generic_absolute_effect_table(absolute_effects)
        absolute_result_text = self._absolute_effect_result_text(absolute_effects)
        absolute_discussion_text = self._absolute_effect_discussion_text(absolute_effects)
        absolute_final_clinical_point = (
            (
                absolute_discussion_text or
                f"A final clinical point is that mean differences are easiest to misinterpret when they are separated from the measurement scale and the patient's starting value. Reporting a {effect_measure} without units, baseline value, follow-up timing, or a clinically meaningful difference threshold can make a modest change look decisive or make a meaningful change look abstract. Future updates of this review should therefore report absolute mean changes, responder thresholds, and patient-centered interpretations whenever reliable scale anchors are available."
            )
            if outcome_is_continuous else
            absolute_discussion_text or
            "A final clinical point is that relative treatment effects are easiest to misinterpret when they are separated from the patient's starting risk. Reporting a relative estimate without a plausible baseline risk can make a modest absolute gain look dramatic or make a substantial gain look abstract. Future updates of this review should therefore add absolute-effect scenarios whenever reliable baseline risks are available, especially for patient groups that differ by severity, age, comorbidity, care setting, or treatment timing. Those scenarios would make the review more useful for bedside counseling and policy decisions, and they would help distinguish a statistically convincing result from a recommendation that is clinically compelling for a specific patient population in routine care."
        )
        source_table = self._generic_source_audit_table(selected_rows)
        figure_section = self._generic_figures_section(project, outcome, prisma=prisma, n_primary=n_primary)
        warning_text = self._fallback_warning_text(readiness.get("warnings") or [])
        title = self._generic_title(
            protocol,
            intervention,
            outcome,
            report_type=facts.get("report_type"),
            facts=facts,
            allow_llm=self._runtime_llm_title_enabled(project),
        )
        model_text = self._actual_primary_model_label(facts, primary=primary) or "random"
        primary_model_text = "fixed-effect" if model_text == "fixed" else "random-effects" if model_text == "random" else model_text
        null_text = "1.00" if effect_measure_key in {"OR", "RR", "HR", "IRR"} else "0"
        ci_crosses_null = (
            primary.get("ci_lower") is not None
            and primary.get("ci_upper") is not None
            and float(primary.get("ci_lower")) <= float(null_text) <= float(primary.get("ci_upper"))
        )
        p_text = self._p_text(primary.get("p_value"))
        records_identified = self._int(prisma.get("records_identified"))
        records_after_dedup = self._int(prisma.get("records_after_dedup"))
        duplicates_removed = self._int(prisma.get("duplicates_removed"))
        if not duplicates_removed and records_identified and records_after_dedup:
            duplicates_removed = max(records_identified - records_after_dedup, 0)
        dedup_phrase = (
            f"after cross-source deduplication and record consolidation removed {duplicates_removed} records, "
            f"{records_after_dedup} unique records remained"
            if duplicates_removed else
            f"{records_after_dedup} records remained after deduplication"
        )
        title_abstract_screened = self._int(prisma.get("title_abstract_screened")) or records_after_dedup
        screening_entry_phrase = self._screening_entry_phrase(prisma, dedup_phrase)
        screening_results_text = self._screening_entry_phrase(
            prisma,
            (
                f"After cross-source deduplication and record consolidation removed {duplicates_removed} records, "
                f"{records_after_dedup} unique records remained"
            ),
        )
        full_text_assessed = self._int(prisma.get("full_text_assessed"))
        studies_included = self._int(prisma.get("studies_included")) or n_primary
        non_primary_retained = max(0, studies_included - n_primary)
        non_primary_retained_text = (
            f"The remaining {non_primary_retained} retained records supplied background, protocol, registry, safety, "
            "or secondary-outcome information but did not provide the selected primary-outcome row for pooling."
            if non_primary_retained else
            ""
        )
        review_inclusion_text = (
            f"The review retained {studies_included} full-text records as eligible or contextual evidence. "
            if studies_included and studies_included != n_primary else
            ""
        )
        background_cites = self._background_citation_groups(cite_map)
        outcome_is_composite = self._outcome_looks_composite(short_outcome)
        outcome_is_time_to_event = effect_measure_key == "HR"
        if outcome_is_continuous:
            effect_measure_intro = (
                f"For continuous outcomes, the {effect_measure} summarizes the between-group difference in mean values or mean change on the outcome's measurement scale. Its clinical meaning depends on units, baseline value, follow-up timing, direction of desirable change, and whether the estimate reaches a clinically meaningful difference."
            )
            endpoint_scale_methods = (
                "When the selected endpoint was continuous, the reported mean difference and standard error were kept on the measurement scale specified by the protocol. Change-from-baseline and final-value estimates were not treated as interchangeable unless the protocol explicitly allowed that harmonization."
            )
            result_scale_context = (
                f"For a continuous endpoint, the {effect_measure} should be interpreted on the measurement scale of {short_outcome}. Study-level variances determine the inverse-variance weights, while units, baseline value, follow-up timing, and clinically meaningful difference thresholds determine whether the numerical shift is clinically important."
            )
            followup_discussion_context = (
                "Duration of follow-up also shapes interpretation. For continuous outcomes, early and later measurements may reflect different constructs, such as initial biologic response, sustained control, treatment adherence, or regression toward baseline. Interpret the mean difference with the measurement time point rather than as a permanent patient-level state."
            )
            strength_scope_context = (
                f"A strength of this synthesis is its focused PICO, use of randomized trial evidence, and reliance on protocol-selected {effect_measure} estimates for a clinically important continuous endpoint. This scope reduces the chance of mixing incompatible scales, time points, secondary endpoints, or duplicate reports into the primary estimate."
            )
            calculation_scale_context = (
                f"Continuous-outcome calculations are shown on the selected measurement scale; the pooled estimate is based on study-level {effect_measure} estimates and variances rather than on participant counts or collapsed group totals."
            )
        elif outcome_is_time_to_event:
            effect_measure_intro = (
                f"For time-to-event outcomes, the {effect_measure} retains information about follow-up and censoring that a simple event proportion cannot capture. However, differences in follow-up, event adjudication, and component definitions still need to be considered when translating the pooled estimate into bedside decisions."
            )
            endpoint_scale_methods = (
                "When the selected endpoint was time-to-event, the reported hazard ratio was kept on its original scale rather than reconstructed from event totals. When the selected endpoint was binary, the arm-level counts were used to derive the study-level log effect and variance. This distinction prevents the manuscript from forcing unlike endpoints into a single simplified data shape."
            )
            result_scale_context = (
                f"For a time-to-event endpoint, the {effect_measure} should be interpreted as an estimate that preserves follow-up time and censoring information. Aggregate event counts are useful for clinical orientation, but they do not replace the reported trial-level {effect_measure} and standard error used in the inverse-variance synthesis."
            )
            followup_discussion_context = (
                "Duration of follow-up should also temper interpretation. A time-to-event estimate summarizes risk over the trial follow-up period, but clinicians may be interested in both early decompensation prevention and longer-term trajectories. If benefit appears early and persists, the treatment may be valuable for stabilization; if benefit emerges slowly, adherence and long-term tolerability become more central."
            )
            strength_scope_context = (
                f"A strength of this synthesis is its focused PICO, use of randomized trial evidence, and reliance on time-to-event {effect_measure} estimates for a clinically important endpoint. This scope reduces the risk of mixing adjacent populations, secondary endpoints, or duplicate reports into the primary estimate."
            )
            calculation_scale_context = (
                f"Aggregate event counts are shown for clinical orientation; for time-to-event outcomes, the pooled estimate is based on trial-level {effect_measure} estimates and standard errors."
            )
        else:
            effect_measure_intro = (
                f"For binary or event-count outcomes, the {effect_measure} summarizes relative event occurrence between groups over the reported follow-up. Differences in follow-up duration, event ascertainment, and baseline risk still need to be considered when translating the pooled estimate into bedside decisions."
            )
            endpoint_scale_methods = (
                "When the selected endpoint was binary or event-count based, arm-level events and denominators were used where available to derive the study-level log effect and variance. Reports with incompatible follow-up, outcome hierarchy, or effect-measure scale were kept outside the primary synthesis unless they could be reconciled without changing the clinical question."
            )
            result_scale_context = (
                f"For an event-count endpoint, the {effect_measure} should be interpreted as a relative comparison of event occurrence over the reported follow-up. Aggregate counts help readers understand clinical magnitude, while study-level variances determine the inverse-variance weights used in the pooled estimate."
            )
            followup_discussion_context = (
                "Duration of follow-up should also temper interpretation. For event-count outcomes, the relative estimate depends on the window over which events were counted. A short follow-up may capture early treatment effects but miss delayed harms or later relapse, whereas longer follow-up can make adherence, co-interventions, and competing events more influential."
            )
            strength_scope_context = (
                f"A strength of this synthesis is its focused PICO, use of randomized trial evidence, and reliance on protocol-selected {effect_measure} estimates for a clinically important endpoint. This scope reduces the risk of mixing adjacent populations, secondary endpoints, or duplicate reports into the primary estimate."
            )
            calculation_scale_context = (
                f"Aggregate event counts are shown for clinical orientation; for binary or event-count outcomes, the pooled estimate is based on study-level {effect_measure} estimates and variances rather than on an unweighted collapsed event table."
            )
        intro_population_context = (
            f"{short_population} are clinically heterogeneous, with treatment decisions shaped by baseline value, disease duration, comorbidity, background care, feasibility, and follow-up duration. "
            f"For {short_outcome}, the clinical question must be defined before estimates are pooled{self._cite_suffix(background_cites, 0)}."
            if outcome_is_continuous else
            f"{short_population} are clinically heterogeneous, with treatment decisions shaped by disease severity, baseline risk, comorbidity, background care, feasibility, and follow-up duration. "
            f"For {short_outcome}, the clinical question must be defined before estimates are pooled{self._cite_suffix(background_cites, 0)}."
        )
        endpoint_intro = (
            f"{sentence_initial_outcome} is a composite endpoint, so its clinical interpretation depends on whether the treatment effect is driven by the most patient-important components, by more frequent but less severe events, or by both."
            if outcome_is_composite else
            f"{sentence_initial_outcome} is a continuous outcome, so its interpretation depends on the measurement scale, baseline value, follow-up timing, missing-data handling, and the threshold for a clinically meaningful difference."
            if outcome_is_continuous else
            f"{sentence_initial_outcome} is a patient-important clinical endpoint. Its interpretation depends on consistent event definitions, comparable follow-up windows, outcome adjudication, and the baseline risk of the patients to whom the result will be applied."
        )
        focused_population_context = (
            f"Focused meta-analyses can be more useful for clinical decisions than broad all-comer syntheses when the treatment question concerns a specific clinical phenotype. In {short_population}, disease severity, comorbidity, prior treatment, baseline value, background care, and local practice can all change whether the same mean difference is clinically meaningful."
            if outcome_is_continuous else
            f"Focused meta-analyses can be more useful for clinical decisions than broad all-comer syntheses when the treatment question concerns a specific clinical phenotype. In {short_population}, disease severity, comorbidity, prior events, background care, and local practice can all change absolute risk and therefore change the expected absolute benefit of the same relative effect."
        )
        safety_intro = (
            f"Safety is also central to the use of {short_intervention}. Adverse events, treatment discontinuation, organ-function changes, infection risk, hemodynamic effects, and monitoring requirements can modify the net benefit for individual patients, so efficacy findings require parallel assessment of safety and feasibility."
        )
        result_endpoint_context = (
            "The clinical meaning of the pooled estimate is best understood by considering the endpoint components and the time horizon over which events accrue. Component results should be reviewed alongside the composite estimate whenever they are available."
            if outcome_is_composite else
            f"The clinical meaning of the pooled estimate is best understood by considering how {short_outcome} was measured, whether change scores or final values were used, and whether the follow-up time point corresponds to the decision the reader needs to make."
            if outcome_is_continuous else
            f"The clinical meaning of the pooled estimate is best understood by considering the event definition and the time horizon over which {short_outcome} was measured. For a hard clinical endpoint, consistency of adjudication and follow-up helps readers decide whether the average effect is applicable to their patients."
        )
        participant_context = (
            "The participant total should be interpreted together with event counts, follow-up, endpoint definition, and the effect-measure scale. A large participant count improves precision, but clinical confidence also depends on whether outcome adjudication, background care, and the component events of a composite endpoint were comparable across studies."
            if outcome_is_composite else
            "The participant total should be interpreted together with standard errors, follow-up, endpoint definition, and the measurement scale. A large participant count improves precision, but clinical confidence also depends on whether baseline values, outcome instruments, missing-data handling, and background care were comparable across studies."
            if outcome_is_continuous else
            "The participant total should be interpreted together with event counts, follow-up, endpoint definition, and the effect-measure scale. A large participant count improves precision, but clinical confidence also depends on whether outcome adjudication, background care, and event ascertainment were comparable across studies."
        )
        clinical_interpretation = (
            f"The pooled mean difference suggests that {short_intervention} shifted {short_outcome} in the favorable direction compared with {short_comparator}, but the clinical impact depends on measurement scale, baseline value, follow-up duration, disease severity, and whether the change reaches a clinically meaningful difference for patients."
            if outcome_is_continuous else
            f"The pooled relative effect suggests that {short_intervention} {intervention_risk_verb} the risk of {short_outcome}, but the clinical impact depends on baseline risk, follow-up duration, disease severity, and the feasibility of using the intervention in the target setting."
        )
        component_interpretation = (
            f"Because {short_outcome} is a composite endpoint, component events should be reviewed as an interpretive framework rather than assumed from the pooled composite estimate. The primary trials may report cardiovascular death, heart failure hospitalization, or urgent-visit components, but this review did not prespecify a separate component-outcome meta-analysis; the composite result should therefore not be presented as proof that each component improved to the same extent."
            if outcome_is_composite else
            f"Because {short_outcome} is continuous, interpretation should focus on the outcome instrument, unit of measurement, baseline value, follow-up time point, missing data, and the threshold at which a mean shift becomes meaningful to patients or clinicians."
            if outcome_is_continuous else
            f"Because {short_outcome} is not being treated as a composite endpoint in this synthesis, interpretation should focus on the event definition, timing, ascertainment, and absolute effect; component-event tradeoffs are outside this analysis."
        )
        relation_context = (
            f"The direction of effect belongs in the context of prior randomized evidence, clinical rationale, and current practice{self._cite_suffix(background_cites, 1)}. Because the synthesis may include only a small number of trials, coherence with clinical rationale is supportive context, not a substitute for additional independent evidence."
        )
        application_context = (
            f"Clinical use should translate the pooled {effect_measure} into the original measurement units, expected change from baseline value, and clinically meaningful difference for the target setting. Applicability is strongest for patients resembling the included trials; decisions should be more cautious when baseline control, comorbidity, treatment burden, monitoring constraints, or limited treatment access could change the benefit-harm balance."
            if outcome_is_continuous else
            f"Clinical use should translate the pooled {effect_measure} into absolute risk difference and number needed to treat for the target setting. Applicability is strongest for patients resembling the included trials; decisions should be more cautious when contraindications, frailty, competing conditions, monitoring constraints, or limited treatment access could change the benefit-harm balance."
        )
        background_care_context = (
            f"{short_intervention} should also be interpreted alongside background care. Clinicians should consider co-interventions, disease severity, organ function, adherence, cost, access, patient preference, and follow-up capacity; the pooled estimate is not a stand-alone treatment rule."
        )
        absolute_risk_context = (
            "The clinical effect is likely to vary across the baseline-value spectrum. Patients with poorer starting control may have more room for improvement, whereas patients already near target may experience a smaller observable mean change even when the direction of effect is similar."
            if outcome_is_continuous else
            "The absolute effect is likely to vary across the risk spectrum. Patients with higher expected event rates may obtain larger absolute reductions from the same relative effect, whereas lower-risk patients may have a similar relative direction but a smaller short-term absolute benefit."
        )
        decision_priority_context = (
            "Clinical interpretation should therefore link the pooled estimate to patient priorities: preventing serious outcomes, reducing symptoms and service use, minimizing treatment burden, avoiding adverse effects, controlling costs, and respecting treatment goals."
        )
        endpoint_structure_context = (
            "The component structure of the endpoint should be reviewed when the primary outcome is composite. Without a separate component-level synthesis, the composite estimate should be interpreted as the prespecified endpoint result, not as evidence that every patient-important component improves to the same extent."
            if outcome_is_composite else
            f"For {short_outcome}, the more important interpretive issue is whether the same measurement scale, direction of desirable change, and follow-up time point were used across studies to support a common clinical inference."
            if outcome_is_continuous else
            f"For {short_outcome}, the more important interpretive issue is whether event definitions and follow-up were similar enough across studies to support a common clinical inference."
        )
        patient_selection_context = (
            f"Patient selection should account for how closely the target population resembles the included trial populations. Baseline value, disease duration, comorbid illness, background care, adherence, and care setting can all influence the expected mean change and the practical safety margin."
            if outcome_is_continuous else
            f"Patient selection should account for how closely the target population resembles the included trial populations. Severity, timing of treatment, comorbid illness, baseline event risk, background care, and care setting can all influence the expected absolute benefit and the practical safety margin."
        )
        monitoring_context = (
            "Background treatment and monitoring capacity can modify both treatment response and tolerability. Patients with higher starting values may show more room for improvement but may also need closer monitoring for adverse effects, adherence, and co-interventions that influence the measured outcome."
            if outcome_is_continuous else
            "Background treatment and monitoring capacity can modify both absolute benefit and tolerability. Patients with more severe illness may have more risk to reduce but may also be more vulnerable to complications, whereas more stable patients may tolerate treatment easily but have fewer preventable events over a short time horizon."
        )
        organ_function_context = (
            "Organ function and laboratory changes should be interpreted in clinical context. The practical question is whether the patient remains stable and whether monitoring can distinguish expected treatment-related changes from clinically important deterioration."
        )
        comorbidity_context = (
            "Comorbidity status should not be treated as the only determinant of benefit. Trial-level averages can guide practice, but age, competing illnesses, baseline severity, co-medication, and patient priorities may change the net value of treatment for an individual patient."
        )
        quality_context = (
            f"Quality-of-life and functional outcomes should be considered alongside {short_outcome}. A treatment that improves a hard endpoint may still differ in symptom burden, treatment convenience, or long-term adherence, and those outcomes should be synthesized separately when reported inconsistently."
        )
        health_system_context = (
            "Health-system context also affects interpretation. Thresholds for hospitalization, follow-up intensity, resource availability, and access to the intervention can change how a relative effect translates into absolute benefit and service use."
        )
        guideline_context = (
            "For guideline panels, the result supports considering the intervention within a broader care strategy, but the strength of recommendation should reflect certainty, feasibility, patient values, equity, and resource use."
        )
        communication_context = (
            f"For clinicians, the most useful way to communicate the finding is patient-centered: {short_intervention} appears to improve the mean level of {short_outcome}, while treatment decisions still require attention to baseline value, expected clinical magnitude, adverse effects, monitoring, cost, and patient goals."
            if outcome_is_continuous else
            f"For clinicians, the most useful way to communicate the finding is patient-centered: {short_intervention} appears to move {short_outcome} in a favorable direction, while treatment decisions still require attention to baseline risk, expected absolute benefit, adverse effects, monitoring, cost, and patient goals."
        )
        followup_context = (
            "Clinical follow-up should be planned before treatment is started. Patients need a clear explanation of expected benefits, warning symptoms, when to seek reassessment, and how follow-up will monitor both effectiveness and harms."
        )
        implementation_context = (
            "The same considerations are important after the first treatment decision. Early contact can identify adverse effects, adherence problems, access barriers, or clinical deterioration before they lead to discontinuation or loss of benefit."
        )
        care_team_context = (
            "Multidisciplinary care may make the evidence easier to implement when monitoring, counseling, and follow-up responsibilities are shared across clinicians, pharmacists, nurses, and primary-care teams."
        )
        strategy_context = (
            f"The result is one part of a full therapeutic strategy. {short_population} often require assessment of competing diagnoses, comorbidities, background treatments, prognosis, patient preferences, and care access before a pooled estimate can be translated into practice."
        )
        shared_decision_context = (
            "There are also implications for shared decision making. Presenting the mean difference in familiar units, alongside an explanation of clinically meaningful change, helps align evidence with patient goals and avoids reducing the decision to statistical significance."
            if outcome_is_continuous else
            "There are also implications for shared decision making. Presenting both the relative effect and expected absolute benefit helps align evidence with patient goals and avoids reducing the decision to statistical significance."
        )
        timing_context = (
            "The timing of treatment initiation remains clinically relevant. Acute, recovering, and stable patients may differ in baseline risk, monitoring needs, co-interventions, and the tradeoff between early benefit and early harm."
        )
        natural_history_context = (
            f"The evidence should also be interpreted against the natural history of {short_population}. Improving {short_outcome} may have downstream consequences for symptoms, function, treatment escalation, resource use, and long-term prognosis, but those consequences should be supported by clinical context rather than inferred from the mean difference alone."
            if outcome_is_continuous else
            f"The evidence should also be interpreted against the natural history of {short_population}. Preventing or delaying {short_outcome} may have downstream consequences for function, future treatment tolerance, resource use, caregiver burden, and long-term prognosis."
        )
        comorbidity_translation_context = (
            f"Comorbidity patterns further complicate translation. A pooled estimate across trials gives the best available average effect, but clinicians should still ask whether the patient's dominant risks resemble those represented in the trial populations."
        )
        balanced_message = (
            f"The analysis therefore supports a balanced message: the treatment effect is directionally favorable for {short_outcome}, but the best clinical use comes from matching that mean difference to the patient's baseline value, treatment goals, monitoring capacity, and preferences."
            if outcome_is_continuous else
            f"The analysis therefore supports a balanced message: the treatment effect is directionally favorable for {short_outcome}, but the best clinical use comes from matching that evidence to the patient's event risk, competing conditions, monitoring capacity, and goals of care."
        )
        competing_risk_context = (
            "Interpreting the pooled estimate also requires attention to competing risks. Frailty, comorbid illness, non-target events, and treatment burden can shape priorities differently across patients even when the relative effect is similar."
        )
        persistence_context = (
            "Treatment persistence is another practical consideration. Trial benefits assume that patients can receive the intervention and remain under follow-up long enough to experience event reduction; routine care may require counseling, access support, and early safety review."
        )
        reporting_context = (
            f"The findings also have implications for outcome reporting in future evidence syntheses. Mortality, disease-specific events, serious adverse events, patient-reported outcomes, functional status, and treatment discontinuation should be reported separately whenever possible."
        )
        future_research_context = (
            f"For researchers, the findings highlight the need for consistent reporting of endpoint definitions, safety events, patient-centered outcomes, and prespecified subgroups across {short_population}. Future trials and extension studies should make it easier to distinguish whether benefits are uniform across severity strata, comorbidity profiles, care settings, and treatment timing."
        )
        safety_limitation_context = (
            "Safety data from the included reports were retained for descriptive interpretation. Safety outcomes were not "
            "quantitatively pooled in this primary efficacy synthesis, so these data require separate benefit-harm "
            "interpretation. Even when the primary efficacy endpoint favors treatment, serious adverse events, treatment "
            "discontinuation, organ-function changes, infections, bleeding, hemodynamic instability, or other harms can "
            "alter the net benefit for an individual patient."
        )
        source_reproducibility_context = self._source_reproducibility_limitation_context(source_names)
        aggregate_data_context = (
            "Aggregate-data meta-analysis also cannot reliably answer individual-level effect modification. Age, sex, baseline severity, comorbidities, regional practice, and background treatment may change absolute benefit, but trial-level subgroup reports are often inconsistently defined and vulnerable to selective reporting."
        )
        if compiled_active and compiled_text.get("limitations"):
            aggregate_data_context = compiled_text["limitations"]
        future_update_context = (
            f"Future studies should report the units, baseline values, follow-up time points, variance measures, patient-centered thresholds, safety outcomes, and prespecified subgroup effects consistently across {short_population}. New trials reporting a compatible result for {short_outcome} can update the primary synthesis; new reports that mainly clarify safety or applicability may change interpretation and certainty without changing the pooled efficacy estimate."
            if outcome_is_continuous else
            f"Future studies should report component outcomes, patient-centered outcomes, safety events, and prespecified subgroup effects consistently across {short_population}. New trials reporting a compatible result for {short_outcome} can update the primary synthesis; new reports that mainly clarify safety or applicability may change interpretation and certainty without changing the pooled efficacy estimate."
        )
        extraction_fields_text = (
            "For each potentially eligible study, extracted fields included study identifier, outcome name, mean difference or mean-change estimate, standard error or variance information, sample size, measurement scale, follow-up time point, and report location."
            if outcome_is_continuous else
            "For each potentially eligible study, extracted fields included study identifier, outcome name, arm-level events and denominators where available, reported effect estimate, standard error, and report location."
        )
        pooled_methods_result_text = (
                f"The primary pooled estimate was {effect_text}, with {p_text}. {heterogeneity} Participant totals are reported for clinical orientation, and the pooled {effect_measure} used the study-level mean-difference estimates and variance information selected for the primary analysis."
            if outcome_is_continuous else
                f"The primary pooled estimate was {effect_text}, with {p_text}. {heterogeneity} Aggregate events and denominators are reported for clinical orientation, and the pooled {effect_measure} used the study-level effects and variance information selected for the primary analysis."
        )
        if compiled_active and compiled_text.get("result_summary"):
            pooled_methods_result_text = (
                f"The prespecified synthesis produced the following estimates: "
                f"{compiled_text['result_summary']} {heterogeneity}"
            )
        model_interpretation_text = (
            "The primary model was interpreted alongside the clinical direction of effect, the width of the confidence interval, the number of participants represented by the included trial comparisons, and the measurement scale of the continuous outcome. A statistically significant mean difference can still be difficult to translate into practice if the unit, baseline value, follow-up timing, or clinically meaningful difference threshold is unclear. Conversely, a confidence interval compatible with a small but meaningful shift may remain clinically important when the outcome guides treatment escalation or long-term care."
            if outcome_is_continuous else
            "The primary model was interpreted alongside the clinical direction of effect, the width of the confidence interval, and the absolute number of participants and events represented by the included trial comparisons. A statistically significant relative effect can still be difficult to translate into practice if the baseline risk differs substantially across settings. Conversely, a confidence interval that is compatible with modest benefit and modest harm may remain clinically important when the outcome is severe or the intervention is low cost."
        )
        included_studies_table_text = (
            f"The primary quantitative synthesis included {n_primary} studies{population_suffix}. Table 1 lists only the studies included in the primary meta-analysis, with report location, measurement context, and reported trial-level estimate. These studies matched the prespecified population and continuous endpoint most directly."
            if outcome_is_continuous else
            f"The primary quantitative synthesis included {n_primary} studies{population_suffix}. Table 1 lists only the studies included in the primary meta-analysis, with report location, event counts where available, and reported trial-level estimate. Other assessed full-text records are handled as excluded or contextual records and are not counted as included studies. These studies matched the prespecified population and endpoint most directly."
        )
        outcome_lead = self._outcome_lead_phrase(outcome)
        primary_outcome_direction_text = (
            f"For {outcome_lead}, the included trial comparisons recorded {event_text}. The pooled result was {effect_text}, with {p_text}. {heterogeneity} The direction of benefit was interpreted according to the prespecified clinical meaning of lower or higher {short_outcome}, not by the sign of the mean difference alone."
            if outcome_is_continuous else
            f"For {outcome_lead}, the included trial comparisons recorded {event_text}{primary_source_cite}. The pooled result was {effect_text}, with {p_text}. {heterogeneity} The point estimate favored the intervention when values below the null indicated benefit."
        )
        if compiled_active and compiled_text.get("result_summary"):
            primary_outcome_direction_text = (
                "The prespecified synthesis estimates were: "
                + compiled_text["result_summary"]
                + " Effect direction was interpreted according to the prespecified outcome coding and effect measure; confidence intervals, prediction intervals when available, and certainty were considered together."
            )
        observed_data_text = (
            f"{population_sentence}. The analyzed data yielded study-level {effect_measure} estimates for {short_outcome}. These estimates help orient the clinical magnitude of the evidence, while inverse-variance weighting preserves trial-level precision."
            if outcome_is_continuous else
            f"The observed aggregate counts were {events_i}/{total_i} in the intervention groups and {events_c}/{total_c} in the control groups. These counts help orient the clinical magnitude of the evidence, while the pooled {effect_measure} preserves trial-level weighting."
        )
        forest_precision_text = (
            "The forest plot and Table 2 provide complementary views of the same calculation. The plot emphasizes the direction and precision of each study estimate, whereas the table makes the numerical values and weights explicit. Any apparent dominance by a large trial should be interpreted through the inverse-variance weights, not participant counts alone, because precision depends on sample size and variance information."
            if outcome_is_continuous else
            "The forest plot and Table 2 provide complementary views of the same calculation. The plot emphasizes the direction and precision of each study estimate, whereas the table makes the numerical values and weights explicit. Any apparent dominance by a large trial should be interpreted through the inverse-variance weights, not participant counts alone, because precision depends on both size and event information."
        )
        scale_translation_result_text = (
            f"The scale translation is clinically important because the same {effect_measure} can imply different practical value depending on baseline value, measurement units, treatment goals, and the threshold for a clinically meaningful difference. A mean shift that is important for a poorly controlled patient may be less decisive for a patient already near target."
            if outcome_is_continuous else
            "The absolute-effect translation is clinically important because the same relative effect can imply different numbers of prevented events across baseline-risk strata. Patients with higher expected event rates may obtain a larger absolute reduction, whereas lower-risk patients may have a similar relative direction with a smaller short-term absolute benefit."
        )
        weight_precision_text = (
            "The weights should therefore be read as a measure of statistical precision rather than as a simple ranking of clinical importance. A study with more participants can still contribute less information if variance is large, follow-up timing differs, or uncertainty around the trial-level estimate is wider."
            if outcome_is_continuous else
            "The weights should therefore be read as a measure of statistical precision rather than as a simple ranking of clinical importance. A study with more participants can still contribute less information if event numbers are sparse or uncertainty around the trial-level estimate is wider."
        )
        small_study_context_text = (
            "No formal small-study-effect inference is appropriate from such a sparse set of contributing trials. Heterogeneity statistics are descriptive; with so few studies, they cannot establish absence of clinically important differences by disease severity, background therapy, baseline value, follow-up duration, measurement method, or missing-data handling."
            if outcome_is_continuous else
            "No formal small-study-effect inference is appropriate from such a sparse set of contributing trials. Heterogeneity statistics are descriptive; with so few studies, they cannot establish absence of clinically important differences by disease severity, background therapy, baseline risk, follow-up duration, or endpoint adjudication."
        )
        overall_result_meaning_text = (
            "Taken together, the numerical results support a favorable average effect for the prespecified continuous endpoint, with the main remaining uncertainty relating to whether the mean difference is large enough to matter for patients with different starting values and treatment goals."
            if outcome_is_continuous else
            "Taken together, the numerical results support a favorable average effect for the prespecified endpoint, with the main remaining uncertainty relating to how large the absolute benefit will be for patients at different baseline risks."
        )
        conclusion_decision_context = (
            "while clinical decisions should account for baseline value, clinically meaningful difference, safety, monitoring needs, cost, access, and patient preferences."
            if outcome_is_continuous else
            "while clinical decisions should account for baseline risk, absolute benefit, safety, monitoring needs, cost, access, and patient preferences."
        )
        calculation_first_line = (
            f"The primary calculation used {n_primary} selected study rows{population_suffix}. Study-level continuous-outcome estimates were analyzed on the selected measurement scale."
            if outcome_is_continuous else
            f"The primary calculation used {n_primary} selected study rows{population_suffix}. Aggregate event counts were {events_i}/{total_i} in the intervention groups and {events_c}/{total_c} in the control groups."
        )
        if compiled_active and compiled_text.get("calculation"):
            calculation_first_line = compiled_text["calculation"]
        abstract_downgrade_text = downgrade_text
        if "publication bias" in str(downgrade_text or "").lower() and n_primary < 10:
            abstract_downgrade_text = (
                f"possible publication bias because only {n_primary} studies contributed, limiting "
                "small-study-effect and heterogeneity assessment"
            )
        positioning_intro = self._positioning_paragraph(facts, cite=self._cite_suffix(background_cites, 0))
        model_decision_text = self._model_decision_paragraph(facts)
        model_sensitivity_text = self._model_sensitivity_sentence(facts)
        process_transparency_text = self._review_process_transparency_sentence(zh=False)
        study_intervention_text = (
            self._primary_study_intervention_sentence(facts)
            or (self._primary_study_names_sentence(facts) + self._primary_intervention_examples_sentence(facts))
        )
        model_abstract_rationale = (
            " Because only two studies contributed, tau-squared estimation was unstable and heterogeneity statistics were treated as descriptive."
            if (facts.get("model_decision") or {}).get("low_k_random_fallback") else
            ""
        )
        if compiled_active:
            model_decision_text = ""
            model_abstract_rationale = ""
        hedged_core_claim = (
            f"the pooled estimate favored {short_intervention} over {short_comparator} for {short_outcome} ({effect_text})"
            if outcome_is_continuous else
            f"{short_intervention} may reduce the risk of {short_outcome} compared with {short_comparator} ({effect_text})"
        )
        discussion_core_claim = (
            f"the available evidence suggests a favorable difference for {short_intervention} compared with {short_comparator} on {short_outcome}"
            if outcome_is_continuous else
            f"the available evidence suggests a reduction in {short_outcome} with {short_intervention} compared with {short_comparator}"
        )
        if compiled_active and compiled_text.get("result_summary"):
            hedged_core_claim = (
                "the prespecified synthesis yielded these comparative estimates: "
                + compiled_text["result_summary"].rstrip(".")
            )
            discussion_core_claim = "the prespecified synthesis yielded the reported comparative estimates"
            balanced_message = (
                "The analysis therefore supports interpretation based on the prespecified outcome coding, effect magnitude, confidence and prediction intervals, and certainty; numerical ordering alone should not be equated with clinical benefit."
            )
            overall_result_meaning_text = (
                "Taken together, the numerical results should be interpreted according to the prespecified outcome direction and effect measure, with the interval estimates and certainty defining the strength of any clinical conclusion."
            )

        abstract = "\n".join([
            f"**Importance:** {short_population} remain an important population for evidence synthesis because treatment effects can differ across clinical phenotype, comparator, outcome definition, and follow-up.",
            f"**Objective:** To estimate the effect of {short_intervention} compared with {short_comparator} on {short_outcome}.",
            f"**Data sources:** The search covered {source_label}. Search date: {search_date_text}. The full Boolean query is reported in Appendix 1.",
            f"**Study selection:** {compiled_text.get('study_selection') if compiled_active else 'Randomized trials or trial rows matching the prespecified population, intervention, comparator, and primary outcome were eligible for the primary synthesis.'}",
            f"**Data extraction and synthesis:** {compiled_text.get('abstract_synthesis') if compiled_active else f'Outcome data were extracted from full-text or structured source records. Trial-level {effect_measure} estimates and standard errors were pooled with the prespecified {primary_model_text} inverse-variance model.{model_abstract_rationale} Model-selection rationale is reported in Methods.'}",
            f"**Main outcome and measures:** {short_outcome}.",
            f"**Results:** The search identified {records_identified} records; {screening_entry_phrase}; {full_text_assessed} underwent full-text assessment. {review_inclusion_text}The primary meta-analysis included {n_primary} studies{population_suffix}. {study_intervention_text}{non_primary_retained_text} The included trial comparisons recorded {event_text}. The pooled effect was {effect_text} ({p_text}). {heterogeneity}",
            f"**Conclusions and relevance:** In this systematic review and meta-analysis, {hedged_core_claim}. Certainty was rated {str(certainty).lower()} because of {abstract_downgrade_text}.{warning_text}",
        ])

        introduction = "\n\n".join(part for part in [
            intro_population_context,
            f"{short_intervention} {intervention_auxiliary} been evaluated against {short_comparator} in randomized evidence, but the practical meaning of a relative effect depends on the trial population, endpoint definition, comparator care, and the patient group to whom the result will be applied{self._cite_suffix(background_cites, 1)}.",
            endpoint_intro,
            positioning_intro,
            f"This review asked: {protocol.research_question}. The prespecified PICO was {short_population}, {short_intervention}, {short_comparator}, and {short_outcome}; detailed eligibility criteria are reported in Methods. The synthesis was restricted to randomized evidence that directly addressed this clinical comparison.",
            focused_population_context,
            effect_measure_intro,
            safety_intro,
            f"Accordingly, this review estimates the effect of {short_intervention} compared with {short_comparator} on {short_outcome} and interprets the finding in relation to effect size, certainty, applicability, safety considerations, and remaining evidence gaps.",
        ] if part)

        methods = "\n\n".join([
            "### Protocol and reporting framework\n"
            "The review followed a prespecified systematic-review protocol with eligibility criteria, search strategy, study selection, data extraction, effect-size calculation, certainty assessment, and planned figure presentation. This review was not prospectively registered; protocol elements, search strings, effect-size settings, and analysis facts are preserved in the export package. Reporting followed PRISMA 2020 principles for transparent systematic-review presentation" + prisma_cite + ".",
            "### Eligibility criteria\n"
            f"Eligible studies enrolled {short_population}, compared {short_intervention} with {short_comparator}, and reported {short_outcome} or a documented endpoint judged to represent the same primary clinical construct. Records that described related populations, secondary analyses, design papers, or surrogate outcomes were retained as context when useful but were not counted as independent primary-analysis studies.",
            "For trials with multiple reports, the primary publication or the most directly documented result was preferred. Secondary analyses were not allowed to displace a primary trial row unless they contained the only documented value for the prespecified outcome. Duplicate trial records were reconciled before effect-size calculation.",
            "### Information sources and search strategy\n"
            f"The search covered {source_label}; initial records by source were {source_counts}. Search date: {search_date_text}. The full Boolean query is reported in Appendix 1."
            + (" " + self._screening_cap_methods_text(prisma) if self._screening_cap_methods_text(prisma) else "") + "\n\n"
            f"{source_reproducibility_methods_note}"
            f"Database source, search date, and full-text availability were documented to support reproducibility. Search reporting followed PRISMA-S where the records permitted it{search_method_cite}.",
            "### Study selection and extraction\n"
            "Title/abstract screening, full-text screening, and data extraction were conducted as separate steps. "
            + process_transparency_text
            + " "
            + extraction_fields_text,
            "Outcome data entered the quantitative synthesis only when they matched the prespecified primary outcome and represented the most direct available result for that study. Data excluded because of missing values, duplicate endpoint hierarchy, secondary-outcome status, or insufficient documentation were listed in the supplementary extraction table with the reason they did not enter the primary synthesis.",
            "When several reports were linked to the same clinical trial, the source most directly reporting the prespecified primary endpoint was prioritized, and linked reports were not counted as independent studies. Endpoint wording was harmonized only when the report made clear that the clinical construct matched the prespecified outcome.",
            "### Documentation checks\n"
            "Report locations and supporting excerpts are shown in Appendix 2. These fields allow readers to compare each analyzed value with the corresponding trial report or registry entry.",
            "A contributing outcome had to identify the endpoint context, intervention and comparator arms, numerical value used in the analysis, and report location. If a value was corrected after checking against the source report, the corrected value was used consistently in effect-size calculation, tables, figures, and text.",
            "### Unit of analysis and duplicate handling\n"
            + (
                compiled_text.get("unit")
                if compiled_active else
                "The unit of analysis was the independently randomized trial comparison or the prespecified trial subgroup that matched the review question. Multiple records from the same randomized trial were reconciled before synthesis so the study count in the abstract, results, tables, and figures referred to the same analytic units.\n\nIf a study reported more than one eligible intervention arm against a shared comparator, compatible arms were combined before the trial contributed to the primary analysis. If arms could not be combined without changing the clinical question, that comparison was excluded from the primary synthesis and summarized separately. This approach preserves randomization within each comparison and avoids giving a multi-arm trial disproportionate influence."
            ),
            "### Statistical analysis\n"
            + (
                compiled_text.get("statistics") + stats_method_cite
                if compiled_active else
                f"The primary analysis pooled trial-level {effect_measure} estimates. Estimates were analyzed on the log scale when appropriate and transformed back to the reported scale for tables and text. Inverse-variance weights were calculated from each row's standard error. The null value for {effect_measure} was {null_text}{stats_method_cite}."
            ),
            model_decision_text,
            pooled_methods_result_text,
            "Per-study effects, standard errors, and weights were tabulated before reporting, so the forest plot, trial-level table, and results paragraph report the same study-level estimates.",
            f"Because the number of contributing studies can be small in focused clinical questions, small-study-effect tests were not interpreted as confirmatory when fewer than 10 studies contributed to the primary analysis. Sensitivity analyses, when available, were treated as influence diagnostics and not as independent evidence of treatment-effect modification{bias_method_cite}.",
            model_interpretation_text,
            endpoint_scale_methods,
            "### Risk of bias and certainty\n"
            f"Risk of bias and GRADE certainty were based on domain-level judgments. Statistical checks informed inconsistency, imprecision, and small-study-effect limitations. Domains requiring clinical interpretation, especially risk of bias and indirectness, are reported so that content experts can compare them with the source articles{certainty_method_cite}.",
            "Certainty judgments considered risk of bias, inconsistency, indirectness, imprecision, and publication bias in relation to the prespecified clinical question.",
        ])

        results = "\n\n".join([
            "### Search and screening\n"
            f"The search identified {records_identified} records. {screening_results_text}; {full_text_assessed} full-text records were assessed. {review_inclusion_text}The primary meta-analysis included {n_primary} studies with data for the selected primary outcome. {non_primary_retained_text}",
            "### Included studies\n",
            included_studies_table_text,
            "### Primary outcome\n",
            primary_outcome_direction_text,
            "",
            absolute_result_text,
            model_sensitivity_text,
            observed_data_text,
            forest_precision_text,
            small_study_context_text,
            overall_result_meaning_text,
            "### Certainty of evidence\n"
            f"The GRADE certainty for the primary outcome was {certainty}. {self._grade_downgrade_summary_sentence(downgrade_text)} Table 3 provides the domain-level judgments and rationales used for this determination.",
            f"Because only {n_primary} studies contributed to the primary synthesis, each trial carried substantial interpretive weight. Two large and directly relevant trials can provide a clear direction of effect, but they still leave limited ability to explore heterogeneity, small-study effects, or publication bias.",
            participant_context,
        ])

        discussion = "\n\n".join([
            f"In this synthesis of {short_population}, {discussion_core_claim}, with {effect_text}. The confidence interval {'crossed' if ci_crosses_null else 'did not cross'} the null value of {null_text}, and certainty was {str(certainty).lower()}. {population_sentence}{self._cite_suffix(background_cites, 0)}.",
            "### Clinical interpretation\n",
            clinical_interpretation,
            component_interpretation,
            "### Relation to existing evidence and guidelines\n",
            relation_context,
            "### Clinical application\n",
            application_context,
            absolute_risk_context,
            background_care_context,
            (
                f"Heterogeneity cannot be meaningfully assessed with only {n_primary} contributing studies. The reported I², Q, and tau² values are descriptive and do not exclude clinically meaningful variation. The more important question is whether the trials are sufficiently similar in population, comparator care, endpoint definition, and follow-up for the pooled estimate to be useful."
                if n_primary > 2 else
                ""
            ),
            "Publication bias is also difficult to judge in a sparse evidence base. Absence of funnel-plot asymmetry cannot reassure readers when there are too few studies to detect asymmetry. The practical implication is that confidence should come mainly from the size, design, directness, and consistency of the included randomized trials, not from formal small-study effect tests.",
            shared_decision_context,
            balanced_message,
            absolute_final_clinical_point,
            "### Strengths and limitations\n",
            strength_scope_context,
            f"The main limitation is that only {n_primary} studies contributed to the pooled estimate. Even when the studies are large and directly relevant, such a small number limits assessment of heterogeneity, publication bias, and subgroup consistency; with fewer than 10 studies, funnel-plot asymmetry tests are descriptive at best{bias_method_cite}.",
            source_reproducibility_context,
            safety_limitation_context,
            aggregate_data_context,
            "### Future research\n",
            future_update_context,
        ])

        intervention_scope_text = self._intervention_scope_sentence(facts)
        limited_evidence_text = (
            f"Evidence is limited to {n_primary} contributing studies. "
            if n_primary <= 2 else
            ""
        )
        conclusion = (
            f"For {short_population}, {hedged_core_claim}. "
            f"{intervention_scope_text}"
            f"{limited_evidence_text}"
            f"With {str(certainty).lower()} certainty from {n_primary} contributing studies, the limited study count mainly "
            f"constrains heterogeneity and small-study-effect assessment; apply the estimate to similar patients with "
            f"attention to {conclusion_decision_context.removeprefix('while clinical decisions should account for ').rstrip('.')}."
        )

        computation_record_notes = (
            self._computation_record_notes(facts, selected_rows) if compiled_active else []
        )
        calculation_notes = "\n\n".join(
            [
                *computation_record_notes,
                "Table 2 lists the trial-level values used for calculation, and Appendix 2 lists the corresponding report locations.",
            ]
            if computation_record_notes else
            [
                calculation_first_line,
                f"Trial-level {effect_measure} estimates and standard errors were used for inverse-variance weighting; the pooled estimate is reported as {effect_text}.",
                f"{heterogeneity} Table 2 lists the trial-level values used for calculation, and Appendix 2 lists the corresponding report locations.",
                calculation_scale_context,
            ]
        )

        sections = [
            f"# {title}",
            "",
            "## Abstract",
            abstract,
            "",
            "## Introduction",
            introduction,
            "",
            "## Methods",
            methods,
            "",
            "## Results",
            results,
            "",
            "## Discussion",
            discussion,
            "",
            "## Conclusion",
            conclusion,
            "",
            "## Tables",
            "### Table 1. Characteristics of selected primary rows",
            study_table,
            "",
            f"### Table 2. {compiled_text.get('table2_title') if compiled_active else f'Trial-level {effect_measure} estimates and weights'}",
            effect_table,
            "",
            "### Table 3. GRADE summary of findings",
            grade_table,
            "",
            *([
                "### Table 4. Absolute-effect translation",
                absolute_table,
                "",
            ] if absolute_table else []),
            "## Figures",
            figure_section,
            "",
            "## Supplementary Materials",
            "### Appendix 1. Full search query",
            full_query_block,
            "",
            "### Appendix 2. Source documentation for included primary comparisons",
            source_table,
            "",
            "### Appendix 3. Calculation notes",
            calculation_notes,
            "",
            "### Appendix 4. PRISMA 2020 checklist",
            self._fallback_prisma_2020_checklist(prisma=prisma, search_date=search_date_text, has_rob=True, has_grade=bool(grade_outcomes)),
            "",
            "### Appendix 5. PRISMA-S checklist",
            self._fallback_prisma_s_checklist(search=search, search_date=search_date_text),
            "",
            "### Appendix 6. ROBIS assessment",
            self._fallback_robis_assessment(readiness=readiness, n_primary=n_primary),
            "",
            self._declarations_section(),
            "",
            "## References",
            refs_text,
        ]
        manuscript_text = "\n".join(sections).strip() + "\n"
        if outcome_is_continuous:
            manuscript_text = self._adapt_continuous_outcome_language(manuscript_text, outcome=short_outcome)
        manuscript = self._polish_publication_body_language(manuscript_text, template_vocabulary=True)
        manuscript = self._backfill_publication_figure_references(manuscript)
        manuscript = self._backfill_publication_figure_legends(manuscript)
        manuscript = self._backfill_publication_table_notes(manuscript)
        return self._normalize_citation_marker_style(manuscript, lang=self._lang)
