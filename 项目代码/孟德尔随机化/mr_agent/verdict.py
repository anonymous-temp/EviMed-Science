# [IN] MRAnalysisResult
# [OUT] The sentences a report may state about a primary estimate
# [POS] mr_agent/verdict.py - One decision for every direction and significance word
"""What a result's primary estimate lets a report say.

A direction and a significance are properties of the estimate, its interval and
its p value, not of the sign of beta. This module decides them once, in code,
from the numbers the R side recorded; the generator, the figures and the facts
handed to the model all read this decision and none of them types its own.

Rules (each one was a defect before it was code):

* A direction word is written only when the 95% interval excludes the null and
  p < 0.05. An interval that contains the null states "no association detected,
  direction not established": a beta of 0.004 with p = 0.94 was written as
  "positive ... supports a causal interpretation in that direction".
* With m analysed exposure-outcome pairs the significance threshold is the
  Bonferroni 0.05 / m. A pair that passes only the nominal 0.05 is "nominally
  significant" and establishes nothing.
* The causal-interpretation sentence appears only for an established finding.
* MR-PRESSO's outlier count is stated with the draws' resolution: above 0.05 the
  Bonferroni-corrected outlier test cannot reach its threshold, so "0 outliers"
  is not a negative finding.
* Directional pleiotropy and heterogeneity are decided per exposure-outcome pair
  from that pair's own intercept and Q p values (``pleiotropy_state``,
  ``heterogeneity_state``); every section that states either reads the state, so
  two pairs in one job can say opposite things and each sentence is its own
  pair's. No release check reads the report's wording (audit CL-24).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from mr_agent import number_display as shown
from mr_agent.models import MRAnalysisResult, MRResult, beta_interval, find_ivw

ALPHA = 0.05
#: Bowden et al. (2016): below this I2GX the MR-Egger slope is diluted toward the null.
NOME_THRESHOLD = 0.9
#: MR-PRESSO's Bonferroni-corrected outlier threshold (SignifThreshold).
PRESSO_THRESHOLD = 0.05

Tier = Literal["established", "nominal", "not_detected"]
PleiotropyState = Literal["directional", "not_detected", "unavailable"]
HeterogeneityState = Literal["significant", "not_significant", "not_assessed"]


@dataclass(frozen=True)
class Finding:
    """The primary estimate of one result and what it establishes."""

    method: str
    beta: float
    se: float
    pval: float
    #: 95% interval on the beta scale as the R side recorded it; None when not recorded.
    ci: tuple[float, float] | None
    #: Exposure-outcome pairs analysed in the job (the multiplicity).
    n_tests: int = 1

    @property
    def alpha(self) -> float:
        return ALPHA / max(1, self.n_tests)

    @property
    def ci_excludes_null(self) -> bool | None:
        if self.ci is None:
            return None
        low, high = self.ci
        return low > 0 or high < 0

    @property
    def nominal(self) -> bool:
        """p < 0.05 and, when an interval was recorded, an interval that excludes the null."""
        return self.pval < ALPHA and self.ci_excludes_null is not False

    @property
    def tier(self) -> Tier:
        if not self.nominal:
            return "not_detected"
        return "established" if self.pval < self.alpha else "nominal"

    @property
    def direction(self) -> Literal["positive", "negative"] | None:
        """Only for an estimate that excludes the null; a beta of exactly 0 has none."""
        if not self.nominal or self.beta == 0:
            return None
        return "positive" if self.beta > 0 else "negative"


def pleiotropy_state(result: MRAnalysisResult) -> PleiotropyState:
    """Directional pleiotropy of one pair: its MR-Egger intercept against 0.05 (Bowden 2015)."""
    if result.pleiotropy is None:
        return "unavailable"
    return "directional" if result.pleiotropy.pval < ALPHA else "not_detected"


def heterogeneity_state(result: MRAnalysisResult) -> HeterogeneityState:
    """Heterogeneity of one pair: any Cochran Q p value below 0.05; nothing assessed is not 'none found'."""
    if not result.heterogeneity:
        return "not_assessed"
    return "significant" if any(item.q_pval < ALPHA for item in result.heterogeneity) else "not_significant"


def pleiotropy_results_sentence(result: MRAnalysisResult, zh: bool, fmt_p) -> str:
    """The Results line for the MR-Egger intercept, or '' when the pair has none."""
    state = pleiotropy_state(result)
    if state == "unavailable":
        return ""
    p = result.pleiotropy
    if zh:
        verdict = ("存在方向性多效性证据，效应估计可能受水平多效性影响。" if state == "directional" else
                   "未检出显著方向性多效性，但不能排除平衡多效性。")
        return f"MR-Egger截距={p.egger_intercept:.4f}，SE={p.se:.4f}，p={fmt_p(p.pval)}；{verdict}"
    verdict = ("this is evidence of directional pleiotropy, so the estimate may be affected by horizontal "
               "pleiotropy." if state == "directional" else
               "no significant directional pleiotropy was detected, although balanced pleiotropy remains possible.")
    return f"MR-Egger intercept={p.egger_intercept:.4f}, SE={p.se:.4f}, p={fmt_p(p.pval)}; {verdict}"


def pleiotropy_clause(result: MRAnalysisResult, zh: bool) -> str:
    """The Discussion clause for the intercept, followed by the balanced-pleiotropy caveat."""
    state = pleiotropy_state(result)
    if zh:
        label = {"directional": "提示方向性多效性", "not_detected": "未检出显著方向性多效性", "unavailable": "未提供"}[state]
        return f"MR-Egger截距{label}，但不显著截距不排除平衡多效性。"
    label = {"directional": "suggested directional pleiotropy",
             "not_detected": "did not detect significant directional pleiotropy",
             "unavailable": "was unavailable"}[state]
    return f"The MR-Egger intercept {label}; a non-significant intercept does not exclude balanced pleiotropy. "


def pleiotropy_limitation(result: MRAnalysisResult, zh: bool) -> str:
    """The Limitations sentence: what a non-significant intercept does not show, or that the question stays open."""
    if pleiotropy_state(result) == "not_detected":
        return ("虽然MR-Egger截距未显著，仍不能排除平衡性或非相关多效性。" if zh else
                "A non-significant MR-Egger intercept does not exclude balanced or uncorrelated pleiotropy. ")
    return "方向性多效性仍需审慎评估。" if zh else "Directional pleiotropy remains uncertain. "


def heterogeneity_sentence(result: MRAnalysisResult, zh: bool, *, section: Literal["abstract", "discussion", "limitations"]) -> str:
    """One sentence on heterogeneity for a section, from the pair's own state."""
    state = heterogeneity_state(result)
    if section == "limitations":
        if zh:
            return {"significant": "异质性检验显著，", "not_significant": "未检出显著异质性，",
                    "not_assessed": "未完成异质性检验，"}[state]
        return {"significant": "Heterogeneity was statistically significant. ",
                "not_significant": "Significant heterogeneity was not detected. ",
                "not_assessed": "Heterogeneity was not assessed. "}[state]
    if zh:
        if state == "not_assessed":
            return "未完成异质性检验；" if section == "abstract" else "未完成异质性检验。"
        word = "显著" if state == "significant" else "未达统计学显著"
        return f"异质性检验{word}；" if section == "abstract" else f"异质性检验{word}。"
    if state == "not_assessed":
        return "Heterogeneity was not assessed; " if section == "abstract" else "Heterogeneity was not assessed. "
    word = "statistically significant" if state == "significant" else "not statistically significant"
    return f"Heterogeneity was {word}; " if section == "abstract" else f"Heterogeneity was {word}. "


def primary_estimate(result: MRAnalysisResult) -> MRResult | None:
    return find_ivw(result.mr_results)


def pair_count(results: list[MRAnalysisResult]) -> int:
    """How many exposure-outcome analyses carry a primary estimate (the number of tests)."""
    return sum(1 for result in results if primary_estimate(result) is not None)


def finding(result: MRAnalysisResult, n_tests: int = 1) -> Finding | None:
    row = primary_estimate(result)
    if row is None:
        return None
    ci = (
        (row.beta_ci_lower, row.beta_ci_upper)
        if row.beta_ci_lower is not None and row.beta_ci_upper is not None else None
    )
    return Finding(row.method, row.beta, row.se, row.pval, ci, n_tests)


def findings(results: list[MRAnalysisResult]) -> list[Finding | None]:
    """One finding per result, all carrying the job's multiplicity."""
    count = max(1, pair_count(results))
    return [finding(result, count) for result in results]


def p_text(value: float) -> str:
    return shown.p_value(value, genetic=True) or "N/A"


def interval_text(f: Finding) -> str:
    """The beta interval, or the plain statement that none was recorded."""
    if f.ci is None:
        return "95% CI not recorded"
    return f"95% CI {beta_interval(f.beta, f.ci[0], f.ci[1])['interval']}"


def _dir_word(f: Finding, zh: bool) -> str:
    return ({"positive": "正向", "negative": "负向"} if zh else {"positive": "positive", "negative": "negative"})[
        f.direction or "positive"
    ]


def multiplicity_sentence(n_tests: int, zh: bool) -> str:
    """The correction every significance word in a multi-pair job answers to."""
    if n_tests <= 1:
        return ""
    threshold = f"{ALPHA / n_tests:.3g}"
    if zh:
        return (f"本次共分析{n_tests}个暴露—结局对；显著性判断采用Bonferroni校正阈值p < {threshold}"
                f"（0.05/{n_tests}），仅达名义水平（p < 0.05）者不视为已确立。")
    return (f"{n_tests} exposure–outcome pairs were analysed; significance is judged at the Bonferroni "
            f"threshold p < {threshold} (0.05/{n_tests}), and a pair that reaches only the nominal "
            "p < 0.05 is not treated as established.")


def results_sentence(f: Finding, zh: bool) -> str:
    """The Results line about the primary estimate."""
    p, ci = p_text(f.pval), interval_text(f)
    if f.tier == "established":
        if zh:
            return (f"主分析（{f.method}）效应为{_dir_word(f, zh)}且统计学显著（p={p}）；"
                    "该结果提示关联方向，不单独等同于无条件因果证明。")
        return (f"The primary estimate ({f.method}) was {_dir_word(f, zh)} and statistically significant "
                f"(p={p}); it supports an association direction but is not unconditional proof of causation.")
    if f.tier == "nominal":
        if zh:
            return (f"主分析（{f.method}）效应为{_dir_word(f, zh)}，仅达名义显著（p={p}），"
                    f"未达多重检验校正阈值p < {f.alpha:.3g}；不确立关联。")
        return (f"The primary estimate ({f.method}) was {_dir_word(f, zh)} and nominally significant "
                f"(p={p}) but did not reach the multiplicity-corrected threshold p < {f.alpha:.3g}; "
                "no association is established.")
    if zh:
        return (f"主分析（{f.method}）未检出关联（{ci}，p={p}）；其区间包含零效应，效应方向未确立。")
    return (f"The primary estimate ({f.method}) did not detect an association ({ci}, p={p}); "
            "the interval includes the null, so no direction is established.")


def abstract_conclusion(f: Finding | None, zh: bool) -> str:
    caveat_en = ("It must be interpreted with the instrument assumptions, heterogeneity, pleiotropy, and overlap "
                 "uncertainty; it is not unconditional proof of causation.")
    caveat_zh = ("该估计必须结合工具变量假设、异质性、多效性与样本重叠不确定性解读，"
                 "不单独等同于无条件因果证明。")
    if f is None:
        return ("主分析估计不可得。" if zh else "No primary estimate was available.")
    if f.tier == "established":
        return (f"结论：主分析提示{_dir_word(f, zh)}向关联。" + caveat_zh) if zh else (
            f"Conclusion: The primary estimate indicated a {_dir_word(f, zh)} association. " + caveat_en)
    if f.tier == "nominal":
        return (f"结论：主分析仅达名义显著（{_dir_word(f, zh)}），未达多重检验校正阈值，不确立关联。" + caveat_zh) if zh else (
            f"Conclusion: The primary estimate was nominally {_dir_word(f, zh)} but did not pass the "
            "multiplicity-corrected threshold; no association is established. " + caveat_en)
    return ("结论：主分析未检出关联（区间包含零效应），效应方向未确立。" + caveat_zh) if zh else (
        "Conclusion: No association was detected: the primary estimate's interval includes the null, so no "
        "direction is established. " + caveat_en)


def conclusion(f: Finding, zh: bool, *, n_instruments: int, exposure: str, outcome: str) -> str:
    """The Conclusion paragraph; a causal reading only for an established finding."""
    p = p_text(f.pval)
    stated = f"beta={f.beta:.4f}，p={p}" if zh else f"beta={f.beta:.4f}, p={p}"
    limits_zh = ("必须保留对异质性、多效性、样本重叠和未运行扩展分析的限制；"
                 "不由此推导具体剂量、阈值或个体化治疗决策。")
    limits_en = ("heterogeneity, pleiotropy, overlap uncertainty, and unexecuted extension analyses remain "
                 "limitations; no dose, threshold, or patient-level treatment decision is inferred.")
    if f.tier == "established":
        if zh:
            return (f"在{n_instruments}个协调后工具变量的两样本MR中，{exposure}与{outcome}的{f.method}估计呈"
                    f"{_dir_word(f, zh)}关联（{stated}）。该结果在遗传工具假设成立时支持相应方向的因果解释，但"
                    + limits_zh)
        return (f"In this two-sample MR analysis of {n_instruments} harmonized instruments, the {f.method} "
                f"estimate for {exposure} and {outcome} was {_dir_word(f, zh)} ({stated}). Under the "
                "instrumental-variable assumptions, the result supports a causal interpretation in that "
                "direction, but " + limits_en)
    if f.tier == "nominal":
        if zh:
            return (f"在{n_instruments}个协调后工具变量的两样本MR中，{exposure}与{outcome}的{f.method}估计仅达名义显著"
                    f"（{_dir_word(f, zh)}，{stated}），未达多重检验校正阈值p < {f.alpha:.3g}；数据不足以确立关联，"
                    "不作因果解释。" + limits_zh)
        return (f"In this two-sample MR analysis of {n_instruments} harmonized instruments, the {f.method} "
                f"estimate for {exposure} and {outcome} was only nominally significant ({_dir_word(f, zh)}, "
                f"{stated}) and did not reach the multiplicity-corrected threshold p < {f.alpha:.3g}; the data do "
                "not establish an association and no causal interpretation is drawn. " + limits_en.capitalize())
    if zh:
        return (f"在{n_instruments}个协调后工具变量的两样本MR中，{exposure}与{outcome}的{f.method}估计未检出关联"
                f"（{stated}；{interval_text(f)}包含零效应），效应方向未确立，不作因果解释。" + limits_zh)
    return (f"In this two-sample MR analysis of {n_instruments} harmonized instruments, the {f.method} estimate "
            f"for {exposure} and {outcome} did not detect an association ({stated}; the {interval_text(f)} "
            "includes the null); the direction is not established and no causal interpretation is drawn. "
            + limits_en.capitalize())


def discussion_lead(f: Finding, zh: bool, *, exposure: str, outcome: str) -> str:
    p = p_text(f.pval)
    stated = f"beta={f.beta:.4f}，p={p}" if zh else f"beta={f.beta:.4f}, p={p}"
    if f.tier == "established":
        if zh:
            return (f"主分析显示遗传预测的{exposure}与{outcome}呈{_dir_word(f, zh)}关联，"
                    f"{f.method}估计达统计学显著（{stated}）。")
        return (f"The {f.method} analysis indicated a {_dir_word(f, zh)} association between genetically "
                f"predicted {exposure} and {outcome}; the estimate was statistically significant ({stated}). ")
    if f.tier == "nominal":
        if zh:
            return (f"主分析中遗传预测的{exposure}与{outcome}的{f.method}估计仅达名义显著（{_dir_word(f, zh)}，"
                    f"{stated}），未达多重检验校正阈值，不确立关联。")
        return (f"The {f.method} estimate for genetically predicted {exposure} and {outcome} was only nominally "
                f"significant ({_dir_word(f, zh)}, {stated}) and did not reach the multiplicity-corrected "
                "threshold; no association is established. ")
    if zh:
        return (f"主分析未检出遗传预测的{exposure}与{outcome}之间的关联（{f.method}，{stated}；"
                f"{interval_text(f)}包含零效应），效应方向未确立。")
    return (f"The {f.method} analysis did not detect an association between genetically predicted {exposure} and "
            f"{outcome} ({stated}; the {interval_text(f)} includes the null); no direction is established. ")


def significance_word(f: Finding, zh: bool) -> str:
    """The significance of a (reverse) primary estimate, from the same rule."""
    if f.tier == "established":
        return "达统计学显著" if zh else "statistically significant"
    if f.tier == "nominal":
        return "仅达名义显著" if zh else "only nominally significant"
    return "未达统计学显著" if zh else "not statistically significant"


def key_findings_line(label: str, f: Finding, zh: bool = False) -> str:
    """The first line of each result in the facts handed to a model."""
    if f.tier == "established":
        return f"{label}: significant {f.direction} effect ({f.method}); {interval_text(f)}"
    if f.tier == "nominal":
        return (f"{label}: nominally significant {f.direction} effect ({f.method}), NOT significant after "
                f"correction for {f.n_tests} tests (threshold {f.alpha:.3g}); {interval_text(f)}")
    return (f"{label}: no association detected ({f.method}); the interval includes the null, so no direction is "
            f"established; {interval_text(f)}")


def i2gx_sentence(result: MRAnalysisResult, zh: bool) -> str:
    """Whether the MR-Egger slope can be read: I2GX below 0.9 violates NOME."""
    value = result.i2_gx
    if value is None or not any("egger" in item.method.lower() for item in result.mr_results):
        return ""
    stated = shown.estimate(value)
    if value < NOME_THRESHOLD:
        if zh:
            return (f"I²GX={stated}（<{NOME_THRESHOLD}）：违反NOME假设，MR-Egger估计向零偏倚，"
                    "其斜率与截距均不宜作方向性多效性的判断依据。")
        return (f"I²GX={stated} (<{NOME_THRESHOLD}): the no-measurement-error (NOME) assumption is violated, so "
                "the MR-Egger estimate is biased toward the null and its slope and intercept are not a reliable "
                "verdict on directional pleiotropy.")
    return (f"I²GX={stated}（≥{NOME_THRESHOLD}），NOME假设基本成立。" if zh else
            f"I²GX={stated} (≥{NOME_THRESHOLD}); the NOME assumption holds approximately.")


def presso_sentence(result: MRAnalysisResult, zh: bool, fmt_p) -> str:
    """The MR-PRESSO line: an outlier count only with the resolution of the test that produced it."""
    correction = result.presso_correction
    outliers = result.presso_n_outliers
    lines: list[str] = []
    if result.presso_global_pval is not None:
        head = (f"MR-PRESSO全局检验p{result.presso_global_pval_relation}{fmt_p(result.presso_global_pval)}" if zh else
                f"MR-PRESSO global p{result.presso_global_pval_relation}{fmt_p(result.presso_global_pval)}")
    else:
        head = ""
    unresolved = (
        correction is not None and correction.outlier_resolution is not None
        and correction.outlier_resolution > PRESSO_THRESHOLD
    )
    if result.presso_global_pval is not None:
        if unresolved:
            r = f"{correction.outlier_resolution:.3f}"
            lines.append(head + ((
                f"；离群值检验的分辨率为{r}（>{PRESSO_THRESHOLD}），无法达到Bonferroni校正阈值，故不解读候选离群值数量。"
            ) if zh else (
                f"; the outlier test could not resolve the Bonferroni threshold (resolution {r} > "
                f"{PRESSO_THRESHOLD}), so the number of candidate outliers is not interpreted.")))
        else:
            count = outliers if outliers is not None else "N/A"
            lines.append(head + (f"，候选离群值={count}。" if zh else f"; candidate outliers={count}."))
    if correction is not None:
        if correction.beta is not None and correction.pval is not None:
            interval = beta_interval(correction.beta, correction.beta_ci_lower, correction.beta_ci_upper)["interval"]
            ci = f"，95% CI {interval}" if interval else ""
            lines.append(
                (f"MR-PRESSO剔除离群值（{len(correction.outlier_snps)}个）后的估计：beta={correction.beta:.4f}"
                 f"{ci}，p={fmt_p(correction.pval)}。") if zh else
                (f"MR-PRESSO outlier-corrected estimate ({len(correction.outlier_snps)} variants removed): "
                 f"beta={correction.beta:.4f}{ci}, p={fmt_p(correction.pval)}."))
        elif correction.reason:
            lines.append((f"MR-PRESSO未给出校正估计：{correction.reason}。") if zh else
                         f"MR-PRESSO gave no corrected estimate: {correction.reason}.")
    return " ".join(lines)
