"""
Multi-Rubric Orchestrator - 并行调用多个审稿规范

The checklists to apply are decided before this point (the person's request or
the rubric selector); this module only runs them. Every checklist is passed
through whole, and a checklist that could not be run is reported with its
reason instead of disappearing.
"""
import asyncio
from typing import Dict, List, Tuple

from ..schemas.document_ir import DocumentIR, EvidenceMap
from ..schemas.rubric import BlockReviewResult, RubricBlock
from ..utils.rubric_loader import RubricLoader

from ..agents.methodology_reviewer import MethodologyReviewerAgent
from ..services.llm_gateway import LLMGateway


class MultiRubricOrchestrator:
    """并行审查所有选中的规范"""

    def __init__(self, llm_gateway: LLMGateway, language: str = "zh"):
        self.llm = llm_gateway
        self.rubric_loader = RubricLoader()
        self.language = language

    async def review_with_multiple_rubrics(
        self,
        document_ir: DocumentIR,
        study_profile=None,
        pre_selected_rubrics: List[str] = None,
    ) -> Tuple[Dict[str, List[BlockReviewResult]], Dict[str, str]]:
        """Run every selected checklist concurrently.

        Returns ``(results, failures)``: results by checklist id in the order the
        checklists were selected, and the reason each failed checklist produced
        nothing. An empty selection is an explicit error, not an empty review.
        """
        selected = list(dict.fromkeys(pre_selected_rubrics or []))
        if not selected:
            raise ValueError("no checklist was selected for this manuscript")
        print(f"  → 使用规范: {selected}")

        async def run_one(rubric_name: str):
            blocks = await self._review_with_single_rubric(document_ir, rubric_name)
            print(f"  → {rubric_name}: 完成 {len(blocks)} 个区块")
            return blocks

        outcomes = await asyncio.gather(*(run_one(name) for name in selected), return_exceptions=True)

        results: Dict[str, List[BlockReviewResult]] = {}
        failures: Dict[str, str] = {}
        for name, outcome in zip(selected, outcomes):
            if isinstance(outcome, BaseException):
                failures[name] = f"{type(outcome).__name__}: {outcome}"
                print(f"  → 规范执行失败 [{name}]: {outcome}")
            else:
                results[name] = outcome
        return results, failures

    async def _review_with_single_rubric(
        self,
        document_ir: DocumentIR,
        rubric_name: str
    ) -> List[BlockReviewResult]:
        """使用单个规范（整份清单）进行审稿；规范文件缺失或评估失败向上抛出"""
        rubric_items = self.rubric_loader.load_rubric(rubric_name)
        block = RubricBlock(
            block_id=f"{rubric_name}_block",
            block_name=rubric_name,
            items=rubric_items
        )

        # 每次调用创建独立的 reviewer 实例，避免并发状态共享
        reviewer = MethodologyReviewerAgent(self.llm)
        result = await reviewer.review_block(
            rubric_block=block,
            document_ir=document_ir,
            evidence_map=EvidenceMap(),
            language=self.language,
        )
        result.checklist_name = rubric_items[0].checklist_name if rubric_items else rubric_name
        return [result]
