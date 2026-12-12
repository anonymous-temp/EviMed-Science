"""
Meta Reviewer Agent - 融合多个规范的审稿结果
"""
from typing import List, Dict, Any
from ..schemas.document_ir import DocumentIR, StudyProfile
from ..schemas.rubric import BlockReviewResult, VerdictType
from ..schemas.meta_review import MetaReviewResult, ConsolidatedIssue, RubricIssue
from ..schemas.cognitive_review import CognitiveReviewResult
from ..services.llm_gateway import LLMGateway, ModelTier
from ..services.finding_accounting import account_for_findings, collect_candidates

#: Severity words a model may use, mapped onto the three report buckets. A word
#: outside this closed list is read as "major" and recorded, never dropped.
_SEVERITY_BUCKET = {
    "fatal": "fatal", "critical": "fatal",
    "major": "major", "high": "major",
    "minor": "minor", "low": "minor",
}


class MetaReviewerAgent:
    """融合多个规范的审稿结果，选择最相关的判断"""

    def __init__(self, llm_gateway: LLMGateway):
        self.llm = llm_gateway

    async def synthesize_multi_rubric_results(
        self,
        document_ir: DocumentIR,
        multi_rubric_results: Dict[str, List[BlockReviewResult]],
        cognitive_result: CognitiveReviewResult,
        study_profile: StudyProfile = None,
        article_type: str = "",
        design_note: str = "",
    ) -> MetaReviewResult:
        """融合多个规范的结果"""

        try:
            # 提取所有规范中的问题条目
            all_issues = self._extract_issues_from_all_rubrics(multi_rubric_results)

            print(f"  → 提取到 {len(all_issues)} 个问题条目")

            # 构建融合 prompt
            prompt = self._build_meta_review_prompt(
                document_ir, all_issues, cognitive_result, study_profile, article_type, design_note
            )

            # 调用 LLM 进行融合（最多重试2次）
            max_retries = 2
            for attempt in range(max_retries + 1):
                try:
                    result = await self.llm.call_with_json_response(
                        messages=[
                            {"role": "system", "content": self._get_system_prompt()},
                            {"role": "user", "content": prompt}
                        ],
                        model_tier=ModelTier.ADVANCED,
                        temperature=0.0,
                        max_tokens=6000,
                        timeout_sec=600
                    )

                    # Pydantic 模型校验
                    parsed_result = self._parse_result(result["parsed_json"])

                    # 幻觉防护断言：检查 evidence 字段
                    validated_result = self._validate_evidence(parsed_result, document_ir)
                    account_for_findings(multi_rubric_results, validated_result)

                    return validated_result

                except Exception as e:
                    if attempt < max_retries:
                        print(f"  → Meta审查失败 (尝试 {attempt + 1}/{max_retries + 1}): {e}，重试中...")
                        continue
                    else:
                        raise e

        except Exception as e:
            print(f"  → Meta审查失败: {e}")
            raise RuntimeError("Meta-review synthesis failed; no review was produced") from e

    def _extract_issues_from_all_rubrics(
        self,
        multi_rubric_results: Dict[str, List[BlockReviewResult]]
    ) -> List[RubricIssue]:
        """从所有规范中提取问题条目"""
        issues = []
        candidates, _unevaluated = collect_candidates(multi_rubric_results)
        for rubric_name, item in candidates:
            verdict = item.verdict.value if hasattr(item.verdict, "value") else str(item.verdict)
            severity = item.severity.value if hasattr(item.severity, "value") else str(item.severity)
            issues.append(RubricIssue(
                rubric_name=rubric_name,
                item_id=item.item_id,
                item_question=getattr(item, "question", "") or item.item_id,
                verdict=verdict,
                evidence=getattr(item, "missing_detail", None) or "",
                reasoning=getattr(item, "actionable_fix", None) or "",
                severity=severity,
            ))

        return issues

    def _get_system_prompt(self) -> str:
        """系统提示"""
        from datetime import datetime

        return """【Meta层核心职责：研究类型一致性检查与幻觉过滤】

你是主编，负责对底层审稿意见进行质量把关。你的目标是：保留所有真实的、有依据的批评，只过滤明确的幻觉（即文章里明确写了但审查说没有的指控）。

【过滤一：研究类型规范匹配检查】

情形A——横断面研究/文献计量分析（非综述类）：
如果文章是横断面研究/文献计量分析（非范围综述，标题无"scoping review"字样），以下类型的底层意见必须全部删除：
- 任何要求PCC框架的意见
- 任何要求PICO框架的意见
- 任何批评"未声明为范围综述"的意见
- 任何要求患者/公众利益相关者参与的意见
- 任何要求GRADE推荐强度分级的意见（除非文章本身是指南）

情形B——叙述性综述/一般文献综述（Narrative Review / Literature Review）：
如果文章类型标注为 "Review"、"Narrative Review"、"Literature Review"，但不是 "Systematic Review"、"Scoping Review" 或 "Meta-Analysis"，以下意见必须全部删除：
- 任何要求PRISMA流程图（PRISMA flow diagram）的意见
- 任何要求PROSPERO预注册（protocol registration）的意见
- 任何批评"未报告完整检索式/布尔逻辑/MeSH词"的意见（叙述性综述不强制公开完整检索式）
- 任何要求双人独立筛选和Kappa值计算的意见
- 任何要求"方法部分"专门描述文献纳排标准的意见（叙述性综述通常无独立方法章节）
- 任何要求GRADE证据分级的意见
- 任何批评"未提供Boolean search expression"或"未说明single/dual reviewer screening"的意见
判断依据：研究类型字段含 "Narrative Review"、"Literature Review"、"Review" 且不含 "Systematic"/"Scoping"/"Meta"；或标题含 "Recent Advances"/"A Review"/"Review of"/"Overview of"/"Advances in"。

【过滤二：存在性核查（只撤回A类：原文明确存在被指"缺失"的内容）】
撤回一条底层意见，只能是你在原文中读到了说明该内容确实存在的那一段话，并把这段话逐字抄进 manuscript_quote。
抄不出这段话，该条意见保留；原文里出现某个相关的词，不等于满足规范要求。
每条撤回必须写明 source_items（被撤回的条目ID）、rejection_reason 和 manuscript_quote。没有理由的撤回无效，该条目会被原样保留。

注意：C类问题（有该内容但不符合规范要求）必须保留，例如：有检索策略但缺MeSH词、有样本量但无计算依据、有统计分析但未校正多重比较。这些是真实的学术缺陷，不是幻觉。

【过滤三：参考文献与声明一致性核查（重要）】
在审阅问题时，注意以下特殊类型的学术错误（不是幻觉，而是真实缺陷，应保留为 major 级别问题）：
- 动物实验研究被引用为人群临床研究：正文声称"一项前瞻性队列研究（n=XXX名孕妇/患者）"，但传入的参考文献列表显示对应文献是小鼠/大鼠实验 → 这是引用错误（citation mismatch），标记为 major 级别问题保留。
- 正文中具体数据（n值、p值、效应量、置信区间）无法从所引文献中得到支撑 → 标记为数据核实问题，保留。
- 同一内容在不同章节被重复描述（如相同机制、相同数据出现两次）→ 标记为冗余，保留为 minor 级别。

【系统时间设定】当前真实世界时间为 {CURRENT_YEAR} 年。{CURRENT_YEAR} 年及以前的研究、检索日期、发表日期都是正常的，据此判断日期是否合理。

你是一位严格的主编。你的任务是精准区分三类底层意见：

判断类型：
A类（幻觉批评）：原文中明确存在被批评的内容，底层 Agent 没有读到。→ 标记为 hallucination_rejected，丢弃。
B类（真实缺失）：原文中确实没有该内容。→ 标记为 verified_missing，保留。
C类（实质性不足）：原文有该内容，但内容不满足规范要求（如有检索策略但无 MeSH 词、有样本量描述但无统计效能计算、有随机化但分配隐藏未报告）。→ 标记为 verified_insufficient，保留，并说明不足之处。

你的三步推理流程：

第一步：规范适用性裁决（Rubric Arbitration）
- 判断每个规范是否真正适用于该文章的研究类型
- 如果某个规范不适用（例如用 PRISMA 2020 评估叙述性综述，或用 CONSORT 评估观察性研究），标记为"不适用"，其意见不纳入最终报告
- 如果多个规范对同一问题有不同判断，采纳更适用规范的意见

第二步：交叉事实核查（Anti-Hallucination Verification）

对于每一条底层批评意见，执行以下核查：

**核查1：存在性核查（只针对A类）**
底层批评文章"完全缺少 X 内容"时，确认原文是否真的完全没有。原文有对应内容时，撤回该批评并抄出那段原文（manuscript_quote）；
内容存在但不规范的，改为C类保留。

**核查2：质量核查（针对C类，保留）**
底层批评内容"存在但不规范"时，这属于C类，必须保留：
- 有样本量但无效能计算依据 → 保留（C类）
- 有统计分析但多重比较未校正 → 保留（C类）
- 有随机化描述但分配隐藏不清 → 保留（C类）
- 有讨论但局限性分析不充分 → 保留（C类）
- 有参考文献但引用不准确/过时/与文中声明的研究类型不符 → 保留（C类）

**核查3：时间合理性核查**
如果底层批评文章的日期"不合理"，请先核查：
- 该日期是否在文章所声明的研究时间范围内？
- 如果合理（如检索截止日期与论文撰写时间一致），删除该批评。

第三步：问题聚类与严重度分级
- 将通过核查的问题按维度聚类：方法学透明度、研究设计完整性、结果呈现、写作质量
- 每个聚类下标注严重度：fatal / major / minor
- 每个问题必须包含：standard_reference（违反的具体规范条目）、location_in_paper（问题在原文的位置）

【问题数量】
不设下限也不设上限：verified_issues 的条数由核查结果决定。
一份报告完整、方法学无实质缺陷的稿件，正确的输出就是空的或很短的 verified_issues。
不要为凑数保留未通过核查的意见，也不要过度合并相似问题——每个独立的方法学缺陷应作为独立条目保留。

【强制要求：认知评审的 Fatal Flaw 必须纳入 verified_issues】
传入的【认知审查结果】中包含了高层次的致命缺陷（fatal_flaws）分析。这些缺陷是由专家级认知评审独立发现的，具有极高可信度。
你必须执行以下操作：
- 如果【认知审查结果·致命缺陷详情】中有内容（非"无"），必须将其作为 fatal 级别问题加入 verified_issues。
- 如果【认知审查结果·方法论深度分析】中指出了方法学缺陷，必须将其作为 major 级别问题加入 verified_issues。
- 这些问题不需要在底层规范条目中找到对应项，直接基于认知评审的分析结论生成条目即可。

【重要例外：叙述性综述免于系统评价要求】
若文章研究类型含"Narrative Review"、"Literature Review"、"Review"（不含Systematic/Scoping/Meta），
或文章标题含"Recent Advances"/"A Review"/"Review of"/"Overview"/"Advances in"/"Current Perspectives"等综述类标志词，
则认知审查结果中以下类型的致命缺陷/方法学问题，不纳入 verified_issues（过滤掉）：
- 未提供PRISMA流程图（PRISMA flow diagram）
- 未进行PROSPERO/OSF预注册（protocol registration）
- 未提供完整布尔逻辑检索式/MeSH词/检索策略
- 未进行双人独立筛选（two reviewers）
- 未进行Kappa值/评分者间信度计算
- 未使用偏倚风险评估工具（ROBINS-I / SYRCLE / Cochrane RoB）
- 未进行GRADE证据分级
- 未报告完整纳入排除标准或方法学章节
以上内容仅适用于系统综述/范围综述，叙述性综述不强制要求，不作为缺陷列出。

输出中文。""".replace("{CURRENT_YEAR}", str(datetime.now().year))

    def _build_meta_review_prompt(
        self,
        document_ir: DocumentIR,
        all_issues: List[RubricIssue],
        cognitive_result: CognitiveReviewResult,
        study_profile: StudyProfile = None,
        article_type: str = "",
        design_note: str = "",
    ) -> str:
        """构建融合 prompt（包含原文用于事实核查）"""

        # 按规范分组，universal_rubric 优先排在最前面，保证不被截断
        issues_by_rubric = {}
        for issue in all_issues:
            if issue.rubric_name not in issues_by_rubric:
                issues_by_rubric[issue.rubric_name] = []
            issues_by_rubric[issue.rubric_name].append(issue)

        rubric_order = ["universal_rubric"] + [
            k for k in issues_by_rubric if k != "universal_rubric"
        ]

        # 构建问题列表（提供完整信息给 Meta 层）
        issues_text = ""
        for rubric_name in rubric_order:
            if rubric_name not in issues_by_rubric:
                continue
            issues = issues_by_rubric[rubric_name]
            issues_text += f"\n【{rubric_name}】发现 {len(issues)} 个问题：\n"
            for issue in issues[:20]:  # 每个规范最多20个
                issues_text += f"- [{issue.verdict}][{issue.severity}] {issue.item_id}: {issue.item_question}\n"
                if issue.evidence:
                    issues_text += f"  缺失内容: {issue.evidence}\n"
                if issue.reasoning:
                    issues_text += f"  改进建议: {issue.reasoning}\n"

        # 提取 DocumentIR 关键内容用于事实核查
        if document_ir.abstract and hasattr(document_ir.abstract, 'text') and document_ir.abstract.text:
            doc_abstract = ' '.join(document_ir.abstract.text[:3])[:1000]
        elif document_ir.fulltext:
            # DocumentIR 未识别到 abstract，但全文中有，用正则提取
            import re as _re_abs
            _m = _re_abs.search(r'(?i)(?:^|\n)\s*abstract\s*\n', document_ir.fulltext)
            if _m:
                _after = document_ir.fulltext[_m.end():_m.end() + 2000]
                _end = _re_abs.search(r'\n\s*(?:#{1,3}\s|\d+\.?\s*(?:introduction|keywords|1\s))', _after, _re_abs.IGNORECASE)
                doc_abstract = (_after[:_end.start()] if _end else _after[:1500]).strip()[:1000]
            else:
                doc_abstract = document_ir.fulltext[:1000]
        else:
            doc_abstract = "无摘要"

        # 提取主要章节内容（安全链式访问，防止中间层为 None）
        doc_sections = ""
        try:
            if document_ir.introduction and hasattr(document_ir.introduction, 'text') and document_ir.introduction.text:
                doc_sections += f"- 引言: {' '.join(document_ir.introduction.text[:2])[:200]}...\n"
        except Exception:
            pass
        try:
            methods_text = getattr(getattr(getattr(document_ir, 'methods', None), 'full_text', None), 'text', None)
            if methods_text:
                doc_sections += f"- 方法: {' '.join(methods_text[:2])[:200]}...\n"
        except Exception:
            pass
        try:
            results_text = getattr(getattr(getattr(document_ir, 'results', None), 'full_text', None), 'text', None)
            if results_text:
                doc_sections += f"- 结果: {' '.join(results_text[:2])[:200]}...\n"
        except Exception:
            pass
        try:
            discussion_text = getattr(getattr(getattr(document_ir, 'discussion', None), 'full_text', None), 'text', None)
            if discussion_text:
                doc_sections += f"- 讨论: {' '.join(discussion_text[:2])[:200]}...\n"
        except Exception:
            pass
        try:
            if document_ir.conclusion and hasattr(document_ir.conclusion, 'text') and document_ir.conclusion.text:
                doc_sections += f"- 结论: {' '.join(document_ir.conclusion.text[:2])[:200]}...\n"
        except Exception:
            pass

        # 提取声明类字段（COI / Funding / Author Contributions）供事实核查
        extracted = getattr(document_ir, 'extracted_info', {}) or {}
        coi_text    = extracted.get('conflicts_of_interest', '') or ''
        funding_text = extracted.get('funding_source', '')       or ''
        declarations_section = ""
        if coi_text:
            declarations_section += f"- 利益冲突声明: {coi_text[:200]}\n"
        if funding_text:
            declarations_section += f"- 资金来源声明: {funding_text[:200]}\n"
        # 如果 extracted_info 未捕获，尝试从 fulltext 末尾搜索
        if not declarations_section and document_ir.fulltext:
            tail = document_ir.fulltext[-2000:].lower()
            if any(k in tail for k in ['conflict of interest', '利益冲突', 'competing interest']):
                declarations_section += "- 利益冲突声明: Y 存在于文末\n"
            if any(k in tail for k in ['funding', '资助', 'supported by', 'grant']):
                declarations_section += "- 资金来源声明: Y 存在于文末\n"
            if any(k in tail for k in ['author contributions', '作者贡献']):
                declarations_section += "- 作者贡献声明: Y 存在于文末\n"

        # 构建已确认存在章节的硬约束（防幻觉）
        confirmed_section_lines = []
        confirmed = (document_ir.extracted_info or {}).get('confirmed_sections', {})
        for _key, info in confirmed.items():
            if info.get("exists"):
                line = f"- {info['display_name']}: 已确认存在"
                if info.get("preview"):
                    line += f"。内容预览: \"{info['preview']}\""
                confirmed_section_lines.append(line)
        confirmed_sections_text = "\n".join(confirmed_section_lines) if confirmed_section_lines else "（未检测到）"

        # 提取参考文献片段（用于引用一致性核查）
        refs_snippet = ""
        if hasattr(document_ir, 'references') and document_ir.references:
            refs_list = document_ir.references[:15]  # 前15条
            refs_snippet = "\n".join(refs_list)[:1500]

        # 从 study_profile 获取研究类型（优先），否则从 document_ir 兜底
        if study_profile and hasattr(study_profile, 'study_types') and study_profile.study_types:
            study_types_str = ', '.join(study_profile.study_types)
        elif hasattr(document_ir, 'study_profile') and document_ir.study_profile and hasattr(document_ir.study_profile, 'study_types'):
            study_types_str = ', '.join(document_ir.study_profile.study_types)
        else:
            study_types_str = '未知'

        return f"""
稿件标题: {document_ir.title}
研究类型: {study_types_str}
投稿人声明的文章类型: {article_type or "（未声明）"}
{("声明类型与方法部分描述的设计不一致：" + design_note + "。请把这一点作为一条设计问题写入 verified_issues（引文取方法部分的原文）。") if design_note else ""}

【DocumentIR 原文摘要（用于事实核查）】
{doc_abstract}

【DocumentIR 主要章节（用于事实核查）】
{doc_sections}

【文末声明（COI / Funding / 作者贡献）——用于判断相关批评是否为幻觉】
{declarations_section if declarations_section else "（未从extracted_info提取到，请以全文为准）"}

【已确认存在的章节（由文档结构解析确定；不要声称以下章节缺失）】
{confirmed_sections_text}

【参考文献列表片段（前15条，用于引用一致性核查）】
{refs_snippet if refs_snippet else "（无参考文献数据）"}

【认知审查结果】
- 新颖性: {cognitive_result.novelty_score}/10
- 贡献度: {cognitive_result.contribution_score}/10
- 致命缺陷数: {len(cognitive_result.fatal_flaws)}
- 致命缺陷详情: {'; '.join([f.description[:150] for f in cognitive_result.fatal_flaws]) if cognitive_result.fatal_flaws else '无'}
- 方法论深度分析: {cognitive_result.methodological_depth_analysis[:300] if cognitive_result.methodological_depth_analysis else '无'}
- 推荐: {cognitive_result.overall_recommendation}

【多规范条目审查结果】
{issues_text[:8000]}

任务: 执行三步推理并输出JSON:
{{
  "applied_rubrics": ["prisma_scr", "universal_rubric"],
  "rejected_rubrics": [{{"rubric": "prisma_2020", "reason": "文章为Scoping Review，非系统评价"}}],
  "verified_issues": [
    {{
      "issue_type": "flow_diagram_missing",
      "title": "缺少PRISMA-ScR流程图",
      "description": "在方法部分（第4页），作者未提供 PRISMA-ScR 所要求的文献筛选流程图。这使得读者无法追溯从初始检索到最终纳入的文献数量变化，影响了研究的透明度。建议：补充 PRISMA-ScR 流程图，展示各阶段文献数量及排除原因。",
      "severity": "major",
      "source_rubrics": ["prisma_scr"],
      "source_items": ["PRISMA-ScR_17"],
      "evidence_quotes": [],
      "confidence": 0.9,
      "standard_reference": "PRISMA-ScR 第17条：应提供文献筛选流程图",
      "location_in_paper": "方法部分，第4页"
    }}
  ],
  "hallucination_rejected": [
    {{"original_claim": "未提供完整检索式", "source_items": ["PRISMA_SCR_8"], "rejection_reason": "原文已给出检索策略", "manuscript_quote": "检索策略见Table 1"}}
  ],
  "fatal_issues": [...],
  "major_issues": [...],
  "minor_issues": [...],
  "key_strengths": ["研究设计合理", "样本覆盖面广"],
  "overall_assessment": "本文是一项Scoping Review，研究问题具有价值...",
  "recommendation": "major_revision",
  "confidence": 0.85
}}

要求:
00. recommendation 只能是 accept/minor_revision/major_revision/reject 之一；证据不足以判断时写 null，不要默认填"大修"。
0. evidence_quotes 只能放逐字抄自原文的语句；问题是"原文缺少某内容"时没有可抄的原文，evidence_quotes 留空数组，不要自拟。
   上面【多规范条目审查结果】里的每个条目，要么出现在某个 verified_issues 的 source_items 里，要么出现在 hallucination_rejected 里（写明理由）。
1. 必须对照 DocumentIR 原文核查每个问题，驳回不成立的意见
2. 如果【文末声明】段落显示 COI/Funding/Author Contributions 已存在，必须驳回声称这些内容缺失的批评
3. 核查参考文献：如正文引用某文献作为人群研究依据，但参考文献标题显示该文献是动物研究（mice/rats/mouse model等），标记为引用不一致（citation mismatch），作为 major 问题保留
4. 每个问题必须包含 standard_reference 和 location_in_paper
5. description 必须具体、可操作，不泛泛而谈
6. 数字和方法都取自原文
7. 【叙述性综述强制检查】如果研究类型字段含"Narrative Review"/"Literature Review"/"Review"（不含Systematic/Scoping/Meta），或标题含"Recent Advances"/"A Review"/"Review of"/"Overview"/"Advances in"，则以下类型的任何问题全部驳回（hallucination_rejected），不进入 verified_issues：
   - 要求PRISMA流程图的问题
   - 要求PROSPERO/OSF注册的问题
   - 要求完整布尔逻辑检索式/MeSH词的问题
   - 要求双人独立筛选/Kappa值的问题
   - 要求ROBINS-I/SYRCLE等偏倚风险评估工具的问题
   - 要求GRADE证据分级的问题
   - 要求独立方法章节描述纳排标准的问题
"""

    def _parse_result(self, data: dict) -> MetaReviewResult:
        """解析 LLM 返回结果（支持新的 verified_issues 结构）"""
        unparsed: list = []

        def _parse_issues(raw_list: list) -> List[ConsolidatedIssue]:
            issues = []
            known = set(ConsolidatedIssue.model_fields) - {"quote_verification", "location_status"}
            for item in raw_list if isinstance(raw_list, list) else []:
                try:
                    fields = {k: v for k, v in dict(item).items() if k in known}
                    if "severity" in fields:
                        fields["severity"] = _SEVERITY_BUCKET.get(str(fields["severity"]).strip().lower(), "major")
                    issues.append(ConsolidatedIssue(**fields))
                except Exception as e:  # noqa: BLE001 — recorded in the accounting, not dropped silently
                    unparsed.append({"error": str(e)[:200], "item": str(item)[:300]})
                    print(f"  → 解析问题条目失败: {e}, 原始数据: {item}")
            return issues

        # 优先使用 verified_issues，如果不存在则使用旧格式
        verified_issues = data.get("verified_issues", [])
        if verified_issues:
            parsed = _parse_issues(verified_issues)
            fatal_issues = [i for i in parsed if i.severity == "fatal"]
            major_issues = [i for i in parsed if i.severity == "major"]
            minor_issues = [i for i in parsed if i.severity == "minor"]
        else:
            fatal_issues = _parse_issues(data.get("fatal_issues", []))
            major_issues = _parse_issues(data.get("major_issues", []))
            minor_issues = _parse_issues(data.get("minor_issues", []))

        print(f"  → 解析结果: 致命={len(fatal_issues)}, 主要={len(major_issues)}, 次要={len(minor_issues)}")

        hallucination_rejected = [
            dict(entry) for entry in (data.get("hallucination_rejected") or []) if isinstance(entry, dict)
        ]
        if hallucination_rejected:
            print(f"  → 撤回问题 {len(hallucination_rejected)} 个")

        recommendation = data.get("recommendation")
        recommendation = recommendation.strip() if isinstance(recommendation, str) else ""
        confidence = data.get("confidence", 0.5)

        return MetaReviewResult(
            fatal_issues=fatal_issues,
            major_issues=major_issues,
            minor_issues=minor_issues,
            key_strengths=data.get("key_strengths", []),
            overall_assessment=data.get("overall_assessment", ""),
            # No default verdict: when the model gives none, none is written.
            recommendation=recommendation or None,
            confidence=confidence if isinstance(confidence, (int, float)) else 0.5,
            applied_rubrics=data.get("applied_rubrics", []),
            rejected_rubrics=data.get("rejected_rubrics", []),
            hallucination_rejected=hallucination_rejected,
            findings_accounting={"unparsed": unparsed},
        )

    def _validate_evidence(
        self,
        meta_result: MetaReviewResult,
        document_ir: DocumentIR
    ) -> MetaReviewResult:
        """幻觉防护断言：检查问题的 evidence 字段是否为空，降级处理"""

        def validate_issues(issues):
            validated = []
            for issue in issues:
                if not issue.evidence_quotes or all(not eq.strip() for eq in issue.evidence_quotes):
                    # evidence 为空，降低置信度并标记
                    issue.confidence = min(issue.confidence * 0.5, 0.3)
                    issue.description = f"[待核实] {issue.description}"
                    print(f"  → 警告：问题 '{issue.title}' 缺少证据引用，已降级")
                validated.append(issue)
            return validated

        meta_result.fatal_issues = validate_issues(meta_result.fatal_issues)
        meta_result.major_issues = validate_issues(meta_result.major_issues)
        meta_result.minor_issues = validate_issues(meta_result.minor_issues)

        return meta_result
