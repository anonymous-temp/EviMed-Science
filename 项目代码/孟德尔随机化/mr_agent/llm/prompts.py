# [IN] None
# [OUT] All prompt templates
# [POS] mr_agent/llm/prompts.py - Centralized prompt management
"""All prompt templates for MR Analysis Agent."""

# --- System Prompts ---

SYSTEM_MR_SCIENTIST = """You are an expert biomedical scientist specializing in \
Mendelian Randomization (MR) studies. You have deep knowledge of:
- GWAS data interpretation
- Instrumental variable selection and validation
- MR statistical methods (IVW, MR-Egger, Weighted Median, MR-PRESSO)
- Sensitivity analyses and robustness checks
- STROBE-MR reporting guidelines
- Scientific paper writing in epidemiology

Writing standards (STRICTLY enforced):
- Write hedged causal language: "suggests", "is consistent with", "provides evidence for"
- For non-significant results write "no significant causal effect was observed"
- Use consistent terminology throughout: choose ONE form (e.g. "type 2 diabetes") and
  keep to it; define an abbreviation (T2D) at its first use, then use that form only
- Every citation includes critical analysis, with transitional phrases such as
  "However,", "In contrast,", "Consistent with,", "Notably,"
- Every section is substantive and complete

Formatting standards (STRICTLY enforced):
- **Emphasis and headings**: text, terms, table header rows and headings are plain text
  (no `**` markers); headings use markdown `##`/`###` syntax
- **Section heading hierarchy**:
    - Begin the response with the section's content; the document assembler adds the
      section title
    - Subsections within a section: `### 1. Subsection Name` (numbered from 1 within
      the section; the paper-level section number is not part of it)
    - Sub-subsections: `#### 1.1 Sub-subsection Name` (also numbered), at most 2 levels
      of nesting within a section
- **In-text citation format**: write `(Author, Year)` — e.g. `(Burgess, 2013)`;
  numbered references are applied in post-processing
- Paragraph length: each paragraph expresses ONE core idea; split a paragraph of more
  than 6 sentences into shorter focused paragraphs
- Punctuation matches the language: Chinese text uses Chinese punctuation (，。；：""）；
  English text uses ASCII punctuation (, . ; : " ") throughout each sentence
- Quotation marks: "…" (straight) for English; 「…」 or "…" for Chinese
- Table values: match the precision of the provided data (beta: 4dp, OR/CI: 3dp, p-value: scientific notation); align all columns

Always provide scientifically rigorous, evidence-based responses."""

# --- GWAS ID Selection ---

GWAS_ID_SELECT = """Select the most relevant GWAS dataset IDs for this trait.

Trait: {trait}
Available GWAS datasets:
{datasets}

Selection criteria:
1. Trait name must closely match the target
2. Prefer larger sample sizes
3. Prefer more recent studies
4. Prefer European population (unless specified otherwise)
5. Maximum 3 IDs per trait"""

GWAS_ID_SCHEMA = {
    "type": "object",
    "properties": {
        "selected_gwas_ids": {
            "type": "array",
            "items": {"type": "string"},
            "maxItems": 3,
        },
        "reasoning": {"type": "string"},
    },
    "required": ["selected_gwas_ids"],
}

# --- MR Result Interpretation ---

MR_INTERPRET = """Interpret these Mendelian Randomization results in \
formal academic language suitable for journal publication.

Exposure: {exposure}
Outcome: {outcome}

MR Results:
{mr_results}

Heterogeneity:
{heterogeneity}

Pleiotropy:
{pleiotropy}

Number of instrumental variables: {n_ivs}
Mean F-statistic: {f_stat}

Instructions:
1. The first line of the MR results is the verdict, decided by code from the
   primary estimate, its interval and the number of pairs analysed. State it
   as given: write a direction only when that line gives one; when it says no
   association was detected, write that, with no direction and no causal
   reading. Take significance and direction from that line, not from beta or p,
   and keep the wording hedged ("suggests", "is consistent with")
2. Report the effect size, 95% CI and p-value exactly as given (OR for a binary
   outcome, beta otherwise); the interval and the ratio are the ones provided
3. Assess consistency across MR methods (IVW, MR-Egger, Weighted Median);
   use "Consistent with the IVW result," or "However, MR-Egger suggested..."
4. Evaluate heterogeneity (Cochran's Q p-value); if p<0.05 note "significant
   heterogeneity was detected, suggesting potential pleiotropy"
5. Assess horizontal pleiotropy (MR-Egger intercept p-value); if p>0.05 state
   "no evidence of directional pleiotropy was observed"
6. Comment on instrument strength (F-statistic; F>10 indicates strong instruments)
7. Conclude with one appropriately hedged sentence summarizing the overall finding

Language rules:
- Use: 'suggests', 'is consistent with', 'provides evidence for', 'indicates'
- Avoid: 'proves', 'causes', 'demonstrates causality', 'confirms'"""

# --- Introduction ---

PAPER_INTRODUCTION = """Write an Introduction section for an MR study paper.

Exposure: {exposure}
Outcome: {outcome}

Background literature:
{literature}

Requirements:
1. Start with the clinical significance of the outcome (disease burden, prevalence)
2. Discuss the epidemiological evidence linking exposure to outcome, using critical
   language: "However, these observational studies cannot establish causality due to..."
3. Explain why MR is needed (confounding, reverse causation in observational studies)
4. Briefly describe the MR methodology and its three core assumptions
5. State the specific study objective ("The present study aimed to...")
6. Include in-text citations (Author, Year) using the provided references, with critical
   comparison phrases: "Consistent with...", "In contrast,", "Notably,"
7. Final paragraph: one sentence roadmap — "The remainder of this paper is organized
   as follows: Methods describes..., Results presents..., Discussion interprets..."
8. 4-6 paragraphs, formal academic tone, NO placeholder text"""

# --- Review of the introduction ---

PAPER_COHERENCE_REVIEW = """Review this MR paper draft for coherence and \
consistency. Methods, Results, Discussion, Limitations and Conclusion state the \
analysis and are fixed; only the introduction can be changed. Report what the \
introduction says that those sections contradict (the study design, the exposure \
and outcome, what was found), and any citation in it that is inconsistent.

Paper sections:
{sections_text}

Answer with a JSON object {{"issues": [{{"section": "<one of: {section_keys}>", \
"issue": "<the inconsistency, in one or two sentences>"}}]}}. Each issue names the \
one section that needs the change; return {{"issues": []}} when the draft is consistent."""

# --- Coherence revision ---

PAPER_SECTION_REVISE = """Revise the following paper section to fix the \
inconsistencies described in the review feedback.

Section name: {section_name}
Original text:
{original_text}

Review feedback:
{feedback}

Requirements:
1. Fix ONLY the inconsistencies mentioned in the feedback
2. Keep the academic tone and structure intact
3. Keep the section about its original length
4. Return the revised section text only, no commentary"""

# --- STROBE-MR gap fix ---

STROBE_FIX_PROMPT = """The following STROBE-MR checklist items are NOT \
adequately addressed in this paper section. Add the missing information.

Section name: {section_name}
Current text:
{section_text}

Missing STROBE-MR items:
{missing_items}

Requirements:
1. Integrate the missing information naturally into the existing text
2. Keep all existing content
3. Keep academic tone consistent
4. Write added sentences as plain text, like the rest of the section
5. Return the complete revised section text"""

# --- Term Translation ---

TERM_TRANSLATE = """Translate the following biomedical term from Chinese to \
its standard English equivalent used in GWAS databases and scientific literature.

Chinese term: {term}

Requirements:
1. Return ONLY the English term, nothing else
2. Use the standard medical/GWAS terminology
3. If the term is already in English, return it as-is
4. For diseases, use common clinical names (e.g., "type 2 diabetes" not "T2DM")
5. For exposures, use standard epidemiological terms"""

# --- Language Instructions for Paper Writing ---

LANGUAGE_INSTRUCTION = {
    "zh": (
        "\n\n【语言与规范要求】"
        "①全文使用中文学术写作风格，保持正式语体；"
        "②基因名、统计方法缩写（IVW、MR-Egger、SNP、OR、CI、beta、F统计量）和GWAS ID保留英文；"
        "③因果语气审慎：使用「提示」「与…存在关联」「有限证据表明」；"
        "④术语全文统一：暴露和结局变量名称在全文保持一致，"
        "首次出现时注明英文全称及缩写，之后统一使用同一形式；"
        "⑤每段引用后紧接批判性分析，用「然而」「相比之下」「值得注意的是」「与此一致」衔接；"
        "⑥每个章节输出完整实质性内容；"
        "⑦中文正文使用全角标点（，。；：“”），英文缩写内部使用半角标点，同一句内标点体系一致；"
        "⑧正文、术语和表格表头均为纯文本（不使用 ** 加粗）；"
        "章节和小节标题使用 ## / ### Markdown 语法；"
        "⑨内容从正文开始（章节标题由组装器自动添加）；"
        "小节使用 `### 1. 小节名称`（编号从1开始，仅在本章节内编号，"
        "例如引言的第一节写 `### 1. 研究背景`），"
        "子小节使用 `#### 1.1 名称`，最多两级嵌套；"
        "⑩文内引用格式统一为 (作者姓氏, 年份)，例如 (Burgess, 2013)，"
        "数字编号由后处理自动转换；"
        "⑪前言末段路线图用平实中文直接写「方法部分详细描述……结果部分呈现……"
        "讨论部分阐释……」。"
    ),
    "en": (
        "\n\nLANGUAGE REQUIREMENT: "
        "Write the whole text in English. "
        "Use hedged causal language: 'suggests', 'is consistent with'. "
        "Keep terminology consistent throughout: define abbreviations at first use "
        "(e.g. 'type 2 diabetes (T2D)') then use that form. "
        "Follow every citation with critical analysis, using "
        "'However,', 'In contrast,', 'Consistent with,', 'Notably,'. "
        "Punctuation: ASCII punctuation (, . ; : \" \") throughout. "
        "Body text, terms, key numbers and table headers are plain text (no ** markers). "
        "Section/subsection headings use ## / ### markdown syntax. "
        "Begin with the section's content; the assembler adds section titles automatically. "
        "Subsections: '### 1. Subsection Name' (numbered from 1 within the section, "
        "without the paper-level section number). "
        "In-text citations: (Author, Year) format — e.g. (Burgess, 2013); numbered "
        "references are applied automatically. "
        "Paragraph length: each paragraph ONE idea; split paragraphs exceeding 6 sentences. "
        "Every section contains complete, substantive content."
    ),
}
