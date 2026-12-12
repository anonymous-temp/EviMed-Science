"""Publication layout polish: paragraph rhythm, figure headings, abstract labels."""
from __future__ import annotations

import re


class PublicationPolishMixin:
    """Publication layout polish: paragraph rhythm, figure headings, abstract labels."""

    @staticmethod
    def _adapt_continuous_outcome_language(manuscript: str, *, outcome: str) -> str:
        """Use continuous-outcome interpretation terms before final manuscript cleanup."""
        replacements = {
            "event-count endpoint": "continuous endpoint",
            "event-count outcomes": "continuous outcomes",
            "event counts where available": "measurement context where available",
            "event counts": "variance information",
            "event information": "variance information",
            "Aggregate events": "Study-level continuous-outcome estimates",
            "aggregate events": "study-level continuous-outcome estimates",
            "absolute risk difference and number needed to treat": "mean difference in measurement units and clinically meaningful difference",
            "number needed to treat": "clinically meaningful difference",
            "absolute risk": "baseline value",
            "baseline risk": "baseline value",
            "prevented events": "clinically meaningful improvements",
            "risk spectrum": "baseline-value spectrum",
            "event risk": "baseline value",
            f"risk of {outcome}": f"level of {outcome}",
            f"Risk of {outcome}": f"Level of {outcome}",
            "事件型结局": "连续型结局",
            "二分类或连续型结局": "连续型结局",
            "二分类或事件型结局": "连续型结局",
            "事件数": "样本量和方差信息",
            "事件判定": "测量方法",
            "绝对风险差": "原始量表上的均值差",
            "需要治疗人数": "临床意义阈值",
            "基线风险": "基线值",
            "风险谱": "基线值谱",
            "事件风险": "基线值",
            "风险降低相关": "均值改善相关",
            f"降低{outcome}风险": f"改善{outcome}",
            f"{outcome}风险": f"{outcome}水平",
            "效应量尺度": "测量尺度",
            "绝对获益": "临床获益",
        }
        for old, new in replacements.items():
            manuscript = manuscript.replace(old, new)
        return manuscript

    @staticmethod
    def _polish_publication_body_language(manuscript: str, *, template_vocabulary: bool = False) -> str:
        """Layout polish of the main text: figure headings, paragraph rhythm, doubled full stops.

        No word the writer chose is replaced and no paragraph is dropped.
        ``template_vocabulary=True`` is for manuscripts the code itself wrote
        (the fact-locked fallback report): it renames the internal terms of the
        code's own templates (the table below) in the main text. Model-written
        or user-written text never goes through that table.
        """
        marker = "## Supplementary Materials"
        main, sep, supplement = manuscript.partition(marker)
        if not sep:
            marker = "## 补充材料"
            main, sep, supplement = manuscript.partition(marker)
        if template_vocabulary:
            replacements = {
                "automated systematic review platform": "prespecified systematic review process",
                "automated systematic-review platform": "prespecified systematic review process",
                "automated systematic review protocol": "prespecified systematic review protocol",
                "automated review protocol": "prespecified review protocol",
                "automated review workflow": "prespecified review protocol",
                "automated deduplication step": "deduplication step",
                "automated deduplication": "deduplication",
                "automated quote extraction": "source-text verification",
                "automated eligibility process": "prespecified eligibility process",
                "automated process": "prespecified process",
                "automated procedures": "prespecified procedures",
                "source-adjudicated material": "registry and supplementary source material",
                "source-adjudicated review": "systematic review and meta-analysis",
                "source-adjudicated systematic review": "systematic review and meta-analysis",
                "source-adjudicated rows": "supplementary registry rows",
                "source-linked outcome data": "Outcome data",
                "Source-linked outcome data": "Outcome data",
                "source-linked systematic review and meta-analysis": "systematic review and meta-analysis",
                "Source-linked systematic review and meta-analysis": "Systematic review and meta-analysis",
                "source-linked meta-analysis": "systematic review and meta-analysis",
                "Source-linked meta-analysis": "Systematic review and meta-analysis",
                "source-linked primary rows": "selected primary rows",
                "source-linked selected rows": "selected primary rows",
                "source-linked extraction": "structured extraction",
                "source-linked": "selected",
                "source-audit appendix": "supplementary source table",
                "source-audit records": "extraction records",
                "source-audit table": "selected-row table",
                "source-audit": "supplementary source",
                "source-review records": "review records",
                "Source-review records": "Review records",
                "source-review": "review",
                "source-verified primary rows": "verified primary analysis data",
                "source-verified selected rows": "verified primary analysis data",
                "source-verified trial rows": "verified trial data",
                "source-verified extraction": "structured extraction",
                "source-verified 28-day mortality rows": "verified 28-day mortality data",
                "source-verified": "verified",
                "selected primary-effect rows": "primary-effect estimates",
                "selected primary rows": "primary analysis data",
                "Selected primary rows": "Primary analysis data",
                "selected primary row": "primary analysis record",
                "primary rows": "primary analysis data",
                "Primary rows": "Primary analysis data",
                "source support": "source documentation",
                "source recovery": "source retrieval",
                "Source recovery": "Source retrieval",
                "evidence audit": "supplementary evidence documentation",
                "prespecified workflow": "prespecified protocol",
                "systematic-review workflow": "systematic-review protocol",
                "review workflow": "review protocol",
                "deterministic effect-size calculation": "prespecified effect-size calculation",
                "figure generation": "figure preparation",
                "source quotes": "source excerpts",
                "source quote": "source excerpt",
                "fact-locked writer": "structured synthesis approach",
                "fact-locked manuscript": "structured manuscript",
                "fact-locked": "structured",
                "trust chain": "evidence trail",
                "### Evidence-readiness status": "### Evidence qualification",
                "### Evidence-Readiness Status": "### Evidence qualification",
                "evidence-readiness assessment": "evidence qualification",
                "Evidence-readiness assessment": "Evidence qualification",
                "evidence-readiness audit": "evidence qualification",
                "Evidence-readiness audit": "Evidence qualification",
                "evidence-readiness status": "evidence qualification status",
                "Evidence-readiness status": "Evidence qualification status",
                "structured data files": "source tables",
                "Structured data files": "Source tables",
                "internally consistent manuscript tables and figures": "consistent manuscript tables and figures",
                "internally consistent": "reproducible from the selected data",
                "documentationed": "documented",
                "事实锁定写作": "结构化证据合成",
                "事实锁定稿件": "结构化证据合成稿件",
                "事实锁定": "结构化证据合成",
                "结构化分析数据": "预设分析数据",
                "结构化数据文件": "预设分析资料",
                "结构化证据表": "证据更新资料",
                "结构化覆盖文件": "复核后的提取数据",
                "本稿通过事实表回填这些字段，以减少跨章节不一致": "本稿在各章节统一报告研究数量、参与者总数和置信区间，以减少跨章节不一致",
                "重新生成效应量文件、Meta分析结果、GRADE摘要、参考对照报告和稿件正文": "同步更新效应量、Meta分析结果、GRADE摘要、外部对照资料和稿件正文",
                "若用户在提取复核界面修改某个数值": "若复核过程中修订某个数值",
                "只改正文而没有改分析数据": "正文与分析数据不一致",
                "从修正后的数据重新生成": "根据复核后的数据同步更新",
                "重新生成效应量和稿件": "同步更新效应量和报告",
                "全文都应随数据重新生成": "全文应随数据修订同步更新",
                "数据重新生成": "数据更新",
                "事实表": "预设结果摘要",
                "同一套事实": "一致的研究数量、效应估计和证据评级",
                "同一分析数据集": "一致的分析资料",
                "摘要、结果表和图形使用一致的研究数量、效应估计和证据评级": "摘要、结果表和图形保持一致",
                "这种写法的核心价值是可审计性": "这种呈现方式的价值在于证据链清晰",
                "可审计性": "证据链清晰度",
                "可核查性": "透明性",
                "证据链是否封闭": "证据依据是否完整",
                "证据链清晰度": "证据依据透明度",
                "证据链清晰": "证据依据清晰",
                "证据链": "证据依据",
                "审稿意见能定位至具体数据行，而非泛泛要求核对结果": "审稿和复核可围绕具体研究、结局定义和效应量展开",
                "审稿意见能定位至具体数据行": "审稿和复核可围绕具体研究和结局定义展开",
                "具体数据行": "具体研究和结局定义",
                "选定主要行": "主要分析数据",
                "提取复核界面": "提取复核过程",
                "写作模块": "结果报告",
                "参考对照报告": "外部对照资料",
                "具体门控环节": "检索、筛选、提取或合成环节",
                "逐节生成": "分段起草",
                "可投稿文本": "正文",
                "人工修正": "复核修订",
                "来源核验字段": "来源记录",
                "来源行": "来源记录",
                "提取行": "提取记录",
                "选定行": "选定记录",
                "来源摘录": "原始报告摘录",
                "来源附录": "补充材料",
                "来源审计": "来源核查",
            }
            for old, new in replacements.items():
                main = main.replace(old, new)
        main = PublicationPolishMixin._enforce_publication_paragraph_rhythm(main)
        main = PublicationPolishMixin._normalize_figure_heading_spacing(main)
        main = re.sub(r"(?<!\.)\.\.(?=\s|$)", ".", main)
        if sep:
            return main + sep + PublicationPolishMixin._normalize_figure_heading_spacing(supplement)
        return main

    @staticmethod
    def _normalize_figure_heading_spacing(text: str) -> str:
        """Ensure markdown figure headings and images render on separate lines."""
        raw = str(text or "")
        raw = re.sub(r"(^(?:#{2,4})\s+(?:Figure|图)\s*\d+[^\n]*?)(!\[)", r"\1\n\n\2", raw, flags=re.M)
        raw = re.sub(r"(^##\s+(?:Figures|图表|图)\s*)(!\[)", r"\1\n\n\2", raw, flags=re.M)
        raw = re.sub(
            r"([^\n])(?=##\s+(?:Declarations|References|Figure Legends|Supplementary Materials|Tables|"
            r"声明|参考文献|图注|补充材料|表格)\b)",
            r"\1\n\n",
            raw,
        )
        raw = re.sub(r"(##[ \t]+[^\n#]+?)[ \t]+(?=#{2,6}[ \t]+)", r"\1\n\n", raw)
        raw = re.sub(r"(\*Figure\s+\d+\.[^*\n]*\*)(!\[)", r"\1\n\n\2", raw)
        raw = re.sub(r"(\*图\s*\d+[^*\n]*\*)(!\[)", r"\1\n\n\2", raw)
        return raw

    @staticmethod
    def _normalize_sentence_boundary_spacing(text: str) -> str:
        """Repair missing spaces after sentence-final question/exclamation marks."""
        raw = str(text or "")
        return re.sub(r"([?!])(?=[A-Z][a-z])", r"\1 ", raw)

    def _normalize_structured_abstract_spacing(self, text: str) -> str:
        """Keep structured abstract labels on separate lines after LLM editing."""
        raw = str(text or "")
        labels = (
            "Importance",
            "Objective",
            "Data sources",
            "Study selection",
            "Data extraction and synthesis",
            "Main outcome and measures",
            "Results",
            "Conclusions and relevance",
            "重要性",
            "目的",
            "资料来源",
            "研究选择",
            "数据提取与合成",
            "主要结局和指标",
            "结果",
            "结论和意义",
        )
        label_pattern = "|".join(re.escape(label) for label in labels)
        for heading in ("Abstract", "摘要"):
            body = self._h2_section_body(raw, heading)
            if not body.strip():
                continue
            repaired = re.sub(
                rf"[ \t]+(\*\*(?:{label_pattern})[：:]\*\*)",
                r"\n\1",
                body,
            )
            repaired = re.sub(r"\n{3,}", "\n\n", repaired).strip()
            if repaired != body.strip():
                raw = self._replace_h2_section_body(raw, heading, repaired)
        return raw

    @staticmethod
    def _outcome_lead_phrase(outcome: str) -> str:
        raw = str(outcome or "").strip()
        if re.match(r"(?i)^composite\s+of\b", raw):
            return "the " + raw[:1].lower() + raw[1:]
        return raw

    @staticmethod
    def _repair_markdown_image_syntax(text: str) -> str:
        """Repair image markdown that generic prose cleanup may have spaced apart."""
        raw = str(text or "")
        raw = re.sub(r"!\s+\[", "![", raw)

        def fix_image_link(match: re.Match[str]) -> str:
            alt = match.group(1).strip()
            target = re.sub(r"\s+", "", match.group(2).strip())
            return f"![{alt}]({target})"

        raw = re.sub(r"!\[([^\]]+)\]\(([^)]*)\)", fix_image_link, raw)
        raw = re.sub(r"(\*Figure\s+\d+\.[^*\n]*\*)\s*(?=!\[)", r"\1\n\n", raw)
        raw = re.sub(r"(\*图\s*\d+[^*\n]*\*)\s*(?=!\[)", r"\1\n\n", raw)
        raw = re.sub(r"(^##\s+(?:Figures|图表|图)\s*)(?=!\[)", r"\1\n\n", raw, flags=re.M)
        return PublicationPolishMixin._normalize_figure_heading_spacing(raw)

    @staticmethod
    def _enforce_publication_paragraph_rhythm(text: str, *, max_sentences: int = 6) -> str:
        """Split prose paragraphs into readable chunks of at most six sentences."""
        blocks = re.split(r"(\n\s*\n+)", str(text or ""))
        output: list[str] = []
        for index in range(0, len(blocks), 2):
            paragraph = blocks[index]
            sep = blocks[index + 1] if index + 1 < len(blocks) else ""
            stripped = paragraph.strip()
            if not stripped or stripped.startswith(("#", "|", "![", "- ", "* ", "```")):
                output.extend([paragraph, sep])
                continue
            sentences = PublicationPolishMixin._split_publication_sentences(paragraph)
            if len(sentences) <= max_sentences:
                output.extend([paragraph, sep])
                continue
            chunks = [
                " ".join(sentence.strip() for sentence in sentences[i:i + max_sentences]).strip()
                for i in range(0, len(sentences), max_sentences)
            ]
            output.extend(["\n\n".join(chunk for chunk in chunks if chunk), sep])
        return re.sub(r"\n{3,}", "\n\n", "".join(output))

    @staticmethod
    def _split_publication_sentences(paragraph: str) -> list[str]:
        text = re.sub(r"\s+", " ", str(paragraph or "")).strip()
        if not text:
            return []
        # Keep citation clusters with the sentence that precedes them.
        parts = re.split(
            r"(?<=[。！？])\s*(?=[A-Z0-9\u4e00-\u9fff])|(?<=[.!?])\s+(?=[A-Z0-9\u4e00-\u9fff])",
            text,
        )
        return [part.strip() for part in parts if part.strip()]
