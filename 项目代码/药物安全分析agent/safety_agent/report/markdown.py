"""Markdown report renderer.

Structure (aligned with the approved rewrite plan):
    概览 -> 输入归一 -> 病例概览(人口学/结局/国别/合并用药/适应症)
    -> 信号分析(信号表) -> 重点 ADR 解读 -> 说明书对照 -> 循证证据
    -> 局限性声明 -> 数据来源与可追溯 URL 附录

Rendering rules:
- every number is taken verbatim from AnalysisResult (openFDA + signals
  layers); the renderer never recomputes anything;
- the markdown table and the CSV export are built from the same SignalRow
  list: the table shows each row's display strings (SignalRow.display, the
  convention in safety_agent.number_display), the CSV carries the raw values
  at full precision and the same display strings in its *_display columns,
  so the two can never disagree;
- when the run degraded (no LLM), the narrative sections are replaced by
  an explicit methodology note instead of being silently omitted.
"""

from __future__ import annotations

import csv
import io
from datetime import timezone

from safety_agent import number_display
from safety_agent.analysis.concordance import concordance_sentence, dedup_tier, signal_concordance
from safety_agent.analysis.models import AnalysisResult, CountBucket, SignalRow
from safety_agent.analysis.top_pt_filter import CATEGORY_LABELS_ZH

_AGENT_NAME = "EviMed 药品安全性专项 Agent(safety_agent)"

SIGNAL_RULE_TEXT = "a≥3 且(ROR 95%CI 下限>1 或(PRR≥2 且 Yates 校正 χ²≥4))"

_BASE_LIMITATIONS = [
    "本报告为自发报告数据库(FAERS)的失比例信号**筛查**结果;信号不等于因果关系,不能据此判定该药导致某不良反应。",
    "FAERS 报告数**不能用于推算不良反应发生率**;数据库存在漏报、重复报告、适应证偏倚、原病偏倚(protopathic bias)与媒体驱动报告(Weber 效应)等已知偏倚。",
    "对已有监管警示或广泛报道的药品-事件组合,刺激性报告(notoriety bias)会抬高报告比;"
    "适应证/用药倾向(channeling)、合并用药与掩蔽效应(masking:报告量大的药品拉高背景)也可能解释比值,"
    "请结合各年度报告数、适应症分布和合并用药逐项判断。",
    "FAERS 由美国 FDA 管理但包含全球来源的自发报告;本分析不含 WHO VigiBase 与中国国家药品不良反应监测数据库。",
    "live 年龄分布按 patientonsetageunit(800–805)统一换算为年;"
    "其中十年代编码只能近似归类。冻结快照使用已规范化的 age_years。",
    "LLM 仅用于文字解读与说明书对照,不参与任何数值计算。",
]

_LLM_DEGRADED_NOTE = (
    "**方法学声明:本次运行 LLM 解读缺失({reason})。**"
    "以下内容为纯统计结果:信号表、病例概览与说明书对照状态均由确定性流程产出,"
    "缺失的「重点 ADR 解读」等叙述性段落不影响任何数值的有效性。"
)


def signal_verdict(row: SignalRow) -> str:
    """The signal column: a pair with no report is a named outcome, not "no signal"."""
    if row.is_signal:
        return "**是**"
    if row.a == 0:
        return "无该组合报告(a=0,统计量为零格校正值,不构成「无信号」结论)"
    return "否"


def source_label(source: str) -> str:
    return {"user-specified": "指定", "user-pooled": "合并终点"}.get(source, "top")


def _window_text(date_from: str | None, date_to: str | None) -> str:
    if not date_from and not date_to:
        return "不限"
    return f"{date_from or '不限'} 至 {date_to or '不限'}"


def cell_definition(result: AnalysisResult) -> str:
    """What the four cells and N count, with the windows actually used."""
    study = _window_text(result.study_date_from, result.study_date_to)
    background = _window_text(
        result.background_date_from or result.study_date_from,
        result.background_date_to or result.study_date_to,
    )
    if study == "不限" and background == "不限":
        universe = "N 为参照报告集的报告数(未限定时间窗:FAERS 全库中含目标药的报告加不含目标药的报告,即全库)"
    else:
        universe = (
            f"参照报告集=研究窗({study})内含目标药的报告 + 背景窗({background})内不含目标药的报告;"
            "目标药在研究窗之外的报告不计入任何单元格;N 为该报告集的报告数"
        )
    return (
        "2×2 列联表定义:a=目标药且目标 ADR 的报告数,b=目标药其他 ADR,"
        f"c=其他药目标 ADR,d=其他药其他 ADR(d=N−a−b−c);{universe}。"
    )


def render_markdown(result: AnalysisResult) -> str:
    """Render the full Chinese Markdown report from one AnalysisResult."""
    p: list[str] = []
    add = p.append

    add(f"# {result.drug_normalized} — FAERS 药物安全性分析报告")
    add("")
    add(f"**生成时间**:{result.generated_at.astimezone(timezone.utc):%Y-%m-%d %H:%M UTC}  ")
    add(f"**分析工具**:{_AGENT_NAME}  ")
    data_source = (
        f"冻结 FAERS 快照({result.snapshot_id})"
        if result.data_source == "frozen_faers"
        else "FAERS,经 openFDA live API 访问"
    )
    add(f"**数据源**:{data_source}  ")
    add(f"**病例去重**:{dedup_tier(result)['label_zh']}  ")
    add("**分析指标**:ROR、PRR、χ²、IC/IC025(BCPNN)、EBGM/EB05(GPS)  ")
    add(f"**信号判定规则**:{SIGNAL_RULE_TEXT}  ")
    add("")
    add("---")
    add("")

    _section_overview(add, result)
    _section_normalization(add, result)
    _section_case_profile(add, result)
    _section_signals(add, result)
    _section_focus_adrs(add, result)
    _section_label_check(add, result)
    _section_evidence(add, result)
    _section_limitations(add, result)
    _section_appendix(add, result)

    add("---")
    add("")
    add(
        f"*本报告由 {_AGENT_NAME} 自动生成。定量结果由确定性统计路径产生;"
        "live 结果按附录查询复核,冻结结果按快照来源与哈希复核;LLM 不参与数值计算。*"
    )
    return "\n".join(p) + "\n"


def signal_provenance(result: AnalysisResult) -> dict[str, str]:
    """Which tier and which snapshot produced these numbers.

    Section 1 of the report carried this; the CSV and result.json did not, so a
    live-tier table was indistinguishable from a frozen-snapshot one.
    """
    return {
        "data_source": result.data_source,
        "statistics_version": result.statistics_version,
        "gps_prior_fitted": str(result.gps_prior_fitted).lower(),
        "gps_prior_id": result.gps_prior_id or "",
        "drug_field_used": result.drug_field_used or "",
        # reports each drug-name field caught alone, and their union (the exposure set)
        "drug_coverage": _coverage_text(result.drug_coverage),
        "snapshot_id": result.snapshot_id or "",
        "snapshot_sha256": result.snapshot_sha256 or "",
        "extracted_at": result.snapshot_extracted_at or "",
        # The FAERS release the live counts came from (openFDA meta.last_updated).
        "openfda_last_updated": ",".join(result.openfda_last_updated),
        "suspect_binding": result.suspect_binding,
        "route_binding": result.route_binding,
        "scope_exact": str(
            bool(result.scope_audit.get("exact", result.data_source == "frozen_faers"))
        ).lower(),
        "scope_unsupported": "|".join(
            str(item.get("code", ""))
            for item in (result.scope_audit.get("unsupported") or ())
            if item.get("code")
        ),
        "study_date_from": result.study_date_from or "",
        "study_date_to": result.study_date_to or "",
        "background_date_from": result.background_date_from or "",
        "background_date_to": result.background_date_to or "",
        **(
            {
                "indication": result.indication,
                "indication_stratum_status": (result.indication_stratum or {}).get("status", ""),
            }
            if result.indication is not None
            else {}
        ),
        "generated_at": result.generated_at.isoformat(),
    }


def concordance_provenance(result: AnalysisResult) -> dict:
    """The signal-concordance block as machine-readable provenance (counts, thresholds, dedup tier)."""
    return signal_concordance(result)


def _coverage_text(coverage: dict | None) -> str:
    if not coverage:
        return ""
    parts = [f"{name}:{count}" for name, count in coverage.get("fields", {}).items()]
    parts.append(f"union:{coverage.get('union', 0)}")
    return "|".join(parts)


def category_label(category: str) -> str:
    return CATEGORY_LABELS_ZH.get(category, category)


def signal_table_csv(result: AnalysisResult) -> str:
    """CSV export of the signal table — same rows as the markdown table."""
    buf = io.StringIO()
    writer = csv.writer(buf)
    provenance = signal_provenance(result)
    writer.writerow(
        ["# " + "; ".join(f"{key}={value}" for key, value in provenance.items())]
    )
    stratified = result.indication is not None
    writer.writerow(
        _SIGNAL_HEADERS
        + [header for header, _ in _DISPLAY_COLUMNS]
        + (_STRATUM_HEADERS if stratified else [])
    )
    for row in result.signals:
        shown = row.display
        writer.writerow(
            _signal_row_cells(row)
            + [shown[key] or "" for _, key in _DISPLAY_COLUMNS]
            + (_stratum_cells(row) if stratified else [])
        )
    return buf.getvalue()


#: Same-indication stratum columns; written only when an indication was requested.
_STRATUM_HEADERS = [
    "indication_status", "indication_reason", "a_same_indication", "b_same_indication",
    "c_same_indication", "d_same_indication", "N_same_indication", "ROR_same_indication",
    "ROR_same_indication_lo", "ROR_same_indication_hi", "IC025_same_indication",
    "is_signal_same_indication", "haldane_anscombe_applied_same_indication",
]


def _stratum_cells(row: SignalRow) -> list[str]:
    estimate = row.indication_stratum
    if estimate is None:
        return [""] * len(_STRATUM_HEADERS)

    def number(value: float | None, plain: bool = False) -> str:
        if value is None:
            return ""
        return _plain_int(value) if plain else _raw(value)

    def flag(value: bool | None) -> str:
        return "" if value is None else str(value).lower()

    return [
        estimate.status, estimate.reason,
        *(number(getattr(estimate, cell), plain=True) for cell in ("a", "b", "c", "d", "n")),
        number(estimate.ror), number(estimate.ror_ci95_lower), number(estimate.ror_ci95_upper),
        number(estimate.ic025), flag(estimate.is_signal), flag(estimate.haldane_anscombe_applied),
    ]


# -- sections ------------------------------------------------------------------


def _section_overview(add, result: AnalysisResult) -> None:
    add("## 1. 分析概览")
    add("")
    add(f"- **目标药品**:{result.drug_normalized}(原始输入:{result.drug_query})")
    requested = [r.normalized for r in result.reactions if r.normalized]
    add(
        "- **目标 ADR**:"
        + ("、".join(requested) if requested else "未指定(仅自动筛查 top PT)")
    )
    add(f"- **FAERS 报告总数(该药)**:{_int(result.overview.total_reports)} 份")
    if result.drug_coverage:
        fields = result.drug_coverage.get("fields", {})
        add(
            "- **药名暴露集**:generic_name、activesubstancename、medicinalproduct 三个药名字段的并集;"
            + "、".join(f"{name} 单独 {_int(count)}" for name, count in fields.items())
            + f";并集 {_int(result.drug_coverage.get('union', 0))} 份"
        )
    add(f"- **药品角色口径**:{'、'.join(result.suspect_roles) or '未限定'}")
    add(f"- **药名/角色绑定**:{result.suspect_binding}")
    if result.administration_routes:
        add(f"- **给药途径**:{'、'.join(result.administration_routes)}")
        if result.route_binding != "none":
            add(f"- **给药途径绑定**:{result.route_binding}")
    unsupported_filters = result.scope_audit.get("unsupported") or []
    if unsupported_filters:
        summary = "；".join(
            f"{item['code']}({item['reason']})" for item in unsupported_filters
        )
        add(f"- **数据源未支持的请求过滤**:{summary}")
    if result.study_date_from or result.study_date_to:
        add(
            f"- **研究时间窗**:{result.study_date_from or 'open'} 至 "
            f"{result.study_date_to or 'open'}"
        )
    if (result.background_date_from or result.background_date_to) and (
        result.background_date_from != result.study_date_from
        or result.background_date_to != result.study_date_to
    ):
        add(
            f"- **背景时间窗**:{result.background_date_from or 'open'} 至 "
            f"{result.background_date_to or 'open'}"
        )
    prior_label = "fitted" if result.gps_prior_fitted else "unfitted-starting-prior"
    prior_id = f" ({result.gps_prior_id})" if result.gps_prior_id else ""
    add(f"- **统计版本**:{result.statistics_version};GPS prior={prior_label}{prior_id}")
    signal_count = sum(1 for r in result.signals if r.is_signal)
    clinical_count = sum(1 for r in result.signals if r.clinical_signal)
    add(
        f"- **信号筛查范围**:{len(result.signals)} 个 PT,其中 {signal_count} 个满足信号判定规则,"
        f"{clinical_count} 个为临床信号(反应类 PT)"
    )
    add("")
    if result.interpretation and result.interpretation.overview:
        add(result.interpretation.overview)
        add("")


def _section_normalization(add, result: AnalysisResult) -> None:
    add("## 2. 输入归一")
    add("")
    add("| 环节 | 输入 | 归一结果 | 方法 | 置信度 |")
    add("|---|---|---|---|---|")
    candidates = "、".join(result.drug_candidates[:3]) or "—"
    add(
        f"| 药品 | {result.drug_query} | {result.drug_normalized} "
        f"| 规则+openFDA(候选:{candidates}) | — |"
    )
    for reaction in result.reactions:
        add(
            f"| ADR | {reaction.query} | {reaction.normalized or '未命中'} "
            f"| {reaction.method} | {reaction.confidence:.2f} |"
        )
    for item in result.unresolved_reactions:
        candidates = "、".join(item.candidates) or "无"
        add(
            f"| ADR | {item.query} | 未归一(未纳入统计;候选:{candidates}) "
            f"| {item.method} | 0.00 |"
        )
    add("")


def _section_case_profile(add, result: AnalysisResult) -> None:
    overview = result.overview
    itp = result.interpretation
    add("## 3. 病例概览(FAERS)")
    add("")
    add(f"该药在 FAERS 中共有 **{_int(overview.total_reports)}** 份报告。")
    add("")
    add("### 3.1 年度趋势")
    add("")
    _bucket_table(add, overview.yearly, "年份", "报告数")
    if overview.yearly_unfiltered:
        unfiltered = {b.term: b.count for b in overview.yearly_unfiltered}
        add("未启用角色/给药途径过滤时的年度报告数(对照,用于发现被过滤清空的年份):")
        add("")
        _bucket_table(
            add,
            [CountBucket(term=b.term, count=unfiltered.get(b.term, 0)) for b in overview.yearly],
            "年份", "报告数(未过滤)",
        )
    add("### 3.2 性别与年龄分布")
    add("")
    add("**性别**:")
    add("")
    _bucket_table(add, overview.sex, "性别", "报告数")
    add(
        "**年龄段**(live 按 patientonsetageunit 800–805 换算为年;"
        "十年代编码近似归类;冻结快照使用 age_years):"
    )
    add("")
    _bucket_table(add, overview.age_buckets, "年龄段", "报告数")
    if itp and itp.demographics:
        add(itp.demographics)
        add("")
    add("### 3.3 结局分布(严重结局计数,同一报告可计入多类)")
    add("")
    _bucket_table(add, overview.outcomes, "结局", "报告数")
    if itp and itp.outcomes:
        add(itp.outcomes)
        add("")
    add("### 3.4 报告国别(top 10)")
    add("")
    _bucket_table(add, overview.countries, "国别代码", "报告数")
    if result.data_source == "frozen_faers":
        add("### 3.5 合并用药(top 10,已剔除目标药本身)")
        indication_title = "### 3.6 适应症(top 10)"
    else:
        # openFDA flattens patient.drug[]: this is a report-level count of the
        # other products named in the same reports, not role-bound co-medication.
        add("### 3.5 同报告中出现的其他药品(top 10,已剔除目标药本身及其品牌名;报告级,不区分角色)")
        indication_title = "### 3.6 报告中出现的适应症(top 10;含同报告其他药品的适应症,不分大小写合并)"
    add("")
    _bucket_table(add, overview.concomitant_drugs, "药品", "报告数")
    add(indication_title)
    add("")
    _bucket_table(add, overview.indications, "适应症", "报告数")
    if result.matched_product_names:
        add("### 3.7 药名检索匹配的 openFDA 通用名(top 10,含复方制剂)")
        add("")
        _bucket_table(add, result.matched_product_names, "通用名", "报告数")


_SIGNAL_HEADERS = [
    "reaction", "source", "a", "b", "c", "d", "N",
    "ROR", "ROR_lo", "ROR_hi", "PRR", "PRR_lo", "PRR_hi",
    "chi2", "IC", "IC025", "EBGM", "EB05", "expected_count",
    "haldane_anscombe_applied", "gps_prior_id", "is_signal", "chi2_yates",
    "pt_category", "clinical_signal",
]
#: What a report states for each raw column above: (header, SignalRow.display key).
_DISPLAY_COLUMNS = [
    ("ROR_display", "ror"), ("ROR_CI_display", "ror_ci95"),
    ("PRR_display", "prr"), ("PRR_CI_display", "prr_ci95"),
    ("chi2_display", "chi2"), ("IC_display", "ic"), ("IC025_display", "ic025"),
    ("EBGM_display", "ebgm"), ("EB05_display", "eb05"),
    ("expected_count_display", "expected_count"),
    # Formatted counts live here; the raw count columns are plain integers.
    ("a_display", "a"), ("b_display", "b"), ("c_display", "c"), ("d_display", "d"),
    ("N_display", "n"),
]


def _signal_concordance_block(add, result: AnalysisResult) -> None:
    """Screened PTs and the signals under each criterion: a robust signal versus a screening hit."""
    block = signal_concordance(result)
    add("**信号一致性(筛查命中与稳健信号)**")
    add("")
    add(concordance_sentence(block))
    add("")
    if block["assessed"]:
        c = block["counts"]
        add("| 判据 | 满足的 PT 数 |")
        add("|---|---|")
        add(f"| 筛查的反应 PT | {block['screened']} |")
        add(f"| 报告的「信号」(ROR 下限>1 或 Evans,并集) | {c['union_rule']} |")
        add(f"| ROR 95% 下限>1 且 n≥3 | {c['ror025']} |")
        add(f"| Evans:PRR≥2、Yates χ²≥4、n≥3 | {c['evans']} |")
        add(f"| IC025>0 | {c['ic025']} |")
        add(f"| EB05≥2({'已拟合先验' if block['eb05_prior'] == 'fitted' else '默认未拟合先验'}) | {c['eb05']} |")
        add(f"| 四项同时满足 | {c['all_four']} |")
        add("")


def _section_signals(add, result: AnalysisResult) -> None:
    add("## 4. 失比例信号分析")
    add("")
    add(
        cell_definition(result)
        + "任一单元格为 0 时按 Haldane-Anscombe 法(+0.5)校正(ROR/PRR/χ²/IC)并在 CSV 中标记,"
        "EBGM 与期望数不使用校正。信号判定:" + SIGNAL_RULE_TEXT
        + ";表中 χ² 为未校正值,判定读取 CSV 的 chi2_yates 列。"
    )
    add("")
    add(
        "「信号」列只读统计规则;「类别」列说明该 PT 是不是药物反应:产品问题、用药错误、使用情形、"
        "疗效不佳、结局(如死亡)和疾病进程不是药物反应,「临床信号」仅在类别为反应时为是"
        "(类别表见 data/pt_categories.json)。"
    )
    add("")
    add(
        "| ADR (PT) | 类别 | 来源 | a | E | ROR [95%CI] | PRR [95%CI] | χ² | IC (IC025) "
        "| EBGM (EB05) | 信号 | 临床信号 |"
    )
    add("|---|---|---|---|---|---|---|---|---|---|---|---|")
    for row in result.signals:
        shown = row.display
        add(
            f"| {row.reaction} | {category_label(row.pt_category)} | {source_label(row.source)} "
            f"| {shown['a']} | {shown['expected_count'] or '—'} "
            f"| {shown['ror']} [{shown['ror_ci95_lower']}, {shown['ror_ci95_upper']}] "
            f"| {shown['prr']} [{shown['prr_ci95_lower']}, {shown['prr_ci95_upper']}] "
            f"| {shown['chi2']} | {shown['ic']} ({shown['ic025']}) "
            f"| {shown['ebgm']} ({shown['eb05']}) "
            f"| {signal_verdict(row)} "
            f"| {'**是**' if row.clinical_signal else '否'} |"
        )
    add("")
    example = next((row for row in result.signals if row.expected_count_calculation["worked_example"] is not None), None)
    if example is not None:
        add(f"期望数演算示例（{example.reaction}）：{example.expected_count_calculation['worked_example']}。")
        add("E 使用未经连续性校正的报告数及其行、列边际；比值指标的零格校正不改变这些原始计数。")
        add("")
    add(
        "全精度数值见同目录 signals.csv(与本表同源)。"
        "信号≠因果,详见第 8 节局限性声明。"
    )
    add("")
    _signal_concordance_block(add, result)
    if result.interpretation and result.interpretation.signal_commentary:
        add("### 4.1 信号解读")
        add("")
        add(result.interpretation.signal_commentary)
        add("")
    if result.event_overlaps:
        add("### 4.2 目标 ADR 的共同报告数(含目标药)")
        add("")
        add("| ADR 1 | ADR 2 | 同时报告两者的报告数 |")
        add("|---|---|---|")
        for overlap in result.event_overlaps:
            add(f"| {overlap.reactions[0]} | {overlap.reactions[1]} | {_int(overlap.reports)} |")
        add("")
        add("同一份报告可同时计入多个目标 ADR,各 ADR 的 a 不可相加;合并终点行按报告计一次。")
        add("")
    _section_indication_stratum(add, result)


_STRATUM_STATUS_ZH = {
    "computed": "已计算",
    "empty": "研究范围内没有同时含目标药与该适应证的报告,不可估计",
    "no_comparators": "该适应证的报告全部含目标药,没有对照,不可估计",
    "inconsistent": "计数不能构成主分析报告集的子集,已舍弃",
    "failed": "计算失败",
    "not_searchable": "适应证不是拉丁字符,无法检索",
    "not_computed_frozen_tier": "冻结快照档不按适应证限定,未计算",
}
_STRATUM_ROW_ZH = {
    "not_estimable": "不可估计(分层内无该 PT 报告)",
    "inconsistent": "计数不一致,已舍弃",
    "failed": "计数失败",
}


def indication_stratum_view(result: AnalysisResult) -> dict | None:
    """What the report states about the same-indication stratum (Markdown and docx).

    None when no indication was requested: then the report has no such section.
    """
    stratum = result.indication_stratum
    if result.indication is None or stratum is None:
        return None
    status = stratum.get("status", "")
    view: dict = {
        "title": f"同适应证对照(敏感性分析:{result.indication})",
        "intro": (
            "药物组、背景与 N 同时限定为报告中某药品的适应证含该术语的报告(报告级:"
            "适应证不一定属于目标药),四格仍按主分析的参照报告集口径计算,不使用全库分母;"
            "判定规则与主表相同。用于检视适应证混杂,不替代主分析。"
        ),
        "headers": [],
        "rows": [],
    }
    if status != "computed":
        reason = stratum.get("reason") or ""
        view["summary"] = (
            f"分层结果:{_STRATUM_STATUS_ZH.get(status, status)}"
            + (f"({reason})" if reason else "")
            + "。主分析不受影响。"
        )
        return view
    view["summary"] = (
        f"分层报告集:目标药 {_int(stratum['drug_total'])} 份,N={_int(stratum['n'])}"
        f"(背景窗内含该适应证的报告 {_int(stratum['grand_total'])} 份)。"
    )
    view["headers"] = [
        "ADR (PT)", "主分析 a", "主分析 ROR [95%CI]", "分层 a", "分层 N",
        "分层 ROR [95%CI]", "分层 IC025", "分层信号",
    ]
    for row in result.signals:
        shown = row.display
        main = f"{shown['ror']} [{shown['ror_ci95_lower']}, {shown['ror_ci95_upper']}]"
        estimate = row.indication_stratum
        if estimate is None or estimate.status != "ok":
            label = _STRATUM_ROW_ZH.get(estimate.status, estimate.status) if estimate else "—"
            view["rows"].append([row.reaction, shown["a"], main, label, "—", "—", "—", "—"])
            continue
        ror = number_display.interval(
            estimate.ror, estimate.ror_ci95_lower, estimate.ror_ci95_upper, kind="ratio"
        )
        view["rows"].append([
            row.reaction, shown["a"], main, _int(estimate.a), _int(estimate.n),
            f"{ror['estimate']} [{ror['lower']}, {ror['upper']}]",
            number_display.estimate(estimate.ic025) or "—",
            "是" if estimate.is_signal else "否",
        ])
    return view


INDICATION_STRATUM_LIMITATION = (
    "同适应证对照按报告级适应证限定:openFDA 将 patient.drug[] 扁平化,适应证可能属于同一报告中的其他药品;"
    "适应证由报告者填写且常缺失,缺失适应证的报告不在分层内;分层样本更小,置信区间更宽,"
    "只能部分控制适应证混杂,不能控制疾病严重程度、合并用药或报告动机。"
)


def _section_indication_stratum(add, result: AnalysisResult) -> None:
    """4.3: each row's 2x2 inside the same-indication stratum (only when requested)."""
    view = indication_stratum_view(result)
    if view is None:
        return
    add(f"### 4.3 {view['title']}")
    add("")
    add(view["intro"])
    add("")
    add(view["summary"])
    add("")
    if view["rows"]:
        add("| " + " | ".join(view["headers"]) + " |")
        add("|" + "---|" * len(view["headers"]))
        for cells in view["rows"]:
            add("| " + " | ".join(cells) + " |")
        add("")

def _section_focus_adrs(add, result: AnalysisResult) -> None:
    itp = result.interpretation
    add("## 5. 重点 ADR 解读")
    add("")
    if itp and itp.focus_adrs:
        for index, focus in enumerate(itp.focus_adrs, start=1):
            add(f"### 5.{index} {focus.reaction}")
            add("")
            add(focus.text)
            add("")
    else:
        reason = _degradation_reason(result)
        add(_LLM_DEGRADED_NOTE.format(reason=reason))
        add("")


def _section_label_check(add, result: AnalysisResult) -> None:
    add("## 6. 说明书对照(FDA label)")
    add("")
    check = result.label_check
    if check is None:
        add("未执行说明书对照(无目标 ADR 或 LLM 未配置)。")
        add("")
        return
    if check.status != "ok":
        add(f"说明书对照未完成:{check.note or check.status}")
        add("")
        return
    add("| ADR (PT) | 标注状态 | 证据(原文引用,章节) |")
    add("|---|---|---|")
    status_zh = {
        "labeled": "已标注",
        "partially_labeled": "部分标注",
        "unlabeled": "**未标注**",
        "undetermined": "**未确定**(说明书节选中未找到,不等于未标注)",
    }
    for item in check.checks:
        quotes = (
            "<br>".join(f"“{q.sentence}”({q.section})" for q in item.quotes) or "—"
        )
        add(f"| {item.reaction} | {status_zh.get(item.status, item.status)} | {quotes} |")
    add("")
    if check.label_refs:
        add("对照用说明书记录:" + ";".join(check.label_refs))
        add("")
    if check.note:
        add(f"对照说明:{check.note}")
        add("")
    if result.interpretation and result.interpretation.label_commentary:
        add(result.interpretation.label_commentary)
        add("")


def _section_evidence(add, result: AnalysisResult) -> None:
    add("## 7. 循证证据检索(EviMed)")
    add("")
    evidence = result.evidence
    if evidence is None or not evidence.enabled:
        note = evidence.note if evidence else "证据检索层未启用。"
        add(note)
        add("")
        return
    if evidence.items:
        add("| 标题 | 机构 | 年份 | 链接 |")
        add("|---|---|---|---|")
        for item in evidence.items:
            add(
                f"| {item.title} | {item.publisher or '—'} | {item.year or '—'} "
                f"| {item.url or '—'} |"
            )
        add("")
    if evidence.note:
        add(evidence.note)
        add("")


def _section_limitations(add, result: AnalysisResult) -> None:
    add("## 8. 局限性声明")
    add("")
    limitations = list(_BASE_LIMITATIONS)
    if result.data_source == "openfda_live":
        if result.suspect_binding == "report_contains_suspect_approximation":
            limitations.append(
                "openFDA live 聚合无法把目标药名与 suspect 角色绑定到同一 patient.drug[] 元素;"
                "当前队列是报告级近似,不得解释为 PS-only。"
            )
        else:
            limitations.append(
                "live 队列只按目标药名筛选,未限定该药在报告中的 PS/SS/C/I 角色。"
            )
        if result.administration_routes:
            limitations.append(
                "openFDA live 聚合无法把目标药名与给药途径绑定到同一 patient.drug[] 元素;"
                "给药途径过滤为报告级近似,不代表目标药本身经该途径给药。"
            )
        limitations.append(
            "2×2 单元格来自可变的 live count 查询;数据库更新后数值可能漂移。"
        )
        limitations.append(
            "live 计数按报告计,未按病例去重:同一病例的多个版本或多个来源的重复报告会各计一次。"
        )
    else:
        limitations.append(
            "冻结快照可精确绑定同一药品对象,但结果只适用于报告所列快照、时间窗、"
            "药品别名、角色代码和去重规则。"
        )
    requested = [r for r in result.signals if r.source == "user-specified"]
    if requested and not any(r.source == "user-pooled" for r in result.signals):
        limitations.append(
            "目标 ADR 按单一 MedDRA PT 计算:语义相近的其他 PT(如同类心脏事件的不同编码)的报告不在 a 内,"
            "而落在对照组 c/d 中,会使该 PT 的比值偏低;宽泛终点应以明确的 PT 列表提问,报告将同时给出合并终点行。"
        )
    if result.top_pt_excluded:
        limitations.append(
            "自动筛查的 top PT 已跳过非不良反应术语(" + "、".join(result.top_pt_excluded) + "),"
            "它们的报告仍在背景中。"
        )
    if result.indication is not None:
        limitations.append(INDICATION_STRATUM_LIMITATION)
    if not result.gps_prior_fitted:
        limitations.append(
            "EBGM/EB05 使用未拟合的 GPS 优化起始先验(α1=0.2,β1=0.1,α2=2,β2=4,w=1/3);"
            "数值仅供探索,不能标作已完成全矩阵经验贝叶斯拟合。"
        )
    for i, item in enumerate(limitations, start=1):
        add(f"{i}. {item}")
    add("")
    if result.degradation_notes:
        add("**本次运行的降级与未启用项**:")
        add("")
        for note in result.degradation_notes:
            add(f"- {note}")
        add("")


def _section_appendix(add, result: AnalysisResult) -> None:
    add("## 附录:数据来源与可追溯查询")
    add("")
    if result.snapshot_id:
        add(f"- 快照 ID:`{result.snapshot_id}`")
        add(f"- 快照来源:{result.snapshot_source or '未提供'}")
        add(f"- 快照 SHA-256:`{result.snapshot_sha256 or '未提供'}`")
        add(f"- 快照提取时间:`{result.snapshot_extracted_at or '未提供'}`")
        add(f"- 去重规则:`{result.snapshot_deduplication or '未提供'}`")
        if result.snapshot_duplicates_removed is not None:
            add(
                f"- 去重计数:收到 {_int(result.snapshot_reports_received or 0)} 份,"
                f"去除重复病例版本 {_int(result.snapshot_duplicates_removed)} 份"
            )
        add("")
    add("| 用途 | URL |")
    add("|---|---|")
    labels = {
        "drug_total": "目标药报告总数",
        "grand_total": "FAERS 全库总数(N)",
        "top_pt_counts": "目标药 PT 频数(top 筛查)",
        "label_search": "说明书检索",
    }
    for key, url in result.query_urls.items():
        label = labels.get(key, key.replace("signal_joint", "2×2·联合计数").replace("signal_event", "2×2·事件计数"))
        add(f"| {label} | `{url}` |")
    add("")
    add(f"检索日期:{result.generated_at.astimezone(timezone.utc):%Y-%m-%d}")
    if result.data_source == "openfda_live" and result.openfda_last_updated:
        add("")
        add(f"openFDA FAERS 数据版本(数据更新日期):{'、'.join(result.openfda_last_updated)}")
    add("")


# -- shared row builders ---------------------------------------------------------


def _signal_row_cells(row: SignalRow) -> list[str]:
    """One signal row's raw values as CSV cells, at full precision."""
    return [
        row.reaction,
        row.source,
        _plain_int(row.a), _plain_int(row.b), _plain_int(row.c), _plain_int(row.d), _plain_int(row.n),
        _raw(row.ror), _raw(row.ror_ci95_lower), _raw(row.ror_ci95_upper),
        _raw(row.prr), _raw(row.prr_ci95_lower), _raw(row.prr_ci95_upper),
        _raw(row.chi2), _raw(row.ic), _raw(row.ic025), _raw(row.ebgm), _raw(row.eb05),
        _raw(row.expected_count) if row.expected_count is not None else "",
        "yes" if row.haldane_anscombe_applied else "no",
        row.gps_prior_id or "",
        "yes" if row.is_signal else "no",
        _raw(row.chi2_yates) if row.chi2_yates is not None else "",
        row.pt_category,
        "yes" if row.clinical_signal else "no",
    ]


def _bucket_table(add, buckets: list[CountBucket], term_header: str, count_header: str) -> None:
    if not buckets:
        add("_(无数据)_")
        add("")
        return
    add(f"| {term_header} | {count_header} |")
    add("|---|---|")
    for bucket in buckets:
        add(f"| {bucket.term} | {_int(bucket.count)} |")
    add("")


def _degradation_reason(result: AnalysisResult) -> str:
    if result.llm_status == "not_configured":
        return "LLM 未配置"
    for note in result.degradation_notes:
        if "LLM" in note:
            return note
    return "LLM 调用失败"


def _raw(value: float) -> str:
    """A machine value: the shortest string that reads back as the same float."""
    return repr(float(value))


def _plain_int(value: float) -> str:
    """A count as a machine reads it: digits only, no thousands separator.

    The CSV once carried "1,880", which pandas reads as a string column (L2,
    2026-12-10 review). A non-integral cell keeps its exact value.
    """
    return str(int(value)) if float(value).is_integer() else repr(float(value))


def _int(value: float) -> str:
    return f"{value:,.0f}"
