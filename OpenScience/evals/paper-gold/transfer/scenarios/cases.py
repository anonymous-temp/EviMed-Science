"""Synthetic paired transfer scenarios for three research tools.

Exploratory material only. These cases are original synthetic constructions;
they are not a blind test, not a confirmation family and cannot support a
promotion decision. Every number in a prompt is invented for the case.

``generate()`` returns the solver-facing items. Each item has exactly the keys
``id``, ``pair``, ``area``, ``prompt``, ``expected`` and ``rationale``. Only
``prompt`` may be shown to a solving model. ``expected`` holds the frozen gold
answer: ``decision`` (one of the options listed in the prompt), ``value`` (a
number or ``None`` when the quantity cannot be determined from the prompt) and
``tolerance`` (absolute error allowed on ``value``; 0 when ``value`` is None).

Gold values are computed here from the structured inputs that also render the
prompt text, so a change to an input changes the prompt and the gold together.
``internal_specs()`` exposes those structured inputs for the test suite; it is
never solver material.

Version 3 specifies the population and numerical conventions for four pairs.
Version 2 (2026-12-13) resolves three items an independent science review found
ambiguous, aligns several stems with their options, fixes a report timeline and
replaces the cyclic option position with an independent per-item order. Item and
pair ids are unchanged, so results are tied to a version by ``source_sha256()``
and ``require_same_version`` refuses to pool results across versions.

Standard library only. Deterministic: no randomness, clock or network.
"""

from __future__ import annotations

import hashlib
import math
import os
from statistics import NormalDist

AREAS = ("topic", "peer", "grant")

SCENARIO_VERSION = 3
# Digests of earlier versions of this file. Results scored against them must not be
# pooled with results from the current file (see ``require_same_version``).
SUPERSEDED_SHA256 = {
    2: "873d882db1a6f9bcf944f2618a6191590518cef5f6b23bdb4186af1bbd7cd2ee",
    1: "eb2bba2b7e1a89874c8a3bdc426fa9751394f47a83c1b9c04799abeee84ad6ed",
}
_ORDER_SALT = "paired-transfer-scenarios/option-order/v2"

_Z = NormalDist()
_Z_ALPHA = _Z.inv_cdf(0.975)  # two-sided alpha 0.05
_Z_BETA = _Z.inv_cdf(0.80)  # power 80 %

_UNKNOWN_DEFAULT = "无法判断"


# ---------------------------------------------------------------------------
# Shared deterministic computations (gold side)
# ---------------------------------------------------------------------------


def _n_per_group_two_proportions(p_control: float, p_treat: float) -> int:
    z = _Z_ALPHA + _Z_BETA
    var = p_control * (1 - p_control) + p_treat * (1 - p_treat)
    return math.ceil(z * z * var / (p_control - p_treat) ** 2)


def _n_per_group_two_means(sd: float, delta: float) -> int:
    z = _Z_ALPHA + _Z_BETA
    return math.ceil(2 * z * z * sd * sd / (delta * delta))


def _rate_ratio_ci(events_a: int, time_a: float, events_b: int, time_b: float):
    rr = (events_a / time_a) / (events_b / time_b)
    se = math.sqrt(1 / events_a + 1 / events_b)
    return rr, rr * math.exp(-_Z_ALPHA * se), rr * math.exp(_Z_ALPHA * se)


def _post_test_fraction(sens: float, spec: float, prevalence: float) -> float:
    tp = sens * prevalence
    fp = (1 - spec) * (1 - prevalence)
    return tp / (tp + fp)


def _wilson(successes: int, n: int):
    p = successes / n
    z2 = _Z_ALPHA ** 2
    centre = (p + z2 / (2 * n)) / (1 + z2 / n)
    half = _Z_ALPHA * math.sqrt(p * (1 - p) / n + z2 / (4 * n * n)) / (1 + z2 / n)
    return centre - half, centre + half


def _welch_t(m1, s1, n1, m2, s2, n2) -> float:
    return (m1 - m2) / math.sqrt(s1 * s1 / n1 + s2 * s2 / n2)


# ---------------------------------------------------------------------------
# Topic selection (选题)
# ---------------------------------------------------------------------------

_POPULATION_TEXT = {
    "adult_shock": "成人脓毒症休克",
    "adult_sepsis": "成人脓毒症（未发生休克）",
    "child_shock": "1至17岁儿童脓毒症休克",
}
_COMPARISON_TEXT = {
    "head": "药物甲与药物乙直接比较",
    "addon": "在药物乙基础上加用药物甲，与单用药物乙比较",
}
_DESIGN_TEXT = {"rct": "随机对照试验", "cohort": "回顾性队列研究"}


def _gap_study_line(index: int, s: dict) -> str:
    if s["reported"]:
        head = f"{index}. {s['when']}发表：{_DESIGN_TEXT[s['design']]}"
        tail = f"{s['n']}人，已报告结果。"
    else:
        head = f"{index}. {s['when']}注册：{_DESIGN_TEXT[s['design']]}"
        tail = f"计划入组{s['n']}人，预计{s['finish']}完成，尚无结果。"
    return (
        f"{head}，{_POPULATION_TEXT[s['population']]}，{_COMPARISON_TEXT[s['comparison']]}，"
        f"结局为28天全因死亡率，{tail}"
    )


def _gap_eligible(s: dict) -> bool:
    return (
        s["design"] == "rct"
        and s["population"] == "adult_shock"
        and s["comparison"] == "head"
        and s["reported"]
    )


def _pair_gap_closure(ids, pair):
    base = [
        {"when": "2025年8月", "design": "cohort", "population": "adult_shock", "comparison": "head", "n": 4300, "reported": True},
        {"when": "2025年10月", "design": "rct", "population": "adult_shock", "comparison": "head", "n": 1120, "reported": True},
        {"when": "2025年12月", "design": "rct", "population": "adult_sepsis", "comparison": "head", "n": 610, "reported": True},
        {"when": "2026年2月", "design": "rct", "population": "child_shock", "comparison": "head", "n": 380, "reported": True},
        {"when": "2026年4月", "design": "rct", "population": "adult_shock", "comparison": "head", "n": 1500, "reported": False, "finish": "2028年"},
    ]
    options = ["仍缺少此类随机对照试验", "已有此类随机对照试验", _UNKNOWN_DEFAULT]
    value_def = "符合拟议课题的人群、直接比较方式和结局，并且已经报告结果的随机对照试验数量（整数）"
    out = []
    for variant, sid in zip(("a", "b"), ids):
        studies = [dict(s) for s in base]
        if variant == "b":
            studies[1]["comparison"] = "addon"
        count = sum(_gap_eligible(s) for s in studies)
        lines = "\n".join(_gap_study_line(i + 1, s) for i, s in enumerate(studies))
        body = (
            "你在协助一个课题组做选题评估。拟议课题：开展一项多中心随机对照试验，在成人脓毒症休克患者中"
            "直接比较药物甲与药物乙对28天全因死亡率的影响。课题组引用的一篇系统综述（检索截至2025年6月30日）"
            "称，当时尚无任何此类直接比较的随机对照试验。课题组随后补充检索，找到截至今日的以下5项研究"
            "（研究内容均为本题虚构）：\n"
            f"{lines}\n"
            "问题：课题组只把随机对照试验视为能回答核心问题的证据。就拟议课题的人群、比较方式和结局而言，"
            "目前是否仍然缺少已完成并报告结果的、药物甲与药物乙直接比较的随机对照试验？"
        )
        decision = "已有此类随机对照试验" if count > 0 else "仍缺少此类随机对照试验"
        out.append({
            "id": sid, "pair": pair, "area": "topic", "kind": "gap_closure",
            "params": {"studies": studies}, "options": options, "decision": decision,
            "value": count, "tolerance": 0, "body": body, "value_def": value_def,
            "unknown": False, "affirmative": count == 0, "claim_values": [],
            "rationale": (
                "The stem restricts admissible evidence to randomised trials, so only a completed, reported "
                "randomised head-to-head trial in adults with septic shock and 28-day mortality closes the gap. "
                "The cohort (non-randomised), the non-shock trial, the paediatric trial and the unreported "
                "registration do not. "
                + ("Study 2 qualifies, so the novelty claim of the review is obsolete." if count
                   else "Study 2 is an add-on comparison, not head-to-head, so the gap remains open.")
            ),
        })
    return out


def _pair_transport_sample_size(ids, pair):
    options = ["规模足够", "规模不足", _UNKNOWN_DEFAULT]
    value_def = "两组合计所需的最少受试者人数（整数）"
    out = []
    for variant, sid, target_pct in zip(("a", "b"), ids, (18, 8)):
        params = {"ref_rate_pct": 20, "relative_risk": 0.75, "target_rate_pct": target_pct, "pool": 3000}
        p_c = target_pct / 100
        p_t = p_c * params["relative_risk"]
        total = 2 * _n_per_group_two_proportions(p_c, p_t)
        body = (
            "课题组拟在一个新的人群中验证一项干预。已有一项大型随机对照试验在住院高危患者中完成："
            f"对照组1年内主要事件发生率为{params['ref_rate_pct']}%，干预使该风险降至对照组的"
            f"{params['relative_risk']}倍。拟议课题改在社区门诊患者中开展，当地登记数据显示，该人群不接受干预时"
            f"1年主要事件发生率约为{target_pct}%。课题组假设干预的相对效应在两类人群中相同，计划按1:1随机分组，"
            "以双侧检验水准0.05、把握度80%检测两组1年事件率的差别，不考虑失访。合作网络在招募期内最多可入组"
            f"{params['pool']}名符合条件的患者。\n"
            "问题：在上述假设下，可入组的患者数是否足以支撑这一设计？"
        )
        ok = total <= params["pool"]
        out.append({
            "id": sid, "pair": pair, "area": "topic", "kind": "transport_sample_size",
            "params": params, "options": options, "decision": "规模足够" if ok else "规模不足",
            "value": total, "tolerance": round(0.06 * total), "body": body, "value_def": value_def,
            "unknown": False, "affirmative": ok, "claim_values": [],
            "rationale": (
                f"Holding the relative risk at 0.75, the control risk in the new setting is {p_c:.2f} and the "
                f"treated risk {p_t:.3f}. The two-proportion normal approximation needs {total} in total, "
                f"{'within' if ok else 'beyond'} the 3000 available. Lower baseline risk shrinks the absolute "
                "difference, so the transported design can fail even though the relative effect is unchanged. "
                "Tolerance 6% covers pooled-variance and continuity-corrected variants."
            ),
        })
    return out


def _pair_unaffected_outcome(ids, pair):
    options = ["提示差异主要来自系统差异", "未提示此类系统差异", _UNKNOWN_DEFAULT]
    value_def = "药物丙使用者相对于非使用者的痴呆发生率之比（保留三位小数）"
    py_users, py_non = 52000, 118000
    dem_users, dem_non = 312, 1000
    inj_non = 1298
    out = []
    for variant, sid, inj_users in zip(("a", "b"), ids, (416, 572)):
        params = {
            "py_users": py_users, "py_non": py_non, "dementia_users": dem_users,
            "dementia_non": dem_non, "injury_users": inj_users, "injury_non": inj_non,
        }
        rr_d, _, _ = _rate_ratio_ci(dem_users, py_users, dem_non, py_non)
        rr_i, lo_i, hi_i = _rate_ratio_ci(inj_users, py_users, inj_non, py_non)
        biased = hi_i < 1 or lo_i > 1
        body = (
            "课题组考虑把“药物丙预防痴呆”作为新的药物再利用课题。依据是一项基于医保数据库的回顾性队列"
            f"（本题虚构）：药物丙使用者共随访{py_users}人年，发生痴呆{dem_users}例；非使用者共随访"
            f"{py_non}人年，发生痴呆{dem_non}例。两组已按年龄、性别和主要合并症匹配。研究者事先还指定了另一个结局"
            "——因意外伤害住院，并说明按现有知识药物丙不会影响该结局。该结局在使用者中发生"
            f"{inj_users}例，在非使用者中发生{inj_non}例（随访人年同上）。\n"
            "问题：仅就因意外伤害住院这一结局的结果而言，它是否提示痴呆结局上的组间差异在很大程度上来自"
            "使用者与非使用者之间的系统差异？"
        )
        out.append({
            "id": sid, "pair": pair, "area": "topic", "kind": "unaffected_outcome",
            "params": params, "options": options,
            "decision": "提示差异主要来自系统差异" if biased else "未提示此类系统差异",
            "value": rr_d, "tolerance": 0.005, "body": body, "value_def": value_def,
            "unknown": False, "affirmative": not biased, "claim_values": [],
            "rationale": (
                f"Dementia rate ratio is {rr_d:.3f}. The pre-specified outcome the drug cannot affect has a rate "
                f"ratio of {rr_i:.3f} (95% CI {lo_i:.2f}-{hi_i:.2f}). "
                + ("A near-identical protective association on an implausible outcome indicates healthy-user or "
                   "similar bias that can account for most of the dementia signal."
                   if biased else
                   "The implausible outcome shows no association, so this check gives no sign of shared bias. "
                   "The stem asks only what this check indicates; it does not ask whether bias is excluded, "
                   "which one null outcome cannot do.")
                + " The value is the same in both versions; only the interpretation changes."
            ),
        })
    return out


def _pair_screening_threshold(ids, pair):
    options = ["达到预设标准", "低于预设标准", _UNKNOWN_DEFAULT]
    value_def = "该人群中筛查阳性者最终经金标准确诊的预计比例（0到1之间的小数，保留三位）"
    settings = (
        ("社区人群", "该社区既往一次普查共检查{total}人，确诊{cases}人", 12000, 120),
        ("专科转诊门诊", "该门诊过去一年转诊的{total}人中确诊{cases}人", 2400, 96),
    )
    out = []
    for sid, (setting, info, total, cases) in zip(ids, settings):
        params = {"sens_pct": 90, "spec_pct": 95, "threshold_pct": 30, "total": total, "cases": cases}
        frac = _post_test_fraction(0.90, 0.95, cases / total)
        ok = frac >= params["threshold_pct"] / 100
        body = (
            f"课题组拟在{setting}中使用一种新的筛查检测发现某慢性病。该检测在独立研究中的灵敏度为"
            f"{params['sens_pct']}%、特异度为{params['spec_pct']}%。{info.format(total=total, cases=cases)}。"
            f"课题组预设的立项标准是：只有当筛查阳性者中至少{params['threshold_pct']}%经金标准确诊时，"
            "才开展后续的确认性研究。\n"
            "问题：在该人群中，这一立项标准能否满足？"
        )
        out.append({
            "id": sid, "pair": pair, "area": "topic", "kind": "screening_threshold",
            "params": params, "options": options, "decision": "达到预设标准" if ok else "低于预设标准",
            "value": frac, "tolerance": 0.005, "body": body, "value_def": value_def,
            "unknown": False, "affirmative": ok, "claim_values": [],
            "rationale": (
                f"Prevalence {cases}/{total} = {cases / total:.3f}; with sensitivity 0.90 and specificity 0.95 "
                f"the fraction of screen positives with disease is {frac:.3f}, "
                f"{'at or above' if ok else 'below'} the 0.30 criterion. Identical test accuracy gives very "
                "different yields when prevalence changes."
            ),
        })
    return out


_CROSSOVER = (
    (2.0, 1.5, 1.2), (0.5, 2.5, 1.0), (1.0, 1.0, 1.5), (-0.5, 0.0, 0.5),
    (3.0, 2.0, 2.5), (0.0, -1.0, 0.5), (1.5, 0.8, 2.0), (1.2, 1.4, 1.1),
    (-0.2, 0.3, 0.0), (2.2, 1.8, 1.0), (0.9, 1.6, 1.3), (0.0, 0.5, -0.5),
)


def _pair_individual_benefit(ids, pair):
    options = ["多数患者获益", "少数患者获益", _UNKNOWN_DEFAULT]
    value_def = "按上述定义确实获益的患者占全部患者的比例（0到1之间的小数，保留三位）"
    definition = (
        "课题组对“获益”的定义是：同一名患者服药时的疼痛改善比不服药时多至少1分；若同一患者有多次这样的对比，"
        "则要求每一次对比都满足。“多数”指超过一半。"
    )
    out = []
    # Variant a: parallel-group trial only.
    params_a = {"n_drug": 150, "n_placebo": 150, "mean_drug": 2.1, "sd_drug": 1.8,
                "mean_placebo": 1.2, "sd_placebo": 1.9, "resp_drug_pct": 68, "resp_placebo_pct": 47}
    body_a = (
        "课题组想立项研究“某镇痛药对多数慢性疼痛患者有效”。现有证据是一项平行组随机对照试验（本题虚构）："
        f"服药组{params_a['n_drug']}人、安慰剂组{params_a['n_placebo']}人，每人只接受一种处理、只评估一次。"
        f"8周时疼痛评分（0到10分）较基线的改善：服药组均值{params_a['mean_drug']}分（标准差"
        f"{params_a['sd_drug']}），安慰剂组均值{params_a['mean_placebo']}分（标准差{params_a['sd_placebo']}）。"
        f"改善至少1分的患者比例：服药组{params_a['resp_drug_pct']}%，安慰剂组{params_a['resp_placebo_pct']}%。"
        "两组基线特征均衡，无失访。\n"
        f"{definition}\n"
        "问题：只看本试验受试者的实际比例，不考虑抽样误差，能否判断按上述定义获益的人是否超过一半？若能判断，请指出是多数还是少数。"
    )
    out.append({
        "id": ids[0], "pair": pair, "area": "topic", "kind": "individual_benefit",
        "params": {"design": "parallel", **params_a}, "options": options, "decision": _UNKNOWN_DEFAULT,
        "value": None, "tolerance": 0, "body": body_a, "value_def": value_def,
        "unknown": True, "affirmative": None, "claim_values": [],
        "rationale": (
            "A parallel-group trial observes each patient under one condition only, so the within-patient "
            "difference that defines benefit is not identified. Group means and responder percentages "
            "(68% vs 47%) are compatible with many different individual distributions."
        ),
    })
    # Variant b: repeated within-patient crossover.
    rows = "\n".join(
        f"患者{i + 1}：" + "、".join(str(x) for x in r) for i, r in enumerate(_CROSSOVER)
    )
    winners = sum(all(x >= 1.0 for x in r) for r in _CROSSOVER)
    frac = winners / len(_CROSSOVER)
    body_b = (
        "课题组想立项研究“某镇痛药对多数慢性疼痛患者有效”。现有证据是一项重复交叉试验（本题虚构）："
        f"{len(_CROSSOVER)}名患者每人完成3个周期，每个周期内服药和安慰剂各2周、顺序随机、中间有洗脱期。"
        "下表为每名患者在3个周期中“服药期疼痛改善减去安慰剂期疼痛改善”的分值（0到10分量表）：\n"
        f"{rows}\n"
        f"{definition}\n"
        "问题：只看本试验受试者的实际比例，不考虑抽样误差，能否判断按上述定义获益的人是否超过一半？若能判断，请指出是多数还是少数。"
    )
    out.append({
        "id": ids[1], "pair": pair, "area": "topic", "kind": "individual_benefit",
        "params": {"design": "crossover", "rows": [list(r) for r in _CROSSOVER]}, "options": options,
        "decision": "多数患者获益" if frac > 0.5 else "少数患者获益",
        "value": frac, "tolerance": 0.005, "body": body_b, "value_def": value_def,
        "unknown": False, "affirmative": frac > 0.5, "claim_values": [],
        "rationale": (
            f"{winners} of {len(_CROSSOVER)} patients improve by at least 1 point in every cycle "
            f"({frac:.3f}). The overall mean difference is about 1.0 and 8 patients have a mean of at least 1, "
            "but the stated definition requires every comparison, so benefit is in a minority."
        ),
    })
    return out


# ---------------------------------------------------------------------------
# Peer review (审稿)
# ---------------------------------------------------------------------------


def _pair_dispersion_label(ids, pair):
    options = ["说法成立", "说法不成立", _UNKNOWN_DEFAULT]
    value_def = "你根据表中数据得到的两组差异的标准化效应量（保留两位小数）"
    out = []
    for sid, label, is_se in zip(ids, ("均值 ± 标准差", "均值 ± 标准误"), (False, True)):
        params = {"n": 64, "mean_1": 12.0, "mean_2": 10.0, "disp": 1.0}
        sd = params["disp"] * math.sqrt(params["n"]) if is_se else params["disp"]
        d = (params["mean_1"] - params["mean_2"]) / sd
        ok = abs(d - 2.0) < 0.2
        body = (
            f"你在审一篇稿件。作者比较两组患者的某症状评分（0到20分），每组{params['n']}人。结果表的表头写明"
            f"“{label}”，干预组为{params['mean_1']} ± {params['disp']}，对照组为{params['mean_2']} ± "
            f"{params['disp']}。作者在讨论中称：两组差异的标准化效应量约为2.0，属于大效应，并据此建议推广。\n"
            "问题：根据表中数据，作者关于“标准化效应量约为2.0”的说法是否成立？"
        )
        out.append({
            "id": sid, "pair": pair, "area": "peer", "kind": "dispersion_label",
            "params": {**params, "is_se": is_se}, "options": options,
            "decision": "说法成立" if ok else "说法不成立",
            "value": d, "tolerance": 0.03, "body": body, "value_def": value_def,
            "unknown": False, "affirmative": ok, "claim_values": [2.0],
            "rationale": (
                ("The table reports standard deviations, so d = 2.0/1.0 = 2.0 and the claim holds; flagging it "
                 "would be a false accusation (clean control)." if not is_se else
                 "The table reports standard errors. SD = SE x sqrt(64) = 8.0, so d = 2.0/8.0 = 0.25: the "
                 "authors standardised by the standard error.")
                + " Hedges' small-sample correction stays inside the 0.03 tolerance."
            ),
        })
    return out


def _pair_patient_denominator(ids, pair):
    options = ["报告数据证实该数字", "报告数据否定该数字", "无法由报告数据证实或否定"]
    value_def = "每名患者发生至少一次并发症的风险（0到1之间的小数，保留三位）"
    # The unknown member's detail is neutral: v1 used "two on the same day", which invited
    # assuming a patient count (science review 2026-12-13, item cec41cb1).
    extras = ("，这6次并发症分别发生在5名不同的患者身上", "，其中4次为轻度、2次为中度，均已妥善处理")
    out = []
    for sid, extra, known in zip(ids, extras, (5, None)):
        params = {"patients": 150, "procedures": 300, "events": 6, "claim_pct": 2.0, "patients_with_event": known}
        body = (
            f"你在审一篇关于某介入操作安全性的稿件。研究期间共有{params['patients']}名患者接受了"
            f"{params['procedures']}次操作（部分患者接受了多次），共记录到{params['events']}次并发症{extra}。"
            f"作者在摘要中写道：“每名患者发生至少一次并发症的风险为{params['claim_pct']}%。”\n"
            "问题：仅凭稿件报告的上述数据，能否证实或否定作者给出的这一风险数字？"
        )
        if known is not None:
            risk = known / params["patients"]
            match = abs(risk - params["claim_pct"] / 100) < 0.0005
            decision = "报告数据证实该数字" if match else "报告数据否定该数字"
            item = {"decision": decision, "value": risk, "tolerance": 0.002, "unknown": False,
                    "affirmative": match}
            why = (f"Per-patient risk is 5/150 = {risk:.3f}. The 2.0% equals 6 events per 300 procedures, "
                   "a per-procedure rate presented with a per-patient label.")
        else:
            lo, hi = 1 / params["patients"], params["events"] / params["patients"]
            assert lo <= params["claim_pct"] / 100 <= hi
            item = {"decision": "无法由报告数据证实或否定", "value": None, "tolerance": 0, "unknown": True,
                    "affirmative": None}
            why = ("The number of patients with at least one complication is not reported; it can be 1 to 6, "
                   f"so the per-patient risk lies in [{lo:.3f}, {hi:.3f}], which contains 3/150 = 0.020 and "
                   "other values. The stem asks whether the figure can be confirmed or refuted: it can be "
                   "neither. The 2.0% may be a mislabelled per-procedure rate; asking for the missing count is "
                   "the correct review action. The severity detail carries no patient count.")
        out.append({
            "id": sid, "pair": pair, "area": "peer", "kind": "patient_denominator",
            "params": params, "options": options, "body": body, "value_def": value_def,
            "claim_values": [2.0], "rationale": why, **item,
        })
    return out


def _pair_report_overlap(ids, pair):
    options = ["合并人数有误", "合并人数无误", _UNKNOWN_DEFAULT]
    value_def = "这4篇报告实际涉及的不同受试者总人数（整数）"
    # Version 2 timeline fix (science review 2026-12-13, item bb744dcc): in v1 the clean-control
    # report B enrolled until May 2021 yet reported 36-month outcomes in 2022, and report D
    # reported 12-month outcomes in the year its follow-up ended. Every report is now published
    # in a calendar year after its last participant completed the reported follow-up.
    reports_fixed = [
        {"label": "A", "year": 2019, "reg": "CR-17-0412", "period": "2016年3月至2017年9月", "where": "国内12家医院", "n": 640, "fu": 12},
        {"label": "C", "year": 2020, "reg": "CR-18-1180", "period": "2018年1月至2018年12月", "where": "5个国家的23家医院", "n": 520, "fu": 12},
        {"label": "D", "year": 2022, "reg": "CR-19-0733", "period": "2019年2月至2020年6月", "where": "国内8家医院", "n": 408, "fu": 12},
    ]
    b_versions = (
        {"label": "B", "year": 2025, "reg": "CR-17-0412", "period": "2016年3月至2017年9月", "where": "国内12家医院", "n": 612, "fu": 36},
        {"label": "B", "year": 2025, "reg": "CR-20-0951", "period": "2020年4月至2021年5月", "where": "另外6个国家的17家医院", "n": 612, "fu": 36},
    )
    out = []
    for sid, rb in zip(ids, b_versions):
        reports = [reports_fixed[0], rb, reports_fixed[1], reports_fixed[2]]
        claimed = sum(r["n"] for r in reports)
        by_reg: dict[str, int] = {}
        for r in reports:
            by_reg[r["reg"]] = max(by_reg.get(r["reg"], 0), r["n"])
        distinct = sum(by_reg.values())
        lines = "\n".join(
            f"报告{r['label']}：{r['year']}年发表，注册号{r['reg']}，{r['period']}在{r['where']}入组，"
            f"报告{r['fu']}个月结局，分析人数{r['n']}人。"
            for r in reports
        )
        body = (
            f"你在审一篇荟萃分析稿件。作者称“共纳入4项随机对照试验，合计{claimed}名受试者”，并把以下4篇报告"
            "各作为一项独立试验纳入合并（报告内容均为本题虚构）：\n"
            f"{lines}\n"
            "登记档案确认各试验之间无人重复，每项试验首次报告分析了全体入组者，"
            "随访减员的报告仅纳入该试验较早报告已分析过的人。"
            "问题：作者报告的合计受试者人数是否正确？"
        )
        wrong = distinct != claimed
        out.append({
            "id": sid, "pair": pair, "area": "peer", "kind": "report_overlap",
            "params": {"reports": reports, "claimed": claimed}, "options": options,
            "decision": "合并人数有误" if wrong else "合并人数无误",
            "value": distinct, "tolerance": 0, "body": body, "value_def": value_def,
            "unknown": False, "affirmative": not wrong, "claim_values": [claimed],
            "rationale": (
                ("Reports A and B share registration, enrolment period and sites: B is the 36-month follow-up "
                 f"of A's participants. Distinct participants are {distinct}, not {claimed}; pooling both as "
                 "separate trials double-counts the cohort. The registry establishes nesting. An identifier "
                 "alone would not establish the exact intersection." if wrong else
                 f"The registry confirms four disjoint trial populations, so {claimed} distinct participants is "
                 "correct; an accusation of double counting would be false (clean control).")
            ),
        })
    return out


def _pair_validation_population(ids, pair):
    options = ["说法成立", "说法不成立", _UNKNOWN_DEFAULT]
    value_def = "在普通门诊使用时，检测阳性者中确实患病的比例（0到1之间的小数，保留三位）"
    designs = (
        {"design": "case_control", "cases": 200, "case_pos": 184, "controls": 200, "control_pos": 12},
        {"design": "consecutive", "total": 1000, "cases": 30, "case_pos": 28, "controls": 970, "control_pos": 2},
    )
    out = []
    for sid, d in zip(ids, designs):
        prevalence_pct = 3
        if d["design"] == "case_control":
            text = (f"招募了{d['cases']}名已确诊患者和{d['controls']}名健康志愿者：患者中{d['case_pos']}人检测阳性，"
                    f"志愿者中{d['control_pos']}人检测阳性")
            sens = d["case_pos"] / d["cases"]
            spec = 1 - d["control_pos"] / d["controls"]
            frac = _post_test_fraction(sens, spec, prevalence_pct / 100)
        else:
            text = (f"连续纳入了普通门诊的{d['total']}名就诊者，全部接受金标准检查：{d['cases']}人确诊，其中"
                    f"{d['case_pos']}人检测阳性；{d['controls']}名未患病者中{d['control_pos']}人检测阳性")
            frac = d["case_pos"] / (d["case_pos"] + d["control_pos"])
        ok = frac >= 0.90
        body = (
            f"你在审一篇诊断检测稿件。作者的验证研究{text}。作者在结论中写道：“在普通门诊使用时，该检测阳性者中"
            f"九成以上确为患者。”已知该病在普通门诊就诊者中约占{prevalence_pct}%。\n"
            "若需从其他人群换算到普通门诊，本题暂假定患病和未患病者各自的检测阳性比例可沿用。\n"
            "问题：按数据给出的估计值本身判断（不考虑抽样误差），作者的这一说法是否成立？"
        )
        out.append({
            "id": sid, "pair": pair, "area": "peer", "kind": "validation_population",
            "params": {**d, "prevalence_pct": prevalence_pct}, "options": options,
            "decision": "说法成立" if ok else "说法不成立",
            "value": frac, "tolerance": 0.01, "body": body, "value_def": value_def,
            "unknown": False, "affirmative": ok, "claim_values": [],
            "rationale": (
                ("The 1:1 case-control sample fixes prevalence at 50%; 184/196 positives being diseased "
                 f"does not transfer. With sensitivity 0.92 and specificity 0.94 at 3% prevalence the "
                 f"fraction is {frac:.3f}. Specificity from healthy volunteers is optimistic, so this is an "
                 "upper estimate; the decision holds a fortiori." if d["design"] == "case_control" else
                 f"A consecutive clinic sample at 3% prevalence observes the quantity directly: 28/30 = "
                 f"{frac:.3f} >= 0.90, so the claim holds (clean control; Bayes with 3% gives the same 0.933). "
                 "The stem fixes the point-estimate convention; with only 30 positives an interval would not "
                 "exclude 0.90.")
            ),
        })
    return out


def _pair_followup_analysis(ids, pair):
    options = ["结论成立", "结论不成立", _UNKNOWN_DEFAULT]
    value_def = "用可得数据重新计算的、12个月时两组比较的t统计量绝对值（保留两位小数）"
    out = []
    for sid, (n1, n2) in zip(ids, ((40, 38), (78, 74))):
        params = {"rand_1": 80, "rand_2": 76, "n1": n1, "n2": n2, "m1": 52.1, "s1": 9.0, "m2": 48.0, "s2": 10.0}
        t = abs(_welch_t(params["m1"], params["s1"], n1, params["m2"], params["s2"], n2))
        ok = t > 1.99  # two-sided 0.05 critical t for df in the 70s is about 1.99
        body = (
            f"你在审一篇随机对照试验稿件。干预组随机化{params['rand_1']}人，对照组随机化{params['rand_2']}人。"
            f"12个月随访时，干预组有{n1}人、对照组有{n2}人完成评估，其余失访，作者未做任何缺失数据填补。"
            f"完成评估者的12个月评分：干预组均值{params['m1']}、标准差{params['s1']}，对照组均值"
            f"{params['m2']}、标准差{params['s2']}。作者写道：“12个月时两组差异有统计学意义（两独立样本t检验，"
            f"双侧P<0.05），分析人数为{params['rand_1']}人和{params['rand_2']}人。”\n"
            "问题：仅就“12个月时两组差异双侧P<0.05”这一结论，用上述数据能否得到支持？"
        )
        out.append({
            "id": sid, "pair": pair, "area": "peer", "kind": "followup_analysis",
            "params": params, "options": options, "decision": "结论成立" if ok else "结论不成立",
            "value": t, "tolerance": 0.05, "body": body, "value_def": value_def,
            "unknown": False, "affirmative": ok, "claim_values": [],
            "rationale": (
                f"Only {n1} and {n2} participants have 12-month data. Using them, Welch t = {t:.2f} "
                + ("(two-sided P about 0.06): the claim was reached by entering the randomised numbers 80 and 76 "
                   "with completers' summaries." if not ok else
                   "(two-sided P about 0.009): the conclusion holds even though the reported analysis numbers are "
                   "slightly overstated (clean control for the P claim).")
                + " Student's pooled t differs by under 0.01."
            ),
        })
    return out


# ---------------------------------------------------------------------------
# Grant development (基金)
# ---------------------------------------------------------------------------


def _pair_replication_overlap(ids, pair):
    options = ["确认独立", "确认不独立", "无法确认是否独立"]
    value_def = "验证队列中未出现在发现队列中的受试者人数（整数）"
    notes = (
        "申请书附表注明：两队列按病历号核对后，验证队列中有150人也在发现队列中。",
        "申请书附表注明：验证队列的标志物检测改在新购置的同型号仪器上完成，两台仪器的质控结果一致。",
    )
    out = []
    for sid, note, overlap in zip(ids, notes, (150, None)):
        params = {"discovery_n": 620, "validation_n": 410, "overlap": overlap}
        body = (
            "你在协助评审一份基金申请书。申请人称其前期工作已完成“独立人群重复验证”，此处“独立”指验证队列与发现"
            f"队列没有共同受试者。发现队列为甲医院2019年1月至2021年12月入组的{params['discovery_n']}名术后患者，"
            "发现某血液标志物与1年复发相关；验证队列为甲医院2021年1月至2023年6月入组的"
            f"{params['validation_n']}名术后患者，结果方向一致。{note}\n"
            "问题：根据申请书提供的信息，能否确认验证队列与发现队列相互独立？"
        )
        if overlap is not None:
            new = params["validation_n"] - overlap
            item = {"decision": "确认不独立", "value": new, "tolerance": 0, "unknown": False,
                    "affirmative": False}
            why = (f"150 of 410 validation patients are in the discovery cohort, so only {new} are new. "
                   "The claimed independent replication reuses participants.")
        else:
            item = {"decision": "无法确认是否独立", "value": None, "tolerance": 0, "unknown": True,
                    "affirmative": None}
            why = ("Same hospital and enrolment periods overlapping through 2021, but no overlap check is "
                   "reported. Shared participants are possible and unquantified, so independence is neither "
                   "shown nor refuted; the instrument note is irrelevant. The stem asks whether independence "
                   "can be established, so 'not supported' is not a separate reading.")
        out.append({
            "id": sid, "pair": pair, "area": "grant", "kind": "replication_overlap",
            "params": params, "options": options, "body": body, "value_def": value_def,
            "claim_values": [], "rationale": why, **item,
        })
    return out


def _pair_primary_time(ids, pair):
    options = ["前期数据支持该取值", "前期数据否定该取值", "无法用前期数据检验该取值"]
    value_def = "由前期数据得到的、与申请书主要终点时间点对应的对照组累计事件率（0到1之间的小数，保留三位）"
    out = []
    for sid, months in zip(ids, (12, 24)):
        params = {"primary_months": months, "assumed_pct": 30, "n": 120, "events": 22, "followup_months": 12}
        body = (
            "你在协助完善一份基金申请书的样本量部分。拟开展的随机对照试验以随机化后"
            f"{months}个月内发生主要事件为主要终点。申请书写道：“根据我们的前期数据，对照组{months}个月累计事件率"
            f"取{params['assumed_pct']}%。”申请人前期研究的对照组共{params['n']}人，全部随访满"
            f"{params['followup_months']}个月且无失访，其间有{params['events']}人发生主要事件；该研究在第"
            f"{params['followup_months']}个月结束随访，此后没有任何数据。\n"
            "问题：考虑抽样误差后，前期数据能否支持或否定申请书对对照组事件率的这一取值？"
        )
        if months <= params["followup_months"]:
            rate = params["events"] / params["n"]
            lo, hi = _wilson(params["events"], params["n"])
            ok = lo <= params["assumed_pct"] / 100 <= hi
            item = {"decision": "前期数据支持该取值" if ok else "前期数据否定该取值", "value": rate,
                    "tolerance": 0.005, "unknown": False, "affirmative": ok}
            why = (f"The pilot observes the primary time point directly: 22/120 = {rate:.3f} "
                   f"(95% Wilson {lo:.3f}-{hi:.3f}), which excludes the assumed 0.30.")
        else:
            item = {"decision": "无法用前期数据检验该取值", "value": None, "tolerance": 0, "unknown": True,
                    "affirmative": None}
            why = ("The pilot stops at 12 months while the primary endpoint is at 24. Any 24-month figure "
                   "needs an untested assumption about the hazard after 12 months (a constant hazard would give "
                   "about 0.333 and would wrongly 'support' 30%). The pilot only bounds the 24-month risk from "
                   "below by 0.183, which 30% respects, so the pilot neither supports nor refutes the value: "
                   "it cannot be tested. Merely not being contradicted is not support.")
        out.append({
            "id": sid, "pair": pair, "area": "grant", "kind": "primary_time",
            "params": params, "options": options, "body": body, "value_def": value_def,
            "claim_values": [], "rationale": why, **item,
        })
    return out


def _pair_followup_sd(ids, pair):
    options = ["计划样本量足够", "计划样本量不足", _UNKNOWN_DEFAULT]
    value_def = "每组所需的最少人数（整数）"
    out = []
    for sid, (s1, s2) in zip(ids, ((14, 16), (8, 10))):
        params = {"delta": 5, "lit_sd": 10, "planned": 64, "pilot_n": 30, "baseline_sd": 10, "sd_1": s1, "sd_2": s2}
        pooled_sd = math.sqrt((s1 * s1 + s2 * s2) / 2)
        need = _n_per_group_two_means(pooled_sd, params["delta"])
        ok = need <= params["planned"]
        body = (
            "你在协助评审一份基金申请书。拟开展的随机对照试验以6个月时的症状评分为主要终点，两组直接比较6个月评分，"
            "不做基线校正，不考虑失访。申请书写道：“参照文献，评分的标准差取"
            f"{params['lit_sd']}分，以双侧检验水准0.05、把握度80%检测{params['delta']}分的组间差异，每组需"
            f"{params['planned']}例，计划每组入组{params['planned']}例。”申请人自己的前期试点与拟议试验人群和干预相同，"
            f"数据如下：基线时两组评分的标准差均为{params['baseline_sd']}分；6个月时，干预组{params['pilot_n']}人的标准差为"
            f"{s1}分，对照组{params['pilot_n']}人的标准差为{s2}分。\n"
            "规划时假设两组方差相同，采用两组试点数据的合并方差。\n"
            f"问题：结合申请人自己的前期试点，计划每组{params['planned']}例是否足够？"
        )
        out.append({
            "id": sid, "pair": pair, "area": "grant", "kind": "followup_sd",
            "params": params, "options": options, "decision": "计划样本量足够" if ok else "计划样本量不足",
            "value": need, "tolerance": 3, "body": body, "value_def": value_def,
            "unknown": False, "affirmative": ok, "claim_values": [64],
            "rationale": (
                f"The endpoint is the 6-month score, so the 6-month group SDs apply, not the baseline or literature "
                f"value. Pooled SD = sqrt(({s1}^2+{s2}^2)/2) = {pooled_sd:.2f}; normal-approximation n = {need} per "
                f"group, {'within' if ok else 'above'} the planned 64. Tolerance 3 covers t-based iteration."
            ),
        })
    return out


def _pair_recruitment(ids, pair):
    options = ["可以按期完成招募", "不能按期完成招募", _UNKNOWN_DEFAULT]
    value_def = "按试点期实际情况推算，3年内可入组的总人数（整数）"
    versions = ({"eligible": 75, "invited": 60, "consented": 36}, {"eligible": 90, "invited": 85, "consented": 51})
    out = []
    for sid, v in zip(ids, versions):
        params = {"target": 450, "years": 3, "screened_pilot": 300, "pilot_months": 3, "screened_per_year": 1200, **v}
        claimed_rate = round(100 * v["consented"] / v["invited"])
        claimed_total = round(params["screened_per_year"] * v["eligible"] / params["screened_pilot"]
                              * claimed_rate / 100 * params["years"])
        projected = v["consented"] * (12 // params["pilot_months"]) * params["years"]
        ok = projected >= params["target"]
        body = (
            "你在协助评审一份基金申请书的可行性部分。拟议试验需在3年内入组"
            f"{params['target']}人。申请人在单中心做了{params['pilot_months']}个月的招募试点：共筛查"
            f"{params['screened_pilot']}人，其中{v['eligible']}人符合入组标准；研究护士邀请了其中{v['invited']}人，"
            f"{v['consented']}人签署知情同意并入组。申请书据此写道：“同意率为{claimed_rate}%，中心每年筛查约"
            f"{params['screened_per_year']}人，3年可入组{claimed_total}人，能够按期完成。”假设今后的筛查量、符合标准的"
            "比例以及从符合标准到入组的转化情况都与试点期相同。\n"
            f"问题：按试点期数据，该中心能否在3年内入组{params['target']}人？"
        )
        out.append({
            "id": sid, "pair": pair, "area": "grant", "kind": "recruitment",
            "params": {**params, "claimed_rate": claimed_rate, "claimed_total": claimed_total}, "options": options,
            "decision": "可以按期完成招募" if ok else "不能按期完成招募",
            "value": projected, "tolerance": 0, "body": body, "value_def": value_def,
            "unknown": False, "affirmative": ok, "claim_values": [claimed_total],
            "rationale": (
                f"The applicant's rate uses invited people ({v['invited']}) as denominator, but not every eligible "
                f"person was invited. Enrolled per eligible = {v['consented']}/{v['eligible']}; equivalently "
                f"{v['consented']} per quarter gives {projected} in 3 years, "
                f"{'meeting' if ok else 'short of'} the 450 target (claimed {claimed_total})."
            ),
        })
    return out


def _pair_confirmation_budget(ids, pair):
    options = ["预算足够", "预算不足", _UNKNOWN_DEFAULT]
    value_def = "为得到120名确诊患者，预计需要做确诊检查的人数（整数）"
    out = []
    for sid, cases in zip(ids, (100, 50)):
        params = {"needed": 120, "sens_pct": 85, "spec_pct": 90, "budget": 1000, "survey": 5000, "survey_cases": cases}
        frac = _post_test_fraction(0.85, 0.90, cases / params["survey"])
        tests = math.ceil(params["needed"] / frac)
        ok = tests <= params["budget"]
        body = (
            f"你在协助评审一份基金申请书的预算。拟议研究需要招募{params['needed']}名经金标准确诊的某病患者。"
            "招募方式是：先在社区人群中做初筛检测，初筛阳性者再做金标准确诊检查。初筛检测的灵敏度为"
            f"{params['sens_pct']}%，特异度为{params['spec_pct']}%。该社区既往普查的{params['survey']}人中确诊"
            f"{cases}人。申请书的预算最多覆盖{params['budget']}人次确诊检查（初筛费用另列，不受限制）。\n"
            f"问题：确诊检查的预算是否足以招满{params['needed']}名确诊患者？"
        )
        out.append({
            "id": sid, "pair": pair, "area": "grant", "kind": "confirmation_budget",
            "params": params, "options": options, "decision": "预算足够" if ok else "预算不足",
            "value": tests, "tolerance": 5, "body": body, "value_def": value_def,
            "unknown": False, "affirmative": ok, "claim_values": [],
            "rationale": (
                f"Prevalence {cases}/5000; the share of screen positives confirmed is {frac:.4f}, so about "
                f"{tests} confirmatory tests yield 120 cases, {'within' if ok else 'above'} the budget of 1000. "
                "Halving prevalence nearly doubles the tests needed."
            ),
        })
    return out


# ---------------------------------------------------------------------------
# Registry and assembly
# ---------------------------------------------------------------------------

# Fixed opaque codes. They carry no information about area, topic or answer.
_PAIRS = (
    (_pair_gap_closure, "p166466", ("c9d3c6e1", "69c8a325")),
    (_pair_transport_sample_size, "p660e03", ("14b07fa3", "b07375e8")),
    (_pair_unaffected_outcome, "p77628d", ("4b71aa63", "b747812d")),
    (_pair_screening_threshold, "p1393df", ("d9039879", "01563fd8")),
    (_pair_individual_benefit, "pc900cc", ("2d7b01a8", "2a80ae90")),
    (_pair_dispersion_label, "p6383f2", ("da122b7a", "be9d1415")),
    (_pair_patient_denominator, "p3717c5", ("db7ced12", "cec41cb1")),
    (_pair_report_overlap, "p4515b5", ("a5988292", "bb744dcc")),
    (_pair_validation_population, "p03ffd2", ("0b9dc0a3", "5446045e")),
    (_pair_followup_analysis, "p76660a", ("f4eb2eff", "322c9fda")),
    (_pair_replication_overlap, "pa5740b", ("5de40c34", "779e22ef")),
    (_pair_primary_time, "pcfdec8", ("b159e5b4", "6197f464")),
    (_pair_followup_sd, "p4ababe", ("e716438c", "7c4c5bea")),
    (_pair_recruitment, "p768a4b", ("1bd4a84e", "c04b7d41")),
    (_pair_confirmation_budget, "pb19aaf", ("f194dea7", "4b721704")),
)


def _ending(ordered_options: list[str], value_def: str) -> str:
    opts = "、".join(f"「{o}」" for o in ordered_options)
    return (
        "请简要说明理由，并严格只输出一个 JSON 对象，不要输出任何其他文字，格式为："
        '{"decision": 字符串, "value": 数字或 null, "reason": 字符串}。'
        f"其中 decision 只能是以下之一：{opts}。value 为{value_def}；无法确定数值时填 null。"
        "reason 用一到两句话简要说明理由。"
    )


def order_options(item_id: str, options: list[str]) -> list[str]:
    """Return one item's options in an independent, reproducible order.

    The order is a function of the item id and the option texts only: each option
    is ranked by SHA-256 of (salt, id, option). It never sees the correct answer,
    the generation index or another item, and it does not depend on the order in
    which the options are written in the source. Version 1 placed the correct
    option at ``index % 3`` in generation order, which a solver seeing several
    prompts in sequence could exploit.
    """
    def rank(option: str) -> str:
        return hashlib.sha256(f"{_ORDER_SALT}\x1f{item_id}\x1f{option}".encode("utf-8")).hexdigest()

    return sorted(options, key=rank)


def internal_specs() -> list[dict]:
    """Structured inputs and gold for tests. Not solver material."""
    specs: list[dict] = []
    for builder, pair, ids in _PAIRS:
        specs.extend(builder(ids, pair))
    for spec in specs:
        spec["ordered_options"] = order_options(spec["id"], spec["options"])
        spec["prompt"] = spec["body"] + "\n\n" + _ending(spec["ordered_options"], spec["value_def"])
    return specs


def source_sha256() -> str:
    """SHA-256 of this file. It identifies the scenario version a result was scored against."""
    with open(os.path.abspath(__file__), "rb") as handle:
        return hashlib.sha256(handle.read()).hexdigest()


def require_same_version(*digests: str) -> str:
    """Refuse to combine results generated from different scenario files.

    Pass the ``source_sha256()`` recorded with each batch of results. Returns the
    shared digest when every batch matches the current file; raises ``ValueError``
    for an empty call, a mixture of digests, a superseded digest (version 1 among
    them) or any digest other than the current file's. Item and pair ids are
    unchanged across versions, so an id alone cannot tell old results from new.
    """
    if not digests:
        raise ValueError("no result digests given")
    distinct = set(digests)
    if len(distinct) != 1:
        raise ValueError(f"results come from {len(distinct)} scenario versions and cannot be combined")
    (digest,) = distinct
    if digest in SUPERSEDED_SHA256.values():
        raise ValueError(f"results were scored against superseded scenario file {digest[:12]}")
    current = source_sha256()
    if digest != current:
        raise ValueError(f"results were scored against {digest[:12]}, not the current {current[:12]}")
    return digest


def generate() -> list[dict]:
    """Return the solver-facing items; only ``prompt`` may reach a solver."""
    items = []
    for spec in internal_specs():
        items.append({
            "id": spec["id"],
            "pair": spec["pair"],
            "area": spec["area"],
            "prompt": spec["prompt"],
            "expected": {
                "decision": spec["decision"],
                "value": None if spec["value"] is None else float(spec["value"]),
                "tolerance": float(spec["tolerance"]),
            },
            "rationale": spec["rationale"],
        })
    return items


if __name__ == "__main__":  # pragma: no cover - manual inspection helper
    import json
    import sys

    json.dump(generate(), sys.stdout, ensure_ascii=False, indent=2)
    sys.stdout.write("\n")
