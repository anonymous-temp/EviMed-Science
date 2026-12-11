"""What every model call is told besides its task: the output language and how to word claims.

The engine's prompts are written in Chinese and ask for Chinese values. Both
rules below are appended to the system message at the one place every model call
passes through (``LLMService._request_kwargs``):

* the language rule (``outputLanguage``): the model writes every text value in
  that language while JSON keys, ids and quoted source text stay as they are;
* the evidence-wording rule: claims of novelty, priority, certainty and impact
  are worded as far as the retrieved evidence supports them, and numbers are
  quoted or left to the protocol.

Wording is the model's judgement; no code rewrites prose. What code can decide
(a value that occurs in no retrieved text) is a label on the result
(``evimed_runner.release_labels``), never a rewrite and never a refusal.

The report's fixed titles, cover lines and module names live in ``TITLES`` below:
one table per language, so ``en`` never shows a Chinese heading.
"""

from contextvars import ContextVar
from typing import Dict, List

_OUTPUT_LANGUAGE: ContextVar[str] = ContextVar("evimed_output_language", default="zh")

_RULES = {
    "en": (
        "Output language: write every text value and all report prose in English, "
        "whatever language the instructions above ask for. Keep JSON keys, identifiers "
        "(PMIDs, DOIs, module ids) and quoted source text exactly as they are."
    ),
}


_EVIDENCE_RULES = {
    "zh": (
        "措辞依据：新颖性、优先性、确定性和预期影响，只按已检索证据所能支持的程度表述；"
        "证据不足之处，写明还需要证明什么。每个数值、阈值和样本量，要么引自某条已检索文献并给出其标识（PMID/DOI），"
        "要么写明由研究方案另行确定。"
    ),
    "en": (
        "Wording: state claims of novelty, priority, certainty and expected impact only as far as the "
        "retrieved evidence supports them, and say what would have to be shown where it does not. Every "
        "number, threshold and sample size is quoted from a retrieved source with its identifier "
        "(PMID/DOI) or stated as to be determined by the protocol."
    ),
}

_ZH_MODULES = {
    "M1_PROBLEM_LANDSCAPE": "研究问题结构与领域全景",
    "M2_RESEARCH_ECOSYSTEM": "研究生态与知识结构",
    "M3_EVIDENCE_SYSTEM": "证据体系结构诊断",
    "M4_SCIENTIFIC_CONTRADICTION": "科学矛盾与知识断裂点",
    "M5_BREAKTHROUGH_OPPORTUNITY": "跨领域突破机会挖掘",
    "M6_RESEARCH_AGENDA": "研究议程与选题生成",
}

#: The report's fixed words, one table per language. Placeholders in braces are filled by the renderer.
TITLES: Dict[str, Dict[str, str]] = {
    "zh": {
        "report_title": "「{subject}」科研选题循证分析报告",
        "date_format": "%Y年%m月%d日",
        "cover_generated": "生成日期",
        "cover_scope": "分析范围",
        "cover_evidence": "证据基础",
        "cover_evidence_value": "系统检索并分析 **{count}** 篇相关文献（{first}-{last}），涵盖 {designs} 种研究设计类型",
        "cover_method": "分析方法",
        "cover_method_value": (
            "基于循证医学框架，通过PICO结构化检索、多维度证据评估、研究生态分析、科学矛盾识别、"
            "跨领域机会挖掘等6大分析模块，系统性评估该领域的研究现状与选题机会"
        ),
        "thin_evidence": (
            "⚠️ **证据基础薄弱**：本次仅有 {count} 篇文献同时涉及全部核心概念。"
            "以下分析与选题建议都只建立在这 {count} 篇文献上，只能作为探索起点，需在扩大检索后复核。"
        ),
        "retrieval_incomplete": (
            "⚠️ **检索不完整**：{parts}，重试后仍未取回。以下分析只基于已取回的文献，文献量与分布不代表该领域全貌。"
        ),
        "throttled": "PubMed 限流 {count}/{total} 个子查询",
        "failed": "PubMed 请求失败或超时 {count}/{total} 个子查询",
        "list_separator": "、",
        "colon": "：",
        "summary": "摘要",
        "methodology": "研究方法",
        "conclusion": "综合结论",
        "references": "参考文献",
        "no_references": "暂无参考文献。",
        "chart_index": "图表索引",
        "chart_figure": "图",
        "chart_col_label": "图号",
        "chart_col_title": "标题",
        "chart_col_type": "类型",
        "chart_col_chapter": "所属章节",
        "key_findings": "关键发现",
        "limitations_label": "研究局限性",
        "limitations": (
            "本报告由人工智能辅助生成，检索范围限于 EviMed 文献索引与 PubMed 公开数据，"
            "未涵盖灰色文献及会议摘要。当前年份（{year}年）数据仅统计至检索时间点，"
            "发文量可能低于全年实际数量。证据质量评估基于研究设计类型分类，未进行逐篇偏倚风险系统评价。"
            "本报告分析结论供科研选题参考，建议结合所在领域专家意见综合判断。"
        ),
        "values_to_check": "待核对数值",
        "label_value": "未见于已检索文献的数值",
        "label_malformed_pmid": "PMID 不是纯数字",
        "label_placeholder": "占位符",
        "label_score": "无校准依据的评分",
        "label_more": "另有 {count} 项见结果文件",
        "values_to_check_note": "以下数值出现在生成的正文中，但未见于已检索的文献标题或摘要，请对照原文或预注册方案核对：",
        **_ZH_MODULES,
    },
    "en": {
        "report_title": "Evidence-Based Research Topic Analysis: {subject}",
        "date_format": "%Y-%m-%d",
        "cover_generated": "Generated",
        "cover_scope": "Scope",
        "cover_evidence": "Evidence base",
        "cover_evidence_value": "{count} retrieved records analysed ({first}-{last}), covering {designs} study design types",
        "cover_method": "Method",
        "cover_method_value": (
            "Evidence-based framework: PICO-structured retrieval, multi-dimensional evidence appraisal, "
            "research-ecosystem analysis, contradiction identification and cross-field opportunity mining "
            "across six analysis modules, assessing the state of the field and topic opportunities"
        ),
        "thin_evidence": (
            "⚠️ **Thin evidence base**: only {count} records cover all core concepts. "
            "The analysis and topic suggestions below rest on these {count} records only; "
            "treat them as a starting point and re-check after widening the search."
        ),
        "retrieval_incomplete": (
            "⚠️ **Incomplete retrieval**: {parts}, not recovered after retries. "
            "The analysis below uses only the records retrieved; their number and distribution "
            "do not describe the whole field."
        ),
        "throttled": "PubMed throttled {count}/{total} sub-queries",
        "failed": "PubMed requests failed or timed out for {count}/{total} sub-queries",
        "list_separator": "; ",
        "colon": ": ",
        "summary": "Summary",
        "methodology": "Methods",
        "conclusion": "Overall Conclusion",
        "references": "References",
        "no_references": "No references.",
        "chart_index": "Figure Index",
        "chart_figure": "Fig. ",
        "chart_col_label": "Figure",
        "chart_col_title": "Title",
        "chart_col_type": "Type",
        "chart_col_chapter": "Chapter",
        "key_findings": "Key findings",
        "limitations_label": "Limitations",
        "limitations": (
            "This report was prepared with AI assistance from the EviMed literature index and public PubMed "
            "data; grey literature and conference abstracts are not covered. Data for the current year ({year}) "
            "run only to the time of the search, so counts may be below the full-year figure. Evidence quality is "
            "judged from study-design class, not from a study-by-study risk-of-bias appraisal. "
            "Treat the conclusions as input to topic selection and weigh them with expert opinion."
        ),
        "values_to_check": "Values to verify",
        "label_value": "Value found in no retrieved record",
        "label_malformed_pmid": "PMID that is not all digits",
        "label_placeholder": "Placeholder",
        "label_score": "Score with no calibration basis",
        "label_more": "{count} more are in the result file",
        "values_to_check_note": (
            "These values occur in the generated text but in no retrieved title or abstract; "
            "check them against the source or the registered protocol:"
        ),
        "M1_PROBLEM_LANDSCAPE": "Problem Structure and Field Landscape",
        "M2_RESEARCH_ECOSYSTEM": "Research Ecosystem and Knowledge Structure",
        "M3_EVIDENCE_SYSTEM": "Evidence System Diagnosis",
        "M4_SCIENTIFIC_CONTRADICTION": "Scientific Contradictions and Knowledge Gaps",
        "M5_BREAKTHROUGH_OPPORTUNITY": "Cross-Field Breakthrough Opportunities",
        "M6_RESEARCH_AGENDA": "Research Agenda and Topic Generation",
    },
}


def titles(language: str = None) -> Dict[str, str]:
    """The fixed words of the report in ``language`` (default: the run's output language)."""
    return TITLES[normalise_language(language) if language is not None else output_language()]


def normalise_language(value) -> str:
    """``en``/``en-US``/``English`` -> ``en``; anything else (or nothing) -> ``zh``."""
    return "en" if str(value or "").strip().lower().startswith("en") else "zh"


def set_output_language(value) -> str:
    language = normalise_language(value)
    _OUTPUT_LANGUAGE.set(language)
    return language


def output_language() -> str:
    return _OUTPUT_LANGUAGE.get()


def apply_generation_rules(messages: List[Dict[str, str]]) -> List[Dict[str, str]]:
    """The messages with the evidence-wording rule (and, for ``en``, the language rule) added to the system message (a copy)."""
    language = output_language()
    rule = "\n\n".join(part for part in (_EVIDENCE_RULES[language], _RULES.get(language)) if part)
    result = [dict(message) for message in messages]
    for message in result:
        if message.get("role") == "system":
            message["content"] = f"{message.get('content', '')}\n\n{rule}"
            return result
    return [{"role": "system", "content": rule}, *result]
