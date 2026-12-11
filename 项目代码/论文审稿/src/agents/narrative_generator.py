"""
Narrative Report Generator - 生成自然语言审稿报告
"""
from typing import Dict, Any
from ..schemas.document_ir import DocumentIR
from ..schemas.meta_review import MetaReviewResult, NarrativeReport
from ..schemas.cognitive_review import CognitiveReviewResult
from ..services.llm_gateway import LLMGateway, ModelTier
from datetime import datetime
import re
import logging

logger = logging.getLogger(__name__)


# No length target. The report is as long as the verified findings make it: the
# 8-15 finding quota, the 300-character-per-finding floor, the 5,000-character
# total and the second expansion pass together meant a clean manuscript could
# not receive a clean review, only a padded one.


class NarrativeReportGenerator:
    """生成自然语言审稿报告，模仿真实审稿人"""

    def __init__(self, llm_gateway: LLMGateway, language: str = "zh"):
        self.language = language
        self.llm = llm_gateway

    # ──────────────────────────────────────────────
    # 工具方法
    # ──────────────────────────────────────────────

    def _language_instruction(self) -> str:
        return "Write the entire output in English." if self.language == "en" else "输出中文。"

    def _clean_internal_tags(self, text: str) -> str:
        """过滤掉报告中的内部规范标签，如 universal_rubric:URVAR_METHOD_03 等"""
        if not text:
            return ""
        patterns = [
            r'[a-zA-Z0-9_]+_rubric:[A-Z0-9_]+',
            r'[A-Z0-9_]+_rubric(?=\s|[，。、：]|$)',
            r'URVAR_[A-Z0-9_]+',
            r'PRISMA_[A-Z0-9_]+',
            r'CONSORT_[A-Z0-9_]+',
            r'STROBE_[A-Z0-9_]+',
            r'TRIPOD_[A-Z0-9_]+'
        ]
        cleaned = text
        for p in patterns:
            cleaned = re.sub(p, '', cleaned)
        cleaned = re.sub(r'\(\s*\)', '', cleaned)
        # 只压缩行内多余空格，保留换行符
        cleaned = re.sub(r'[^\S\n]{2,}', ' ', cleaned).strip()
        return cleaned

    def _strip_minor_from_issues(self, text: str) -> tuple:
        """
        从 critical_issues_narrative 中剥离 LLM 越界写入的次要建议段落。
        返回 (主体内容, 次要建议内容) 两部分。
        """
        if not text:
            return text, ""
        # 先规范化换行符：将字面量 \\n 转为真实换行
        text = text.replace('\\n', '\n').replace('\\r', '')
        # 匹配 ## 次要建议 / ### 次要建议 / **次要建议** 等各种标题变体
        pattern = r'\n+(?:#{1,3}\s*次要建议|\*{1,2}次要建议\*{1,2}|次要建议[:：]).*'
        m = re.search(pattern, text, flags=re.DOTALL)
        if m:
            main_part  = text[:m.start()].strip()
            minor_part = re.sub(r'^(?:#{1,3}\s*次要建议|\*{1,2}次要建议\*{1,2}|次要建议[:：])\s*', '',
                                text[m.start():].strip(), flags=re.MULTILINE).strip()
            return main_part, minor_part
        return text, ""

    def _split_prose_to_numbered(self, text: str) -> str:
        """
        后处理：将散文段落的修改意见强制转为数字编号分点。
        如果 LLM 已经输出了编号（1. 2. 3.），则直接返回。
        如果是散文，则按句号/分号拆分为多个段落，每段加编号。
        章节标题行（## 开头）保留不处理。
        """
        if not text:
            return text

        # 检查是否已经有编号格式（1、 或 1. 或 ① 等）
        already_numbered = bool(re.search(r'(?:^|\n)\s*(?:\d+[、.．]\s*|[①②③④⑤⑥⑦⑧⑨⑩])', text))
        if already_numbered:
            # 统一将 "1." / "1．" 格式转换为 "1、"（顿号不被 Markdown 识别为列表）
            text = re.sub(r'(?m)^\s*(\d+)[.．]\s*', r'\1、', text)
            # 确保每个编号前有空行分隔（章节标题前不插入）
            text = re.sub(r'(?m)(?<!^)(?=^\d+、)', '\n', text, flags=re.MULTILINE)
            return re.sub(r'\n{3,}', '\n\n', text).strip()

        # 散文模式：按段落拆分（双换行或"首先/其次/此外/最后/另外/值得"等连接词）
        # 先尝试按双换行拆
        paragraphs = [p.strip() for p in re.split(r'\n{2,}', text) if p.strip()]

        # 如果只有一个段落（整段散文），按"首先|其次|此外|更为|更重要|尤其|最后|另外|值得关注"拆分
        if len(paragraphs) <= 1:
            split_pattern = r'(?<=[。；])\s*(?=首先|其次|此外|更为|更重要|尤其|最后|另外|值得关注|在写作|在表述|在次要)'
            parts = re.split(split_pattern, text)
            paragraphs = [p.strip() for p in parts if p.strip() and len(p.strip()) > 20]

        # 如果还是只有一个段落，按句号强制拆（每2-3句为一点）
        if len(paragraphs) <= 1:
            sentences = re.split(r'(?<=[。！？])', text)
            sentences = [s.strip() for s in sentences if s.strip() and len(s.strip()) > 10]
            # 每3句合并为一点
            merged = []
            for i in range(0, len(sentences), 3):
                chunk = ''.join(sentences[i:i+3])
                if chunk:
                    merged.append(chunk)
            paragraphs = merged if merged else paragraphs

        if not paragraphs:
            return text

        # 加编号（使用 "1、" 格式，不被Markdown识别为列表）
        # 过滤章节标题行（## 开头），只保留实质内容段落
        numbered_lines = []
        counter = 1
        for para in paragraphs:
            if para.startswith('##') or para.startswith('###'):
                continue  # 丢弃二级/三级标题，不输出
            numbered_lines.append(f"{counter}、{para}")
            counter += 1

        return '\n\n'.join(numbered_lines)

    def _merge_minor_into_issues(self, critical: str, minor: str) -> str:
        """将次要建议合并到修改意见末尾（如果次要建议有实质内容）"""
        if not minor or len(minor.strip()) < 20:
            return critical

        # 计算当前最大编号（支持 "1、" 格式）
        nums = re.findall(r'(?:^|\n)\s*(\d+)[、.]', critical)
        next_num = (max(int(n) for n in nums) + 1) if nums else 1

        # 将次要建议段落也拆分并追加
        minor_paragraphs = [p.strip() for p in re.split(r'\n{2,}', minor) if p.strip()]
        if not minor_paragraphs:
            minor_paragraphs = [minor.strip()]

        appended = critical.rstrip()
        for para in minor_paragraphs:
            # 跳过已经是编号格式的行（支持 "1、" 格式）
            if re.match(r'^\d+[、.]', para):
                appended += f"\n\n{para}"
            else:
                appended += f"\n\n{next_num}、{para}"
                next_num += 1

        return appended

    def _get_report_outline(self, study_types: str) -> str:
        """根据研究类型返回报告大纲结构（仅用于组织报告格式，不对外展示）"""
        st = study_types.lower()
        if any(k in st for k in ['systematic', 'meta', 'review', '系统', '综述', 'meta-analysis']):
            return (
                "## 一、检索策略与文献筛选\n"
                "## 二、纳入研究的质量评估\n"
                "## 三、异质性分析与合并方法\n"
                "## 四、结果报告规范性\n"
                "## 五、讨论与结论质量\n"
                "## 六、写作与语言表达"
            )
        elif any(k in st for k in ['rct', 'randomized', 'randomised', 'trial', '随机', '临床试验']):
            return (
                "## 一、随机化与盲法设计\n"
                "## 二、统计分析与样本量\n"
                "## 三、结果报告完整性\n"
                "## 四、安全性与不良事件报告\n"
                "## 五、讨论与结论质量\n"
                "## 六、写作与语言表达"
            )
        elif any(k in st for k in ['ai', 'machine learning', 'deep learning', 'prediction', '预测', '机器学习']):
            return (
                "## 一、数据集与特征工程\n"
                "## 二、模型设计与验证\n"
                "## 三、过拟合与泛化能力\n"
                "## 四、结果解释与临床意义\n"
                "## 五、报告规范符合度（TRIPOD-AI）\n"
                "## 六、写作与语言表达"
            )
        else:
            # 通用大纲（观察性研究、横断面、病例对照等）
            return (
                "## 一、研究设计与方法学\n"
                "## 二、统计分析与数据处理\n"
                "## 三、结果报告规范性\n"
                "## 四、讨论与结论质量\n"
                "## 五、报告规范符合度\n"
                "## 六、写作与语言表达"
            )

    async def _generate_recommendation(
        self,
        overall_eval: str,
        issues: str,
        document_ir: DocumentIR,
        meta_review: 'MetaReviewResult',
    ) -> str:
        """独立生成推荐意见（当主 LLM 输出中 recommendation_narrative 为空时调用）。失败返回空字符串，不写默认建议。"""
        study_types = "未知"
        if hasattr(document_ir, 'study_profile') and document_ir.study_profile:
            study_types = ', '.join(document_ir.study_profile.study_types)

        prompt = f"""基于以下审稿意见，撰写200-300字的推荐意见段落。

稿件研究类型：{study_types}

【总体评价】
{overall_eval[:500]}

【主要修改意见摘要】
{issues[:2000]}

【要求】
1. 结构：①1-2句给出修改程度建议（如大修、小修）；②3-4句列举必须修改的核心问题（方法学、统计等关键缺陷）。这是审稿人的建议，不是期刊的录用决定，不要评价期刊适配性
2. 语气专业，不得出现评分词汇（如"8.0/10"、"评分"等）
3. 直接输出推荐意见正文，不要输出JSON，不要添加标题
4. 不得为空字符串"""

        try:
            result = await self.llm.call_with_retry(
                messages=[
                    {"role": "system", "content": "你是资深医学期刊审稿专家。" + self._language_instruction()},
                    {"role": "user", "content": prompt}
                ],
                model_tier=ModelTier.ADVANCED,
                temperature=0.5,
                max_tokens=1000,
                timeout_sec=120,
            )
            rec = result.get("content", "").strip()
            rec = self._clean_internal_tags(rec)
            rec = rec.strip().strip('；;"""\'\'')
            print(f"  → [_generate_recommendation] 独立生成成功: {len(rec)}字")
            if rec and len(rec) > 50:
                return rec
            print(f"  → [_generate_recommendation] 生成内容过短，不写推荐意见")
        except Exception as e:
            print(f"  → [_generate_recommendation] 独立生成失败: {e}")
        return ""

    # ──────────────────────────────────────────────
    # 主方法
    # ──────────────────────────────────────────────

    @staticmethod
    def _parse_json_from_text(text: str) -> dict:
        """从 LLM 纯文本输出中提取各字段。
        优先尝试标准 JSON 解析；失败时回退到基于字段名的正则提取。"""
        import json as _json
        import re as _re

        # ── 方法A：标准 JSON 解析 ──
        raw = text

        # 1) 尝试提取 ```json ... ``` 代码块
        if "```json" in raw:
            try:
                block = raw.split("```json", 1)[1].split("```", 1)[0].strip()
                return _json.loads(block)
            except Exception:
                pass

        # 2) 尝试直接解析裸 JSON
        start = raw.find("{")
        if start >= 0:
            candidate = raw[start:]
            # 找最后一个 } 并逐步尝试
            for end in range(len(candidate), max(0, len(candidate) - 5), -1):
                if end <= 0 or candidate[end - 1] != "}":
                    continue
                try:
                    return _json.loads(candidate[:end])
                except Exception:
                    continue

        # ── 方法B：基于字段名的正则提取（回退方案）──
        # 模型总是输出相同的字段名，按顺序提取每个字段的值
        FIELD_NAMES = [
            "outline",
            "overall_evaluation",
            "critical_issues_narrative",
            "minor_suggestions_narrative",
            "recommendation_narrative",
        ]

        result = {}
        for idx, field in enumerate(FIELD_NAMES):
            # 当前字段的模式: "field_name": "...
            # 找到下一个字段的起始位置来截取当前字段的值
            pattern = rf'"{field}"\s*:\s*"'
            match = _re.search(pattern, raw)
            if not match:
                result[field] = ""
                continue

            value_start = match.end()  # 值开始位置（跳过开头引号）

            # 值结束位置：下一个字段名开始，或 JSON 的 }
            next_field_start = len(raw)
            for next_field in FIELD_NAMES[idx + 1:]:
                next_match = _re.search(rf',\s*"{next_field}"\s*:', raw[value_start:])
                if next_match:
                    next_field_start = value_start + next_match.start()
                    break

            # 如果没有后续字段，取到 } 为止
            if next_field_start == len(raw):
                brace_pos = raw.rfind("}")
                if brace_pos > value_start:
                    next_field_start = brace_pos

            # 提取并清理值
            value = raw[value_start:next_field_start].rstrip()
            # 去掉尾部引号和逗号
            while value and value[-1] in ('"', ',', ' ', '\n', '\r', '\t'):
                value = value[:-1].rstrip()

            # 还原 JSON 转义序列
            value = value.replace('\\n', '\n').replace('\\t', '\t').replace('\\"', '"').replace('\\\\', '\\')
            # 去除首尾多余的分号和引号
            value = value.strip().strip('；;"""\'\'')
            # 清除 JSON 字符串转义残留的引号/逗号碎片（如段落间的 ", " 分隔）
            value = _re.sub(r'"\s*,\s*"', '\n\n', value)
            value = _re.sub(r'(?m)^\s*"\s*,?\s*$', '', value)
            value = _re.sub(r'(?m)^(\s*)"(\d+[、.．])', r'\1\2', value)
            value = _re.sub(r'\n{3,}', '\n\n', value).strip()
            result[field] = value

        if result:
            print(f"  → [NarrativeGen·回退解析] 成功提取字段: {list(result.keys())}")
            for k, v in result.items():
                print(f"    {k}: {len(v)}字")

        return result

    async def generate_narrative_report(
        self,
        document_ir: DocumentIR,
        meta_review: MetaReviewResult,
        cognitive_result: CognitiveReviewResult,
        technical_appendix: Dict[str, Any] = None
    ) -> NarrativeReport:
        """生成自然语言报告"""

        max_retries = 2

        # Every finding goes to the narrative; none is filtered by a second model pass.
        verified_issues = meta_review.fatal_issues + meta_review.major_issues + meta_review.minor_issues

        for attempt in range(max_retries + 1):
            try:
                prompt = self._build_prompt(document_ir, meta_review, cognitive_result, verified_issues)

                result = await self.llm.call_with_retry(
                    messages=[
                        {"role": "system", "content": self._get_system_prompt()},
                        {"role": "user", "content": prompt}
                    ],
                    model_tier=ModelTier.ADVANCED,
                    temperature=0.65,
                    max_tokens=8000,
                    timeout_sec=600
                )

                # 手动从文本中解析 JSON（不使用 json_object 模式，避免模型输出受限）
                content = result["content"]
                print(f"  → [NarrativeGen·原始响应] content长度={len(content)}, 前300字: {content[:300]}")
                print(f"  → [NarrativeGen·token用量] input={result.get('input_tokens', '?')}, output={result.get('output_tokens', '?')}, max=8000")
                parsed = self._parse_json_from_text(content)
                print(f"  → [NarrativeGen·解析结果] parsed keys={list(parsed.keys()) if parsed else '空'}")
                if not isinstance(parsed, dict):
                    raise ValueError(f"LLM 返回的 JSON 不是字典类型: {type(parsed)}")

                overall_eval    = self._clean_internal_tags(parsed.get("overall_evaluation", ""))
                issues_raw      = self._clean_internal_tags(parsed.get("critical_issues_narrative", ""))
                minor_raw       = self._clean_internal_tags(parsed.get("minor_suggestions_narrative", ""))
                recommendation  = self._clean_internal_tags(parsed.get("recommendation_narrative", ""))
                # 去除推荐意见首尾的分号和引号包裹
                recommendation = recommendation.strip().strip('；;"""\'\'')
                # 如果推荐意见为空或过短，发起独立 LLM 生成
                if not recommendation or len(recommendation) < 50:
                    print(f"  → recommendation_narrative 为空或过短({len(recommendation)}字)，发起独立生成...")
                    recommendation = await self._generate_recommendation(overall_eval, issues_raw, document_ir, meta_review)

                print(f"  → [NarrativeGen·原始长度] overall={len(overall_eval)}, issues={len(issues_raw)}, recommend={len(recommendation)}")
                print(f"  → [NarrativeGen·token用量] input={result.get('input_tokens', '?')}, output={result.get('output_tokens', '?')}, max=8000")

                # ── 后处理1：剥离 LLM 越界写入的次要建议段落 ──
                issues_stripped, extracted_minor = self._strip_minor_from_issues(issues_raw)

                # ── 后处理2：清除 LLM 可能输出的章节标题行（## / ###）──
                issues_stripped = re.sub(r'(?m)^#{1,3}\s+.*\n?', '', issues_stripped).strip()
                issues_stripped = re.sub(r'\n{3,}', '\n\n', issues_stripped)

                # ── 后处理3：将修改意见强制转为分点 ──
                issues_numbered = self._split_prose_to_numbered(issues_stripped)

                # ── 后处理4：将次要建议合并入修改意见末尾 ──
                combined_minor = (extracted_minor + "\n\n" + minor_raw).strip() if minor_raw else extracted_minor
                issues_final = self._merge_minor_into_issues(issues_numbered, combined_minor)

                # A clean manuscript legitimately produces a short issues section,
                # so only an empty overall evaluation counts as "nothing generated".
                if len(overall_eval) < 30:
                    if attempt < max_retries:
                        print(f"  → 总体评价为空 ({len(overall_eval)}字)，重试生成...")
                        continue
                    else:
                        print(f"  → 警告：总体评价过短")

                return NarrativeReport(
                    title=document_ir.title or "未知标题",
                    outline=parsed.get("outline", ""),
                    overall_evaluation=overall_eval,
                    key_strengths_narrative="",
                    critical_issues_narrative=issues_final,
                    minor_suggestions_narrative="",   # 已合并到 critical_issues_narrative
                    recommendation_narrative=recommendation,
                    recommendation=meta_review.recommendation,
                    generated_at=datetime.now(),
                    technical_appendix=technical_appendix
                )

            except Exception as e:
                if attempt < max_retries:
                    logger.error(f"自然语言生成失败 (尝试 {attempt + 1}/{max_retries + 1}): {e}", exc_info=True)
                    print(f"  → 自然语言生成失败 (尝试 {attempt + 1}/{max_retries + 1}): {e}，重试中...")
                    continue
                else:
                    logger.error(f"自然语言生成全部失败: {e}", exc_info=True)
                    print(f"  → 自然语言生成失败: {e}")
                    raise RuntimeError(
                        "Narrative peer-review generation failed; no report was produced"
                    ) from e

    # ──────────────────────────────────────────────
    # Prompt 构建
    # ──────────────────────────────────────────────

    def _get_system_prompt(self) -> str:
        """系统提示"""
        return """【系统时间设定】当前真实世界时间为 2026年。任何发生在 2026 年及以前的研究、检索日期、发表日期都是完全合法且正常的。绝对禁止以'时间发生在未来'为由批评任何 2026 年的日期！

你是一位为顶级医学期刊（如 The Lancet、JAMA、BMJ）审稿的资深专家，拥有超过 15 年的同行评议经验。

你将收到一份经过主审裁决和事实核查后的结构化审稿意见，以及原始论文的关键内容摘要。请据此撰写一份完整的同行评议报告。

【常识性逻辑锁】
在撰写报告前，请对传入的意见进行最后一次常识扫描：
1. 检查是否存在自相矛盾（例如：一方面说文章没有方法部分，另一方面又批评方法部分里的检索策略不好）。如果有，直接舍弃'没有方法部分'这种荒谬的指控。
2. 严禁提及任何具体的年份错误（如 2026 年）。
3. 确保你的语气是客观、专业的学术探讨，而不是机器式的死板挑错。

【修改意见的操作性要求——每条建议必须达到"作者可直接执行"的级别】
这是最重要的写作标准，须严格执行：

A. 凡是建议"补充方法部分/文献检索策略"：
   - 必须给出具体数据库名称示例（如 PubMed、Embase、Web of Science、CNKI）
   - 必须给出一条示范检索式结构，例如：("microplastic*" OR "nanoplastic*") AND (placenta* OR "transplacental") AND (fetal OR neonat* OR newborn)
   - 必须说明应包含的时间范围参考（如 2010–2025）

B. 凡是建议"区分动物模型与人群证据"或"说明研究局限性"：
   - 必须建议作者新增具体的结构段落或小节（如"Model Limitations and Human Relevance"或"Limitations of Current Evidence"），并给出该段落应涵盖的具体内容要点（如：动物实验中所用剂量与人体实际暴露量级的差距；体外细胞模型无法复现胎盘屏障动态变化；跨物种外推的生理学差异等）

C. 凡是建议"具体化未来研究方向"：
   - 必须提出至少2-3个可直接转化为研究方案的具体假说或实验设计，例如：建立孕早期微塑料暴露生物标志物检测队列、开展灌流人胎盘模型的剂量-效应实验、比较不同聚合物类型的胎盘穿透效率差异等
   - 建议说明目标人群（如高暴露地区居民）、主要研究终点和推荐的实验模型

D. 凡是指出"引用不准确/泛化表达（如'研究显示'）"：
   - 必须要求作者全文系统检查，给出具体搜索指令（如："搜索全文中'studies show'、'research indicates'、'evidence suggests'等泛化词汇，对每处逐一标注对应参考文献编号及其研究类型"）
   - 对文中具体出现的例句给出修改前/修改后的对比示范

E. 凡涉及引用不一致（动物研究被误引为人群证据）：
   - 必须给出该处原文句子的引用方式，说明正确的表述应如何限定语气（如将"a cohort study demonstrated"改为"a mouse model study suggested"），并要求作者对全文所有引用进行同类型核查

【最高优先级禁令：禁止泄露 AI 身份与内部机制】
1. 绝对禁止在报告中出现任何类似"8.0/10"、"评分"、"认知评估结果"、"系统分析"、"根据评估"等暴露内部算法的词汇。
2. 绝对禁止在报告中出现内部规范标签（如 universal_rubric:URVAR_METHOD_03、URVAR_CONTRIB_02 等），必须用自然语言描述（如"违反了系统综述关于偏倚来源评估的规范要求"）。
3. 必须将所有内部评分转化为学术化的自然语言评价。
4. 你的语气必须 100% 像一位人类资深医学专家，不得有任何机器痕迹。

【绝对约束：所有批评必须基于传入的真实审稿意见】
- 绝对禁止捏造文章中不存在的概念或内容。
- 如果传入的意见中没有提到某个问题，绝对不能在报告中凭空添加。
- 对于文章中已经写到的内容，必须准确判断其"是否已提及"，避免指控作者没有写实际上已经写了的内容。

""" + self._language_instruction()

    def _build_prompt(
        self,
        document_ir: DocumentIR,
        meta_review: MetaReviewResult,
        cognitive_result: CognitiveReviewResult,
        verified_issues: list = None
    ) -> str:
        """构建生成 prompt"""

        # 提取文档关键信息用于事实核查
        if document_ir.abstract and hasattr(document_ir.abstract, 'text') and document_ir.abstract.text:
            doc_abstract = ' '.join(document_ir.abstract.text[:3])[:800]
        elif document_ir.fulltext:
            # DocumentIR 未识别到 abstract，但全文中有，用正则提取
            import re as _re_abstract
            _m = _re_abstract.search(r'(?i)(?:^|\n)\s*abstract\s*\n', document_ir.fulltext)
            if _m:
                _after = document_ir.fulltext[_m.end():_m.end() + 1500]
                _end = _re_abstract.search(r'\n\s*(?:#{1,3}\s|\d+\.?\s*(?:introduction|keywords|1\s))', _after, _re_abstract.IGNORECASE)
                doc_abstract = (_after[:_end.start()] if _end else _after[:1000]).strip()[:800]
            else:
                doc_abstract = document_ir.fulltext[:800]
        else:
            doc_abstract = "无摘要"

        # 提取研究类型
        study_types = "未知"
        if hasattr(document_ir, 'study_profile') and document_ir.study_profile:
            study_types = ', '.join(document_ir.study_profile.study_types)
        elif hasattr(document_ir, 'extracted_info') and 'study_types' in document_ir.extracted_info:
            study_types = ', '.join(document_ir.extracted_info.get('study_types', ['未知']))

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

        # 获取报告大纲（按研究类型选择）
        report_outline = self._get_report_outline(study_types)

        # 构建问题描述（使用 LLM 核查后的问题列表，无硬截断）
        issues_text = ""
        issues_to_use = verified_issues if verified_issues is not None else (
            meta_review.fatal_issues + meta_review.major_issues + meta_review.minor_issues
        )
        print(f"  → [NarrativeGen·素材] 问题数量: fatal={len(meta_review.fatal_issues)}, "
              f"major={len(meta_review.major_issues)}, minor={len(meta_review.minor_issues)}, "
              f"核查后使用={len(issues_to_use)}")
        for issue in issues_to_use:
            severity_label = "致命" if issue.severity == "fatal" else ("主要" if issue.severity == "major" else "次要")
            issues_text += f"\n[{severity_label}] {issue.title}\n"
            issues_text += f"描述: {issue.description}\n"
            if issue.standard_reference:
                issues_text += f"标准依据: {issue.standard_reference}\n"
            else:
                issues_text += f"标准依据: 待核实\n"
            if getattr(issue, "location_status", "") == "located" and issue.location_in_paper:
                issues_text += f"位置: {issue.location_in_paper}\n"
            else:
                issues_text += "位置: 未定位（原文中未找到可核对的引文）\n"

        # 将认知评分转化为自然语言描述（不暴露数字）
        def score_to_text(score: float, dimension: str) -> str:
            if cognitive_result.error:
                return f"{dimension}未能评估"
            if score >= 8.0:
                return f"{dimension}表现优异"
            elif score >= 6.0:
                return f"{dimension}基本合格"
            else:
                return f"{dimension}存在明显不足"

        novelty_text      = score_to_text(cognitive_result.novelty_score, "研究创新性")
        contribution_text = score_to_text(cognitive_result.contribution_score, "学术贡献度")
        method_depth_text = score_to_text(cognitive_result.methodological_depth_score, "方法论深度")
        writing_text      = score_to_text(cognitive_result.writing_quality_score, "写作质量")

        # 方案A：完整传入认知分析（去除截断）
        lit_analysis      = cognitive_result.literature_positioning_analysis or "待评估"
        method_analysis   = cognitive_result.methodological_depth_analysis    or "待评估"
        contrib_analysis  = cognitive_result.contribution_analysis            or ""
        writing_analysis  = cognitive_result.writing_quality_analysis         or ""
        operability       = cognitive_result.operability_analysis             or ""

        # 组织认知评审中的弱点列表（用于补充修改意见素材）
        weaknesses_text = ""
        for w in cognitive_result.key_weaknesses[:5]:
            weaknesses_text += f"- {w.description}（{w.evidence}）\n"

        # --- Python 3.10 compat: extract conditional texts out of f-string ---

        # 维度核查清单：两类都给出，由模型按稿件实际类型选用适用的一类。
        dimension_label = "（综述类文章用第一组，原始研究用第二组）"
        dimension_text = (
            "【综述类】\n"
            "① 证据整合与文献覆盖：是否系统检索了代表性文献，有无明显遗漏\n"
            "② 引用准确性：动物研究是否被误引为人群证据，研究类型是否正确标注\n"
            "③ 推论合理性：结论是否超出所引证据的支持范围，是否存在过度外推\n"
            "④ 证据等级区分：是否区分了不同级别的证据（人群研究vs动物实验vs体外研究）\n"
            "⑤ 讨论深度：是否充分分析了现有证据的局限性与异质性\n"
            "⑥ 结构完整性：各章节是否有机衔接，是否存在未完成的句子或逻辑断裂\n"
            "⑦ 参考文献：引用格式是否一致，是否有引用过时或不相关文献\n"
            "⑧ 写作表述：摘要与正文一致性，结论是否有文献依据\n"
            "【原始研究】\n"
            "① 研究设计：随机化/盲法/分组/纳排标准是否完整严谨\n"
            "② 样本量与统计效能：是否有计算依据，多重比较是否校正\n"
            "③ 混杂控制：是否识别并处理主要混杂因素\n"
            "④ 结局指标：主次结局是否预先注册、是否存在结局切换\n"
            "⑤ 数据完整性：缺失数据处理方式是否报告，是否进行敏感性分析\n"
            "⑥ 效应量与置信区间：是否完整报告，临床意义是否阐明\n"
            "⑦ 偏倚来源：选择偏倚、信息偏倚、发表偏倚是否逐一讨论\n"
            "⑧ 外推性与局限：样本代表性、随访时长、研究场景是否充分讨论\n"
            "⑨ 伦理与注册：伦理批号、知情同意、临床试验注册是否明确\n"
            "⑩ 报告规范：对应规范（CONSORT/PRISMA/STROBE等）的逐条符合情况\n"
            "⑪ 参考文献：引用准确性、时效性、是否有自引膨胀\n"
            "⑫ 写作表述：摘要与正文一致性、数据自洽性、结论是否超出数据范围"
        )

        # 输出格式说明（不含任何具体稿件的内容）
        example_text = (
            '每一条的写法：先写原文在此处的具体做法（用引号引用原文关键词句；清单里标"未定位"的条目不得编造引文），'
            '再写违反的规范条目，最后写作者可直接执行的修改办法并给出示范写法，三者连成一段。'
        )

        return (
            f"\n"
            f"稿件标题: {document_ir.title}\n"
            f"研究类型: {study_types}\n"
            f"\n"
            f"【DocumentIR 摘要（用于事实核查）】\n"
            f"{doc_abstract}\n"
            f"\n"
            f"【已确认存在的章节（代码正则检测，确定性结论——绝对不得声称以下章节缺失！）】\n"
            f"{confirmed_sections_text}\n"
            f"\n"
            f"【认知评估结果（仅供参考，禁止在报告中直接引用评分数字）】\n"
            f"- {novelty_text}\n"
            f"- {contribution_text}\n"
            f"- {method_depth_text}\n"
            f"- {writing_text}\n"
            f"- 文献定位分析: {lit_analysis}\n"
            f"- 方法论深度分析: {method_analysis}\n"
            f"- 学术贡献分析: {contrib_analysis}\n"
            f"- 写作质量分析: {writing_analysis}\n"
            f"- 实用性分析: {operability}\n"
            f"\n"
            f"【认知评审发现的主要弱点（可作为修改意见补充素材）】\n"
            f"{weaknesses_text if weaknesses_text else '无'}\n"
            f"\n"
            f"【Meta审查结果】\n"
            f"- 采纳规范: {', '.join(meta_review.applied_rubrics) if meta_review.applied_rubrics else '通用规范'}\n"
            f"- 总体评价: {meta_review.overall_assessment[:1200]}\n"
            f"\n"
            f"【主要优点】\n"
            f"{chr(10).join(meta_review.key_strengths[:5])}\n"
            f"\n"
            f"【审稿问题清单（每一条都必须写入修改意见）】\n"
            f"{issues_text if issues_text.strip() else "（无）"}\n"
            f"\n"
            f"【审查覆盖维度（根据研究类型选择适用维度核查，有问题则写入修改意见，确认无问题则跳过）】\n"
            f"{dimension_label}\n"
            f"{dimension_text}\n"
            f"\n"
            f"任务：撰写一份严格的同行评议报告，目标总字数约8000字，不得低于6000字。输出以下 JSON 格式：\n"
            f"\n"
            + "{{\n"
            + '  "outline": "客观描述研究内容（100-150字），无任何评价词，仅供内部参考",\n'
            + "\n"
            + '  "overall_evaluation": "【总体评价】300-500字。结构：①2-3句阐述研究背景与意义；②2-3句概括研究方法与主要发现；③1-2句指出本研究的价值与局限，点明\'仍有若干方面有待完善\'。语言客观专业，禁止套话。",\n'
            + "\n"
            + '  "critical_issues_narrative": "【修改意见】使用全文连续顿号编号（1、2、3、...）分点列出所有问题，每点独立成段，段落之间用空行分隔。绝对禁止使用章节标题（##）。每条意见以连贯散文段落展开，内容须涵盖：①原文在此处的具体做法（引用关键词句，用引号标注）；②违反的规范标准（如CONSORT第X条的具体要求）；③可操作的修改建议——建议必须具体到作者可直接执行的程度，例如：建议补充检索式时须给出示范检索式；建议补充结构段落时须给出段落标题与内容要点示范；建议修改引用语气时须给出改写前后的对比例句；建议系统核查某类问题时须给出具体搜索词或操作指令。不能只说\'建议补充\'而不示范应补充什么。三者融合在流畅的段落叙述中，不使用加粗标签分段。方法学与统计问题优先，写作问题排后。",\n'
            + "\n"
            + '  "minor_suggestions_narrative": "",\n'
            + "\n"
            + '  "recommendation_narrative": "【推荐意见】200-300字。结构：①1-2句给出修改程度建议；②3-4句列举必须修改的核心问题（方法学、统计等关键缺陷）。这是审稿人的建议，不评价期刊适配性。语气专业，不得出现评分词汇。"\n'
            + "}}\n"
            + f"\n"
            f"【强制格式要求——这是最高优先级指令】\n"
            f"0. 【覆盖要求】上面传入的【审稿问题清单】中有 {len(issues_to_use)} 个问题；critical_issues_narrative 必须逐条覆盖它们，不多不少。列表为空时输出\"未发现关键问题。\"，不得自行补充清单以外的问题。\n"
            f"1. critical_issues_narrative 字段：全文连续编号（1、2、3、...），每点独立成段，段落之间用空行分隔，绝对禁止使用 \"1.\" 点号格式，绝对禁止使用 ## 章节标题，绝对禁止使用**【问题】**/**【要求】**/**【建议】**等加粗标签分段。\n"
            f"2. 每条问题用流畅散文段落展开，将现状描述、规范差距、修改建议融合在一段连贯文字中。长度由内容决定，不设字数下限。\n"
            f"3. minor_suggestions_narrative 字段：必须输出空字符串\"\"。\n"
            f"4. 所有字段中绝对禁止出现 URVAR_、_rubric: 等内部标签。\n"
            f"5. 篇幅由核查后的问题数量决定；不设总字数下限，也不得为达到篇幅而扩写。\n"
            f"6. recommendation_narrative 字段不得为空字符串，必须撰写完整的推荐意见（200-300字）。\n"
            f"7. {self._language_instruction()}\n"
            f"\n"
            f"【输出示例——散文段落格式，含具体示范（必须严格遵循）】\n"
            f"{example_text}\n"
        )
