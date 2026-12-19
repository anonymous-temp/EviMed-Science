"""
Main Review Orchestrator V2 - Multi-Rubric Parallel Architecture

1. 按指定或模型选择的规范并行审查（整份清单）
2. MetaReviewer 融合多规范结果（撤回须写理由，每个条目去向有交代）
3. NarrativeGenerator 生成自然语言报告
"""
import asyncio
import uuid
import time

from .schemas.meta_review import MultiRubricReviewResult
from .services.document_parser import DocumentParser, NoManuscriptText
from .services.llm_gateway import LLMGateway, LLMProvider
from .agents.document_analyzer import DocumentAnalyzerAgent
from .agents.cognitive_reviewer import CognitiveReviewerAgent
from .agents.rubric_selector import RubricSelectorAgent
from .orchestrators.multi_rubric_orchestrator import MultiRubricOrchestrator
from .agents.meta_reviewer import MetaReviewerAgent
from .agents.narrative_generator import NarrativeReportGenerator
from .services.quote_verification import verify_meta_review
from .agents.statistical_reviewer import StatisticalDeepReviewAgent

from dotenv import load_dotenv
load_dotenv()


class ReviewIncomplete(RuntimeError):
    """A stage after the checklist stage failed; the checklist verdicts are kept in ``partial``.

    A RuntimeError, so every caller that handled the old failure still does; a caller that can
    use partial work reads ``stage``, ``error`` and ``partial`` (see services/partial_report.py).
    """

    def __init__(self, message: str, *, stage: str, error: BaseException, partial: dict):
        super().__init__(message)
        self.stage = stage
        self.error = error
        self.partial = partial


class ReviewOrchestratorV2:
    """多规范并行审稿编排器"""

    def __init__(self, llm_api_key: str = None, llm_provider: str = "deepseek", language: str = "zh"):
        provider = LLMProvider.DEEPSEEK
        self.language = "en" if str(language).lower().startswith("en") else "zh"
        self.llm_gateway = LLMGateway(provider=provider, api_key=llm_api_key)
        self.document_parser = DocumentParser(use_marker=False)  # 禁用 marker，使用 pypdf 轻量解析

        # 新架构组件
        self.document_analyzer = DocumentAnalyzerAgent(self.llm_gateway)
        self.multi_rubric_orchestrator = MultiRubricOrchestrator(self.llm_gateway, language=self.language)
        self.rubric_selector = RubricSelectorAgent(self.llm_gateway)
        self.cognitive_reviewer = CognitiveReviewerAgent(self.llm_gateway)
        self.meta_reviewer = MetaReviewerAgent(self.llm_gateway)
        self.statistical_reviewer = StatisticalDeepReviewAgent(self.llm_gateway)
        self.narrative_generator = NarrativeReportGenerator(self.llm_gateway, language=self.language)
        #: ``callback(phase, percent, **counts)``: where the job is (the runner publishes it); never raises into the review.
        self.progress = None
        #: ``callback(partial)``: called once the checklist stage has produced verdicts, so a runner can
        #: write them out before the later stages run (a crash or the wall clock then cannot lose them).
        self.on_partial = None

    def _publish(self, phase: str, percent: int, **counts) -> None:
        callback = getattr(self, "progress", None)
        if callback is not None:
            try:
                callback(phase, percent, **counts)
            except Exception:  # noqa: BLE001 - progress is never worth a failed review
                pass

    async def _statistical_pass(self, document_ir):
        """The statistical review, which needs only the document structure; never raises."""
        try:
            issues = await self.statistical_reviewer.review(document_ir)
            return issues, dict(self.statistical_reviewer.last_coverage)
        except Exception as error:  # noqa: BLE001 - recorded in the review notes, not a failed review
            print(f"  → [StatReviewer] 统计精查失败（非致命）: {error}")
            return [], {
                "status": "degraded", "reason": f"{type(error).__name__}: {error}"[:200],
                "chars_total": 0, "chars_read": 0, "chunks": 0, "chunks_failed": 0,
            }

    async def review_manuscript(
        self,
        manuscript_path: str,
        job_id: str = None,
        *,
        rubrics=None,
        article_type: str = "",
        language: str = None,
    ) -> MultiRubricReviewResult:
        """执行多规范并行审稿

        ``rubrics`` — checklist ids the person asked for (closed list, honoured before the selector);
        ``article_type`` — the type they declared, handed to the selector as their statement;
        ``language`` — ``zh`` or ``en``, for every prompt and the report.
        A file with no readable text raises ``NoManuscriptText`` (a named outcome, not a review).
        """
        if language is not None:
            self.language = "en" if str(language).lower().startswith("en") else "zh"
            self.multi_rubric_orchestrator.language = self.language
            self.narrative_generator.language = self.language
        if job_id is None:
            job_id = str(uuid.uuid4())

        start_time = time.time()
        stage = "parse"
        partial: dict | None = None
        stat_task = None

        try:
            print(f"\n{'='*60}")
            print(f"[{job_id}] 多规范并行审稿流程")
            print(f"{'='*60}\n")

            # Stage 1: 解析文档
            print(f"[{job_id}] 阶段 1/5: 解析文档...")
            self._publish("解析稿件", 5)
            manuscript_text, parse_metadata = self.document_parser.parse(manuscript_path)
            print(f"  → 解析方法: {parse_metadata.get('parse_method', 'unknown')}")

            # Stage 2: 分析文档结构
            print(f"[{job_id}] 阶段 2/5: 分析文档结构...")
            stage = "analysis"
            self._publish("分析稿件结构", 12)
            document_ir, study_profile, evidence_map, coverage_summary = await self.document_analyzer.analyze(
                manuscript_text,
                parse_metadata=parse_metadata
            )
            print(f"  → 研究类型: {', '.join(study_profile.study_types)}")
            print(f"  → 覆盖率: {coverage_summary.section_coverage_percentage:.1f}%")

            # The statistical review reads only the document structure, so it starts now and
            # runs beside the checklist, cognitive and meta stages instead of after them; it is
            # joined, and its issues appended, after the meta review exactly as before.
            stat_task = asyncio.ensure_future(self._statistical_pass(document_ir))

            # Stage 2b: the checklists — the person's request, else the model's choice
            print(f"[{job_id}] 阶段 2b: 选择审稿规范...")
            stage = "selection"
            self._publish("选择审稿规范", 22)
            selection = await self.rubric_selector.select(
                document_ir=document_ir,
                study_profile=study_profile,
                requested=rubrics,
                article_type=article_type,
            )

            # Stage 3: 并行多规范审稿
            print(f"[{job_id}] 阶段 3/5: 并行多规范审查...")
            stage = "checklists"
            self._publish("逐条核对审稿清单", 30, checklists=len(selection.rubrics or []))
            multi_rubric_results, rubric_failures = await self.multi_rubric_orchestrator.review_with_multiple_rubrics(
                document_ir=document_ir,
                study_profile=study_profile,
                pre_selected_rubrics=selection.rubrics
            )
            if not multi_rubric_results:
                raise RuntimeError(
                    "no checklist could be applied: "
                    + "; ".join(f"{name}: {reason}" for name, reason in rubric_failures.items())
                )
            print(f"  → 已使用 {len(multi_rubric_results)} 个规范审查")

            # The checklist verdicts are valid on their own. Keep them (and hand them to the runner
            # now) so a failure in any later stage cannot take them with it.
            checklists = self._checklists(multi_rubric_results)
            partial = {
                "document_title": document_ir.title or "未知标题",
                "rubric_results": multi_rubric_results,
                "rubric_failures": rubric_failures,
                "checklists": checklists,
                "language": self.language,
                "review_notes": {
                    "parse": {
                        key: parse_metadata.get(key)
                        for key in ("parse_method", "page_count", "pages_without_text", "tables_found", "figures_found")
                        if key in parse_metadata
                    },
                    "analysis_context": (document_ir.extracted_info or {}).get("analysis_context", {}),
                    "selection": {
                        "status": selection.status, "reason": selection.reason, "requested": list(rubrics or []),
                        "rejected_requests": selection.rejected_requests, "declared_article_type": article_type,
                        "design_note": selection.design_note,
                    },
                    "checklists": checklists,
                    "rubric_failures": rubric_failures,
                },
            }
            self._publish(
                "审稿清单逐条核对完成", 60, checklists=len(multi_rubric_results),
                items=sum(row["items"] for row in checklists),
            )
            if getattr(self, "on_partial", None) is not None:
                try:
                    self.on_partial(partial)
                except Exception as error:  # noqa: BLE001 - a missing first look must not fail the review
                    print(f"  → 部分结果未能写出: {error}")

            # Stage 4: 认知审查
            print(f"[{job_id}] 阶段 4/5: 认知审查...")
            stage = "cognitive"
            self._publish("认知审查", 66)
            rubric_summary = self._summarize_rubric_results(multi_rubric_results)
            cognitive_result = await self.cognitive_reviewer.review(
                document_ir=document_ir,
                rubric_summary=rubric_summary,
                language=self.language
            )

            # Stage 5: Meta融合（撤回有理由、每条去向有交代）+ 自然语言生成
            print(f"[{job_id}] 阶段 5/5: Meta融合与自然语言生成...")
            stage = "meta"
            self._publish("融合各清单结论", 74)
            meta_review = await self.meta_reviewer.synthesize_multi_rubric_results(
                document_ir=document_ir,
                multi_rubric_results=multi_rubric_results,
                cognitive_result=cognitive_result,
                study_profile=study_profile,
                article_type=article_type,
                design_note=selection.design_note,
            )

            # Stage 5c: 统计精查（Methods/Results 全文分块读取）— started after Stage 2, joined here
            print(f"[{job_id}] 阶段 5c: 统计方法精查...")
            stage = "statistical"
            self._publish("统计方法精查", 84)
            stat_issues, stat_coverage = await stat_task
            partial["statistical_issues"] = stat_issues
            for issue in stat_issues:
                (meta_review.major_issues if issue.severity == "major" else meta_review.minor_issues).append(issue)
            meta_review.findings_accounting["statistical_issues"] = len(stat_issues)

            # Stage 5d: every quote is checked against the parsed manuscript and
            # every finding is labelled located / not located (a label, not a gate).
            stage = "quotes"
            self._publish("核验引文", 90)
            meta_review.quote_verification = verify_meta_review(meta_review, manuscript_text)
            print(
                f"  → [引文核验] 定位 {meta_review.quote_verification['quotes_located']}"
                f"/{meta_review.quote_verification['quotes_checked']} 条引文，"
                f"降级 {meta_review.quote_verification['issues_demoted']} 个问题"
            )

            stage = "narrative"
            self._publish("撰写审稿报告", 94)
            narrative_report = await self.narrative_generator.generate_narrative_report(
                document_ir=document_ir,
                meta_review=meta_review,
                cognitive_result=cognitive_result,
                technical_appendix={"rubric_results": multi_rubric_results}
            )

            processing_time = time.time() - start_time
            print(f"\n{'='*60}")
            print(f"[{job_id}] 审稿完成，耗时 {processing_time:.1f}秒")
            print(f"{'='*60}\n")

            return MultiRubricReviewResult(
                document_title=document_ir.title or "未知标题",
                rubric_results=multi_rubric_results,
                meta_review=meta_review,
                narrative_report=narrative_report,
                rubrics_used=list(multi_rubric_results.keys()),
                processing_time=processing_time,
                language=self.language,
                review_notes={
                    "parse": {
                        key: parse_metadata.get(key)
                        for key in ("parse_method", "page_count", "pages_without_text", "tables_found", "figures_found")
                        if key in parse_metadata
                    },
                    "analysis_context": (document_ir.extracted_info or {}).get("analysis_context", {}),
                    "selection": {
                        "status": selection.status,
                        "reason": selection.reason,
                        "requested": list(rubrics or []),
                        "rejected_requests": selection.rejected_requests,
                        "declared_article_type": article_type,
                        "design_note": selection.design_note,
                    },
                    "checklists": self._checklists(multi_rubric_results),
                    "rubric_failures": rubric_failures,
                    "cognitive_error": cognitive_result.error,
                    "statistical": stat_coverage,
                },
            )

        except NoManuscriptText:
            raise
        except Exception as error:
            print(f"[{job_id}] 审稿失败: {error}")
            message = f"Peer-review pipeline failed for job {job_id}"
            if partial is not None and "statistical_issues" not in partial:
                # The statistical pass ran beside the failed stage: keep what it found, or say it was cut.
                if stat_task is not None and stat_task.done() and not stat_task.cancelled():
                    partial["statistical_issues"], partial["review_notes"]["statistical"] = stat_task.result()
                else:
                    partial["review_notes"]["statistical"] = {
                        "status": "skipped", "reason": f"stopped when the {stage} stage failed",
                        "chars_total": 0, "chars_read": 0, "chunks": 0, "chunks_failed": 0,
                    }
            if partial is not None:
                raise ReviewIncomplete(message, stage=stage, error=error, partial=partial) from error
            raise RuntimeError(message) from error
        finally:
            # A statistical pass still running when the review ends has nobody left to read it.
            if stat_task is not None and not stat_task.done():
                stat_task.cancel()
                await asyncio.gather(stat_task, return_exceptions=True)
            gateway = getattr(self, "llm_gateway", None)
            if gateway is not None:
                await gateway.aclose()

    @staticmethod
    def _checklists(multi_rubric_results) -> list:
        """Each applied checklist by id and full name, with how many of its items were evaluated."""
        rows = []
        for rubric_id, blocks in multi_rubric_results.items():
            items = [item for block in blocks for item in block.results]
            failed = sum(
                1 for item in items
                if str(getattr(item.status, "value", item.status)).upper() == "EXECUTION_FAILED"
            )
            rows.append({
                "id": rubric_id,
                "name": next((block.checklist_name for block in blocks if block.checklist_name), rubric_id),
                "items": len(items),
                "items_failed": failed,
            })
        return rows

    def _summarize_rubric_results(self, multi_rubric_results):
        """汇总多规范结果"""
        total_items = 0
        fail_count = 0
        for rubric_name, blocks in multi_rubric_results.items():
            for block in blocks:
                for item in block.results:
                    total_items += 1
                    verdict = item.verdict.value if hasattr(item.verdict, "value") else str(item.verdict)
                    if verdict == "FAIL":
                        fail_count += 1

        return {
            "total_items": total_items,
            "fail_count": fail_count,
            "pass_count": total_items - fail_count,
            "critical_issues": 0,
            "major_issues": fail_count
        }
