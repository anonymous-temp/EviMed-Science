"""The report paragraphs that code assembles from structured module output, one table per language.

``config.language.TITLES`` holds the report's short fixed words (titles, cover lines, labels). The
paragraphs here are longer: the Methods chapter, and the summary and conclusion paragraphs that are
built from validated module data instead of being written by the model (so a speculative opportunity
can never be turned into an established finding). Under ``outputLanguage: "en"`` they are English,
with the same structure and the same placeholders as the Chinese text.
"""

from typing import Dict

from config.language import output_language

PROSE: Dict[str, Dict[str, str]] = {
    "zh": {
        "joiner": "；",
        "list_sep": "、",
        "design_item": "{name}{count}篇",
        "design_none": "未分类",
        "unnamed_opportunity": "未命名机会",
        "sum_p1": (
            "本报告围绕「{query}」对{total}篇筛选文献进行探索性循证分析。"
            "它用于识别可验证的研究缺口，不是覆盖全部文献的系统综述或临床结论。"
        ),
        "sum_p2": (
            "样本中的研究设计分布为：{designs}；系统计算的临床研究占比为"
            "{ratio}。所有比例只描述本次筛选样本，不外推为领域总体发文结构。"
        ),
        "sum_p3": "在当前样本中识别的待核验科学矛盾包括：{items}。这些条目是后续研究的问题清单，不代表已证实的因果关系。",
        "sum_p3_none": "未产生可发布矛盾",
        "sum_p4": "通过证据绑定后保留的突破机会为：{items}。间接或推测性机会需经独立检索和预实验确认。",
        "sum_p4_none": "无；未获得可核对PMID的候选不予发布",
        "sum_p5": "对应的研究议程包括：{items}。每个选题的来源机会、支持层级和PMID必须在详细章节中可追溯。",
        "sum_p5_none": "无通过证据映射的可发布选题",
        "opportunity_item": "{title}（{support}；PMID {pmids}）",
        "topic_item": "{title}（来源{source}）",
        "concl_contradiction_none": "未有同时绑定冲突双方PMID的候选矛盾通过发布门禁",
        "concl_opportunity_none": "无通过PMID绑定的候选机会",
        "concl_topic_none": "无通过机会映射的研究选题",
        "concl": (
            "本次围绕「{query}」筛选{total}条证据记录，"
            "时间范围为{first}—{last}年，"
            "系统分类的临床研究占比为{ratio}。"
            "这些统计仅描述本次检索和相关性判断后的样本，不代表领域全部发文或完成了系统综述。"
            "待复核证据冲突为：{contradictions}。\n\n"
            "通过真实PMID绑定保留的研究机会为：{opportunities}。"
            "对应的规划性选题为：{topics}。"
            "direct只表示文献标题或摘要直接覆盖核心方法概念，indirect表示仅支持相邻方法，"
            "speculative表示存在证据摘要未覆盖的关键构件。所有假说、样本量、终点、期刊和时间表都是待专家、先导数据、"
            "可用资源与伦理条件共同校准的研究规划，不是已证实的临床结论。"
        ),
        "pico_P": "P（研究人群/疾病）",
        "pico_I": "I（干预/暴露）",
        "pico_C": "C（对照）",
        "pico_O": "O（结局）",
        "and": "·AND·",
        "strategy_3": (
            "生成多个不同精度层级的并行子查询，涵盖精准组合检索（{all}）、"
            "核心双词检索（{first}·AND·{second}）、MeSH 主题词检索，"
            "以及针对各要素的宽泛单词检索"
        ),
        "strategy_2": (
            "生成多个不同精度层级的并行子查询，涵盖双词组合检索（{first}·AND·{second}）、"
            "MeSH 主题词检索，以及针对各要素的宽泛单词检索"
        ),
        "strategy_1": (
            "围绕{element}展开检索，涵盖 MeSH 标准主题词、同义词扩展及自由词检索，"
            "生成多个精度层级的并行子查询"
        ),
        "strategy_core": "核心主题词",
        "method": """### 1.1 检索策略

本报告并行使用 EviMed 内部文献索引与 PubMed 标准元数据，围绕研究主题「{query}」开展结构化文献检索。检索采用大语言模型（LLM）驱动的 PICO 框架（Population、Intervention、Comparison、Outcome）自动提取核心实体，结合 MeSH 标准主题词与自由词同义词扩展，{strategy}。各子查询独立执行，时间范围限定为近5年（{year_range}），每条子查询最多获取 **300 篇**文献；多源结果按 PMID、DOI 或规范化题名去重。最终纳入分析的文献共 **{count} 篇**，涵盖{designs}，共 {design_count} 种研究设计类型。

> ⚠️ **检索范围说明**：本报告基于上述筛选后的 {count} 篇文献生成，属于对该领域的抽样分析，**并非覆盖全部相关文献的系统综述**。报告中各类统计图表（发文趋势、研究设计分布、热点分布等）所呈现的数值与比例，均以本次检索所得文献为计算基准，可能低于该领域实际总发文量。读者在引用具体数字时，应结合其他来源数据综合判断。

### 1.2 纳入与排除标准

**纳入标准**：

- 与研究主题直接相关，可从标题/摘要中提取有效科学信息的同行评审文献
- 发表时间限定为近5年（{year_range}），具备可追溯 PMID 或 DOI 且摘要完整
- 覆盖所有相关研究设计类型（含基础研究、临床研究、综述等）

**排除标准**：

- 摘要缺失或信息极度不完整，无法判断研究内容的文献
- 经相关性评估后与研究主题无实质关联的文献（排除的文献逐篇列在结果文件中）
- 重复发表（同一 PMID 多次出现时保留首次命中的记录）
- 当年度（{year}年）尚未完整收录，发文量可能低于全年实际数量

**说明**：本次检索未设置语言限制，但 PubMed 收录文献以英文为主，中文文献覆盖有限；未检索灰色文献、预印本平台（如 bioRxiv）及会议摘要。

### 1.3 分析框架

本报告采用六维度循证分析框架，从多角度系统评估领域研究现状与选题机会：

| 章节 | 分析维度 | 核心目标 |
|------|----------|----------|
| 第2章 | 研究问题结构与领域全景 | 识别科学张力，构建研究问题空间树 |
| 第3章 | 研究生态与知识结构 | 分析发文趋势、热点分布与知识网络 |
| 第4章 | 证据体系结构诊断 | 评估证据金字塔分布与方法学格局 |
| 第5章 | 科学矛盾与知识断裂点 | 定位领域内核心矛盾与争议焦点 |
| 第6章 | 跨领域突破机会挖掘 | 发现跨学科融合与技术迁移机会 |
| 第7章 | 研究议程与选题生成 | 产出优先级排序的具体研究方向 |

### 1.4 计算方法

发文量、研究设计分布与证据数量由结构化记录计算。第5章的科学矛盾强度是基于本次证据集的描述性模型判断，用于组织讨论，不是测量效应、概率或跨项目可比的量表。

#### 1.4.1 科学矛盾强度评分（intensity，第5章）

LLM 对每组科学矛盾依据以下分级标准赋予 0–1 分值，该得分决定了**第5章科学矛盾强度图**中各矛盾的横条长度与颜色深浅：

| 分值区间 | 等级 | 判定依据 |
|---------|------|---------|
| 0.8 – 1.0 | 强烈冲突 | 大量直接对照证据互相矛盾，临床影响显著，且两方均有高质量文献支撑 |
| 0.5 – 0.8 | 明确冲突 | 存在明确证据冲突，但结论存在解释空间（如研究人群或方法差异可部分解释分歧） |
| 0.2 – 0.5 | 间接冲突 | 证据量有限或冲突为间接推断，尚无直接对照研究 |
| 0.0 – 0.2 | 弱冲突 | 仅理论层面的张力，缺乏实证支撑 |

#### 1.4.2 第6–7章的定性排序

突破机会与研究选题按证据支持层级、最近既有工作、可证伪性、所需数据、资源限制与未解决风险分别说明。报告不把模型判断转写为0–1分值，也不把相对排序表述为成功概率。读者可据这些可核对条件调整优先顺序。

---
""",
    },
    "en": {
        "joiner": "; ",
        "list_sep": ", ",
        "design_item": "{name} {count}",
        "design_none": "unclassified",
        "unnamed_opportunity": "Untitled opportunity",
        "sum_p1": (
            "This report is an exploratory evidence analysis of {total} selected records on \"{query}\". "
            "It identifies research gaps that can be tested; it is not a systematic review of all the "
            "literature and not a clinical conclusion."
        ),
        "sum_p2": (
            "Study designs in the sample: {designs}. The computed share of clinical studies is "
            "{ratio}. All proportions describe this selected sample only and are not extrapolated to "
            "the publication structure of the whole field."
        ),
        "sum_p3": (
            "Scientific contradictions identified in this sample, still to be verified: {items}. "
            "These items are a list of questions for further work, not established causal relations."
        ),
        "sum_p3_none": "none could be published",
        "sum_p4": (
            "Breakthrough opportunities kept after evidence binding: {items}. Indirect or speculative "
            "opportunities need independent searches and pilot work to be confirmed."
        ),
        "sum_p4_none": "none; candidates without a checkable PMID are not published",
        "sum_p5": (
            "The corresponding research agenda: {items}. The source opportunity, support level and PMIDs "
            "of every topic must be traceable in the detailed chapters."
        ),
        "sum_p5_none": "no topic could be published through the evidence mapping",
        "opportunity_item": "{title} ({support}; PMID {pmids})",
        "topic_item": "{title} (from {source})",
        "concl_contradiction_none": "no candidate contradiction bound to PMIDs on both sides was kept",
        "concl_opportunity_none": "no candidate opportunity bound to PMIDs",
        "concl_topic_none": "no topic mapped to an opportunity",
        "concl": (
            "This analysis selected {total} evidence records on \"{query}\", "
            "spanning {first}–{last}; "
            "the computed share of clinical studies is {ratio}. "
            "These statistics describe only the sample after this search and the relevance judgement; they do "
            "not represent all publications in the field or a completed systematic review. "
            "Evidence conflicts to re-check: {contradictions}.\n\n"
            "Research opportunities kept through real PMID binding: {opportunities}. "
            "Corresponding planned topics: {topics}. "
            "\"direct\" means the title or abstract covers the core method concept directly, \"indirect\" that only an "
            "adjacent method is supported, and \"speculative\" that a key component is not covered by the evidence "
            "abstracts. All hypotheses, sample sizes, endpoints, journals and timelines are research plans to be "
            "calibrated with experts, pilot data, available resources and ethics conditions; they are not "
            "established clinical conclusions."
        ),
        "pico_P": "P (population/disease)",
        "pico_I": "I (intervention/exposure)",
        "pico_C": "C (comparison)",
        "pico_O": "O (outcome)",
        "and": " AND ",
        "strategy_3": (
            "several parallel sub-queries of different precision were generated: the full combination ({all}), "
            "the core pair ({first} AND {second}), MeSH heading queries and broad single-element queries"
        ),
        "strategy_2": (
            "several parallel sub-queries of different precision were generated: the pair ({first} AND {second}), "
            "MeSH heading queries and broad single-element queries"
        ),
        "strategy_1": (
            "the search is built around {element}, with MeSH headings, synonym expansion and free-text terms, "
            "as several parallel sub-queries of different precision"
        ),
        "strategy_core": "the core topic terms",
        "method": """### 1.1 Search strategy

This report uses the EviMed literature index and standard PubMed metadata in parallel to search the literature on "{query}" in a structured way. A large language model extracts the core entities with the PICO framework (Population, Intervention, Comparison, Outcome); combined with MeSH headings and free-text synonym expansion, {strategy}. Each sub-query runs independently over the last five years ({year_range}) and retrieves at most **300 records**; results from the sources are de-duplicated by PMID, DOI or normalised title. **{count} records** entered the analysis, covering {designs}, {design_count} study design types in all.

> ⚠️ **Scope of the search**: this report rests on the {count} selected records above. It is a sample of the field and **not a systematic review of all relevant literature**. Every figure and proportion in the charts (publication trend, design distribution, hotspot distribution and so on) is computed on the records of this search and may be lower than the field's real publication volume. Combine other sources when quoting a number.

### 1.2 Inclusion and exclusion

**Included**:

- peer-reviewed records directly related to the topic, from whose title or abstract usable scientific information can be taken
- published in the last five years ({year_range}), with a traceable PMID or DOI and a complete abstract
- every relevant study design (basic research, clinical studies, reviews and so on)

**Excluded**:

- records with no abstract or one too incomplete to tell what the study did
- records the relevance judgement found unrelated to the topic (each excluded record is listed in the result file)
- duplicates (when a PMID occurs more than once, the first hit is kept)
- the current year ({year}) is not fully indexed, so its counts may be below the full-year figure

**Note**: no language limit was set, but PubMed indexes mainly English-language literature, so Chinese-language coverage is limited; grey literature, preprint servers (such as bioRxiv) and conference abstracts were not searched.

### 1.3 Analysis framework

The report uses a six-dimension evidence framework to assess the state of the field and topic opportunities from several angles:

| Chapter | Dimension | Aim |
|------|----------|----------|
| 2 | Problem structure and field landscape | Identify scientific tensions and build the problem-space tree |
| 3 | Research ecosystem and knowledge structure | Analyse publication trend, hotspot distribution and the knowledge network |
| 4 | Evidence system diagnosis | Assess the evidence pyramid and the methodological pattern |
| 5 | Scientific contradictions and knowledge gaps | Locate the field's core contradictions and points of dispute |
| 6 | Cross-field breakthrough opportunities | Find interdisciplinary and technology-transfer opportunities |
| 7 | Research agenda and topic generation | Produce prioritised, concrete research directions |

### 1.4 Calculation

Publication counts, design distribution and evidence counts are computed from structured records. The contradiction intensity in chapter 5 is a descriptive model judgement on this evidence set, used to organise the discussion; it is not a measured effect, a probability or a scale comparable across projects.

#### 1.4.1 Contradiction intensity (intensity, chapter 5)

The language model gives each contradiction a 0–1 value by the grading below; the value sets the bar length and shade of each contradiction in the **chapter 5 contradiction intensity chart**:

| Range | Level | Basis |
|---------|------|---------|
| 0.8 – 1.0 | Strong conflict | Much direct comparative evidence contradicts itself, with a marked clinical impact, and both sides have high-quality literature |
| 0.5 – 0.8 | Clear conflict | A clear evidence conflict, but the conclusion leaves room for interpretation (for example population or method differences explain part of the disagreement) |
| 0.2 – 0.5 | Indirect conflict | Limited evidence, or the conflict is inferred indirectly and no head-to-head study exists |
| 0.0 – 0.2 | Weak conflict | A tension at the theoretical level only, with no empirical support |

#### 1.4.2 Qualitative ordering in chapters 6–7

Breakthrough opportunities and research topics are each described by evidence support level, nearest existing work, falsifiability, data needed, resource limits and unresolved risks. The report does not turn model judgements into 0–1 values and does not present a relative order as a probability of success. Readers can adjust the order by these checkable conditions.

---
""",
    },
}


def prose() -> Dict[str, str]:
    """The assembled paragraphs in the run's output language."""
    return PROSE[output_language()]
