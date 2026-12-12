"""
Rubric Selector Agent - 用 LLM 智能选择最适用的审稿规范

A checklist the person asked for (closed list: AVAILABLE_RUBRICS) is honoured
before the model selector runs, and the article type they declared is handed to
the selector as their statement. A selector failure is returned as a degraded
selection, never as a successful one.
"""
import logging
from dataclasses import dataclass, field
from typing import List

from ..schemas.document_ir import DocumentIR, StudyProfile
from ..services.llm_gateway import LLMGateway, ModelTier

logger = logging.getLogger(__name__)

#: universal_rubric plus at most this many specialty checklists chosen by the model.
MAX_SPECIALTY_RUBRICS = 3
UNIVERSAL = "universal_rubric"


# 可用规范及其适用场景描述（与 src/rubrics/ 目录对齐）
AVAILABLE_RUBRICS: dict = {
    "universal_rubric": "通用学术论文规范，适用于所有类型研究，覆盖创新性、方法学严谨性、报告完整性",
    "prisma_2020":      "系统综述/Meta分析报告规范（PRISMA 2020），要求完整检索策略、文献筛选流程图、偏倚评估。仅适用于 Systematic Review / Meta-Analysis",
    "prisma_scr":       "Scoping Review 报告规范（PRISMA-ScR），要求 PCC 框架和文献筛选流程。仅适用于 Scoping Review",
    "consort_2025":     "随机对照试验报告规范（CONSORT 2025），要求试验设计、随机化、盲法、样本量计算、危害报告、开放科学（注册/方案/数据共享）。仅适用于 RCT",
    "strobe":           "观察性流行病学研究报告规范（STROBE），适用于队列研究、病例对照研究、横断面研究等原始观察性研究。不适用于综述类文章",
    "stard":            "诊断准确性研究报告规范（STARD），仅适用于诊断试验研究",
    "tripod_ai":        "预测模型/AI 研究报告规范（TRIPOD+AI），仅适用于机器学习模型、临床预测模型研究",
    "arrive":           "动物实验报告规范（ARRIVE 2.0），仅适用于以动物为主要研究对象的原始研究",
    "agree_ii":         "临床实践指南质量评价工具（AGREE II，23 条 6 领域），仅适用于临床指南、专家共识与推荐意见",
    "care":             "病例报告规范（CARE），仅适用于单一病例或小系列病例报告",
    "cheers_2022":      "卫生经济学评价规范（CHEERS 2022），仅适用于成本-效益分析研究",
    "coreq":            "定性研究报告规范（COREQ），仅适用于访谈、焦点小组等定性研究",
    "cobidas_mri":      "神经影像研究报告规范（COBIDAS，Nichols 2017），适用于 fMRI、结构 MRI、弥散 MRI、PET 研究",
    "miame_minseqe":    "基因组/测序/转录组/蛋白质组研究报告规范（MIAME/MINSEQE），适用于 RNA-seq、芯片、WGS/WES、组学研究",
    "miflowcyt":        "流式/质谱流式细胞术实验报告规范（MIFlowCyt），仅适用于流式细胞术研究",
}


@dataclass
class RubricSelection:
    """Which checklists the review applies, and how that was decided."""
    rubrics: List[str]
    #: "requested" (the person named them), "model" (the selector chose) or
    #: "degraded" (the selector failed or returned nothing usable).
    status: str = "model"
    reason: str = ""
    #: requested ids that are not in AVAILABLE_RUBRICS, with the reason.
    rejected_requests: List[dict] = field(default_factory=list)
    #: the selector's note when the declared article type and the described design differ.
    design_note: str = ""


def split_requested(requested) -> tuple[List[str], List[dict]]:
    """Requested checklist ids -> (known ids in order, rejected with reason)."""
    if isinstance(requested, str):
        requested = [requested]
    known: List[str] = []
    rejected: List[dict] = []
    for raw in requested or []:
        name = str(raw or "").strip().lower().replace("-", "_").replace(" ", "_")
        if not name:
            continue
        if name in AVAILABLE_RUBRICS:
            if name not in known:
                known.append(name)
        else:
            rejected.append({"rubric": str(raw), "reason": "not an available checklist"})
    return known, rejected



class RubricSelectorAgent:
    """
    根据论文标题、摘要、方法和初步识别的研究类型，通过 LLM 选择最适用的审稿规范。
    始终包含 universal_rubric，额外最多选 MAX_SPECIALTY_RUBRICS 个专项规范。
    """

    def __init__(self, llm_gateway: LLMGateway):
        self.llm = llm_gateway

    async def select(
        self,
        document_ir: DocumentIR,
        study_profile: StudyProfile,
        requested=None,
        article_type: str = "",
    ) -> RubricSelection:
        """
        返回本篇论文适用的规范（含 universal_rubric）。
        指定了规范就直接采用；否则由模型选择；模型失败则只用 universal_rubric，并标记 degraded。
        """
        known, rejected = split_requested(requested)
        if known:
            rubrics = [UNIVERSAL] + [name for name in known if name != UNIVERSAL]
            return RubricSelection(
                rubrics=rubrics, status="requested",
                reason="checklists requested by the person", rejected_requests=rejected,
            )

        title = document_ir.title or "未知标题"
        if document_ir.abstract and hasattr(document_ir.abstract, 'text'):
            abstract = ' '.join(document_ir.abstract.text[:5])[:1000]
        else:
            abstract = "无摘要"
        methods = self._methods_excerpt(document_ir)
        study_types = ', '.join(study_profile.study_types) if study_profile.study_types else "未知"
        declared = str(article_type or "").strip()

        rubric_list = "\n".join(f"- {name}: {desc}" for name, desc in AVAILABLE_RUBRICS.items())

        prompt = f"""你是医学论文审稿规范专家。请根据以下论文信息，从可用规范列表中为该论文选择最合适的审稿规范。

【论文信息】
标题：{title}
摘要：{abstract}
方法节选：{methods or "（未识别到方法部分）"}
初步识别的研究类型：{study_types}
投稿人声明的文章类型：{declared or "（未声明）"}

【可用规范列表】
{rubric_list}

【选择规则】
1. universal_rubric 必须始终包含。
2. 在此基础上，按论文实际包含的研究设计选择专项规范，最多 {MAX_SPECIALTY_RUBRICS} 个；一篇稿件同时含几种设计（如诊断研究含预测模型、RCT 含经济学评价）时，各选对应规范。
3. 投稿人声明了文章类型时，把它当作投稿人的陈述：以它为准选规范；若方法部分描述的设计与声明不一致，在 design_note 里用一句话写明（声明了什么、方法实际描述了什么），一致则为 null。
4. 只根据论文实际研究设计选择，不要因为论文提到动物数据或引用某类研究就选择对应规范（例如：综述文章引用了动物实验，不应选 arrive）。
5. 研究类型不明确，或是叙述性综述、文献综述时，只选 universal_rubric。

返回 JSON 格式：
{{"selected": ["universal_rubric", "strobe"], "reasoning": "一句话说明选择理由", "design_note": null}}"""

        try:
            result = await self.llm.call_with_json_response(
                messages=[
                    {"role": "system", "content": "你是医学论文审稿规范选择专家，只输出JSON。"},
                    {"role": "user", "content": prompt}
                ],
                model_tier=ModelTier.FAST,
                temperature=0.0,
                max_tokens=300,
                timeout_sec=60
            )
            parsed = result.get("parsed_json", {})
            selected = parsed.get("selected", [])
            reasoning = str(parsed.get("reasoning", "") or "")
            design_note = parsed.get("design_note")
            design_note = design_note.strip() if isinstance(design_note, str) else ""

            if not isinstance(selected, list) or not selected:
                raise ValueError(f"返回格式异常: {selected}")
            selected, _ = split_requested(selected)
            if not selected:
                raise ValueError("返回规范均不在可用列表中")

            specialty = [r for r in selected if r != UNIVERSAL][:MAX_SPECIALTY_RUBRICS]
            rubrics = [UNIVERSAL] + specialty
            print(f"  → [RubricSelector] 选择规范: {rubrics} | 理由: {reasoning}")
            return RubricSelection(
                rubrics=rubrics, status="model", reason=reasoning,
                rejected_requests=rejected, design_note=design_note,
            )

        except Exception as e:
            logger.error(f"RubricSelector 失败，回退到 universal_rubric: {e}", exc_info=True)
            print(f"  → [RubricSelector] 失败，回退到 universal_rubric: {e}")
            return RubricSelection(
                rubrics=[UNIVERSAL], status="degraded",
                reason=f"the checklist selector failed ({type(e).__name__}); only the universal checklist was applied",
                rejected_requests=rejected,
            )

    @staticmethod
    def _methods_excerpt(document_ir: DocumentIR) -> str:
        methods = getattr(document_ir, "methods", None)
        full_text = getattr(methods, "full_text", None) or methods
        text = getattr(full_text, "text", None) or []
        return " ".join(text)[:1500] if isinstance(text, list) else str(text)[:1500]
