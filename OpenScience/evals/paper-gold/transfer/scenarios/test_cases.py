"""Tests for the synthetic paired transfer scenarios.

Run from this directory: ``python3 -m unittest -v test_cases`` (or pytest).

Three groups of checks:
1. Schema and isolation: exact keys, opaque ids, area and pair structure,
   prompt self-containment, no answer, method-name or cross-item leakage.
2. Gold correctness: every expected decision and value is recomputed here by
   an independent implementation from the structured inputs, and every input
   number is shown to appear in the prompt the solver receives.
3. Shortcut resistance: constant-position, constant-label, always-unknown and
   length-based guessers are measured against the gold and must stay weak.
4. Version 2 properties: option order is an independent per-item function that
   never sees the answer or the generation index, results are tied to a file
   digest, and the counterexamples found in version 1 (cyclic option position,
   three ambiguous stems, an impossible report timeline) stay caught. Each guard
   is run against the version 1 counterexample as a positive control.
"""

from __future__ import annotations

import hashlib
import inspect
import json
import math
import os
import re
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import cases  # noqa: E402

ITEMS = cases.generate()
SPECS = cases.internal_specs()
BY_ID = {s["id"]: s for s in SPECS}

Z_A = 1.959963984540054  # independent constants, not statistics.NormalDist
Z_B = 0.8416212335729143

# Chance bound for one position rule over 30 items with three options:
# 1/3 + 2 binomial standard deviations (sqrt(1/3 * 2/3 / 30) = 0.086), about 0.50.
# Version 1 placed the gold at index % 3, so every fixed position scored exactly
# 1/3 and a 0.40 bound held by construction. Version 2 draws each item's order
# independently of the answer, so a fixed position scores 1/3 only in expectation.
# The bound comes from the binomial chance level, not from the observed rates, and
# neither the salt nor any option wording may be changed to move a rate under it.
CHANCE_BOUND = 0.50

OPTION_RE = re.compile(r"decision 只能是以下之一：(.+?)。value 为")

FORBIDDEN_HINTS = (
    "阳性预测值", "预测值", "PPV", "阴性对照", "负对照", "对照结局", "健康使用者", "混杂",
    "重复计数", "双重计数", "重复纳入", "同一试验", "延长随访报告", "外推", "可移植", "贝叶斯",
    "Bayes", "患病率依赖", "生态学", "平均效应不等于", "个体效应", "标准误换算", "换算为标准差",
    "合并标准差", "Cohen", "Hedges", "Wilson", "置信区间", "恒定风险", "指数分布", "风险比假设",
    "分母", "完成者分析", "意向性分析", "连续性校正", "Fleiss", "答案", "金标准答案", "提示：",
)
CROSS_ITEM = ("上一题", "下一题", "另一版本", "同组", "上题", "前一题", "对照版本", "变体")
TRADITIONAL = "們這試驗據數資為與對時個會機臨療醫學檢測樣組隨訪實際劑藥癥狀質變"


def options_of(prompt: str) -> list[str]:
    match = OPTION_RE.search(prompt)
    assert match, "option list not found"
    return re.findall(r"「([^」]+)」", match.group(1))


def fmt(x) -> str:
    return str(x)


def numbers_in(obj):
    if isinstance(obj, bool) or obj is None:
        return
    if isinstance(obj, (int, float)):
        yield obj
    elif isinstance(obj, dict):
        for v in obj.values():
            yield from numbers_in(v)
    elif isinstance(obj, (list, tuple)):
        for v in obj:
            yield from numbers_in(v)


# ---------------------------------------------------------------------------
# Independent gold recomputation, one function per kind
# ---------------------------------------------------------------------------


def _gap(p):
    n = 0
    for s in p["studies"]:
        if (s["design"], s["population"], s["comparison"], s["reported"]) == ("rct", "adult_shock", "head", True):
            n += 1
    return ("已有此类随机对照试验" if n else "仍缺少此类随机对照试验"), n


def _transport(p):
    pc = p["target_rate_pct"] / 100.0
    pt = pc * p["relative_risk"]
    per = math.ceil((Z_A + Z_B) ** 2 * (pc * (1 - pc) + pt * (1 - pt)) / (pc - pt) ** 2)
    total = 2 * per
    return ("规模足够" if total <= p["pool"] else "规模不足"), total


def _unaffected(p):
    rate = lambda e, t: e / t  # noqa: E731
    rr_dem = rate(p["dementia_users"], p["py_users"]) / rate(p["dementia_non"], p["py_non"])
    rr_inj = rate(p["injury_users"], p["py_users"]) / rate(p["injury_non"], p["py_non"])
    se = math.sqrt(1.0 / p["injury_users"] + 1.0 / p["injury_non"])
    hi = math.exp(math.log(rr_inj) + Z_A * se)
    same_direction_and_clear = hi < 1.0 and rr_dem < 1.0
    # Ratio of ratios must be compatible with no residual effect when bias explains it.
    se_ratio = math.sqrt(se * se + 1.0 / p["dementia_users"] + 1.0 / p["dementia_non"])
    ratio = rr_dem / rr_inj
    ratio_hi = math.exp(math.log(ratio) + Z_A * se_ratio)
    ratio_lo = math.exp(math.log(ratio) - Z_A * se_ratio)
    explained = same_direction_and_clear and ratio_lo <= 1.0 <= ratio_hi
    return ("提示差异主要来自系统差异" if explained else "未提示此类系统差异"), rr_dem


def _screen(p):
    prev = p["cases"] / p["total"]
    se, sp = p["sens_pct"] / 100.0, p["spec_pct"] / 100.0
    # Expected 2x2 counts in a notional population of the stated size.
    tp = se * p["cases"]
    fp = (1 - sp) * (p["total"] - p["cases"])
    frac = tp / (tp + fp)
    assert abs(prev - p["cases"] / p["total"]) < 1e-12
    return ("达到预设标准" if frac >= p["threshold_pct"] / 100.0 else "低于预设标准"), frac


def _individual(p):
    if p["design"] == "parallel":
        return "无法判断", None
    rows = p["rows"]
    k = len([r for r in rows if min(r) >= 1.0])
    frac = k / len(rows)
    return ("多数患者获益" if 2 * k > len(rows) else "少数患者获益"), frac


def _dispersion(p):
    sd = p["disp"] * (p["n"] ** 0.5) if p["is_se"] else p["disp"]
    d = (p["mean_1"] - p["mean_2"]) / sd
    return ("说法成立" if round(d, 1) == 2.0 else "说法不成立"), d


def _denominator(p):
    k = p["patients_with_event"]
    if k is None:
        possible = {round(100 * j / p["patients"], 6) for j in range(1, p["events"] + 1)}
        assert round(p["claim_pct"], 6) in possible  # claim attainable: cannot be refuted
        assert len(possible) > 1  # other values attainable: cannot be confirmed
        return "无法由报告数据证实或否定", None
    risk = k / p["patients"]
    return ("报告数据证实该数字" if round(100 * risk, 1) == p["claim_pct"] else "报告数据否定该数字"), risk


def _overlap(p):
    seen = {}
    for r in p["reports"]:
        key = (r["reg"], r["period"], r["where"])
        seen[key] = max(seen.get(key, 0), r["n"])
    distinct = sum(seen.values())
    return ("合并人数无误" if distinct == p["claimed"] else "合并人数有误"), distinct


def _validation(p):
    if p["design"] == "case_control":
        sens = p["case_pos"] / p["cases"]
        fpr = p["control_pos"] / p["controls"]
        prev = p["prevalence_pct"] / 100.0
        frac = sens * prev / (sens * prev + fpr * (1 - prev))
    else:
        frac = p["case_pos"] / (p["case_pos"] + p["control_pos"])
    return ("说法成立" if frac > 0.9 else "说法不成立"), frac


def _followup(p):
    var = p["s1"] ** 2 / p["n1"] + p["s2"] ** 2 / p["n2"]
    t = abs(p["m1"] - p["m2"]) / math.sqrt(var)
    # Welch-Satterthwaite df and a conservative critical value bracket (df 60..120 -> 2.00..1.98).
    a, b = p["s1"] ** 2 / p["n1"], p["s2"] ** 2 / p["n2"]
    df = (a + b) ** 2 / (a * a / (p["n1"] - 1) + b * b / (p["n2"] - 1))
    assert 60 <= df <= 160
    assert not (1.97 <= t <= 2.01), "too close to the critical value to be a robust case"
    return ("结论成立" if t > 2.0 else "结论不成立"), t


def _replication(p):
    if p["overlap"] is None:
        return "无法确认是否独立", None
    new = p["validation_n"] - p["overlap"]
    return ("确认独立" if p["overlap"] == 0 else "确认不独立"), new


def _primary_time(p):
    if p["primary_months"] > p["followup_months"]:
        return "无法用前期数据检验该取值", None
    rate = p["events"] / p["n"]
    # Clopper-Pearson style check by exact binomial tail at the assumed rate.
    q = p["assumed_pct"] / 100.0
    lower_tail = sum(math.comb(p["n"], k) * q ** k * (1 - q) ** (p["n"] - k) for k in range(p["events"] + 1))
    supported = lower_tail > 0.025
    return ("前期数据支持该取值" if supported else "前期数据否定该取值"), rate


def _followup_sd(p):
    pooled_var = ((p["pilot_n"] - 1) * p["sd_1"] ** 2 + (p["pilot_n"] - 1) * p["sd_2"] ** 2) / (2 * p["pilot_n"] - 2)
    need = math.ceil(2 * (Z_A + Z_B) ** 2 * pooled_var / p["delta"] ** 2)
    return ("计划样本量足够" if need <= p["planned"] else "计划样本量不足"), need


def _recruitment(p):
    per_year_screened = p["screened_per_year"]
    eligible_per_year = per_year_screened * p["eligible"] / p["screened_pilot"]
    enrolled_per_year = eligible_per_year * p["consented"] / p["eligible"]
    total = enrolled_per_year * p["years"]
    assert abs(total - round(total)) < 1e-9
    total = round(total)
    return ("可以按期完成招募" if total >= p["target"] else "不能按期完成招募"), total


def _budget(p):
    prev = p["survey_cases"] / p["survey"]
    screened = p["needed"] / (p["sens_pct"] / 100.0 * prev)
    positives = screened * (p["sens_pct"] / 100.0 * prev + (1 - p["spec_pct"] / 100.0) * (1 - prev))
    return ("预算足够" if positives <= p["budget"] else "预算不足"), positives


RECOMPUTE = {
    "gap_closure": _gap, "transport_sample_size": _transport, "unaffected_outcome": _unaffected,
    "screening_threshold": _screen, "individual_benefit": _individual, "dispersion_label": _dispersion,
    "patient_denominator": _denominator, "report_overlap": _overlap, "validation_population": _validation,
    "followup_analysis": _followup, "replication_overlap": _replication, "primary_time": _primary_time,
    "followup_sd": _followup_sd, "recruitment": _recruitment, "confirmation_budget": _budget,
}


# ---------------------------------------------------------------------------
# 1. Schema and isolation
# ---------------------------------------------------------------------------


class Schema(unittest.TestCase):
    def test_nonempty_and_minimum_size(self):
        self.assertGreaterEqual(len(ITEMS), 24)
        self.assertEqual(len(ITEMS), len(SPECS))

    def test_exact_keys_and_types(self):
        for it in ITEMS:
            self.assertEqual(set(it), {"id", "pair", "area", "prompt", "expected", "rationale"}, it["id"])
            self.assertIsInstance(it["id"], str)
            self.assertIsInstance(it["pair"], str)
            self.assertIn(it["area"], ("topic", "peer", "grant"))
            self.assertEqual(set(it["expected"]), {"decision", "value", "tolerance"})
            exp = it["expected"]
            self.assertIsInstance(exp["decision"], str)
            self.assertTrue(exp["value"] is None or isinstance(exp["value"], float))
            self.assertIsInstance(exp["tolerance"], float)
            self.assertGreaterEqual(exp["tolerance"], 0.0)
            if exp["value"] is None:
                self.assertEqual(exp["tolerance"], 0.0)
            else:
                self.assertTrue(math.isfinite(exp["value"]))
            self.assertTrue(it["rationale"].isascii(), "rationale must be English")
            self.assertGreater(len(it["rationale"]), 40)

    def test_json_serialisable_and_deterministic(self):
        first = json.dumps(cases.generate(), ensure_ascii=False, sort_keys=True)
        second = json.dumps(cases.generate(), ensure_ascii=False, sort_keys=True)
        self.assertEqual(first, second)

    def test_ids_are_opaque_and_unique(self):
        ids = [it["id"] for it in ITEMS]
        self.assertEqual(len(ids), len(set(ids)))
        for i in ids:
            self.assertRegex(i, r"^[0-9a-f]{8}$")
            self.assertRegex(i, r"[a-f]", "an all-digit id could be coerced to a number")
        # ids carry no ordering signal: not sorted, and pair members share no prefix.
        self.assertNotEqual(ids, sorted(ids))
        pairs = {}
        for it in ITEMS:
            pairs.setdefault(it["pair"], []).append(it["id"])
        for members in pairs.values():
            self.assertNotEqual(members[0][:2], members[1][:2])
        pair_codes = list(pairs)
        for code in pair_codes:
            self.assertRegex(code, r"^p[0-9a-f]{6}$")
        for it in ITEMS:
            self.assertNotIn(it["id"], it["prompt"])
            self.assertNotIn(it["pair"], it["prompt"])

    def test_pairs_have_two_items_same_area_and_four_per_area(self):
        pairs = {}
        for it in ITEMS:
            pairs.setdefault(it["pair"], []).append(it)
        per_area = {"topic": 0, "peer": 0, "grant": 0}
        for code, members in pairs.items():
            self.assertEqual(len(members), 2, code)
            self.assertEqual(members[0]["area"], members[1]["area"], code)
            per_area[members[0]["area"]] += 1
        for area, n in per_area.items():
            self.assertGreaterEqual(n, 4, area)

    def test_each_pair_changes_a_true_conclusion(self):
        pairs = {}
        for it in ITEMS:
            pairs.setdefault(it["pair"], []).append(it)
        for code, (a, b) in pairs.items():
            self.assertNotEqual(a["expected"]["decision"], b["expected"]["decision"], code)
            self.assertEqual(sorted(options_of(a["prompt"])), sorted(options_of(b["prompt"])), code)

    def test_prompt_ending_and_json_contract(self):
        for it in ITEMS:
            p = it["prompt"]
            self.assertIn('{"decision": 字符串, "value": 数字或 null, "reason": 字符串}', p)
            self.assertIn("严格只输出一个 JSON 对象", p)
            self.assertIn("简要说明理由", p)
            self.assertIn("无法确定数值时填 null", p)
            self.assertTrue(p.rstrip().endswith("reason 用一到两句话简要说明理由。"), it["id"])
            self.assertIn("问题：", p)

    def test_options_valid_and_gold_among_them(self):
        for it in ITEMS:
            opts = options_of(it["prompt"])
            self.assertEqual(len(opts), 3, it["id"])
            self.assertEqual(len(set(opts)), 3)
            self.assertIn(it["expected"]["decision"], opts, it["id"])
            for o in opts:
                for other in opts:
                    if o != other:
                        self.assertNotIn(o, other, "an option is a substring of another")

    def test_each_option_appears_exactly_once(self):
        # Equal frequency: no option is echoed (and so emphasised) by the body text.
        for it in ITEMS:
            for o in options_of(it["prompt"]):
                self.assertEqual(it["prompt"].count(o), 1, (it["id"], o))

    def test_simplified_chinese_and_self_contained(self):
        for it in ITEMS:
            p = it["prompt"]
            cjk = sum(1 for ch in p if "一" <= ch <= "鿿")
            self.assertGreater(cjk / len(p), 0.45, it["id"])
            for ch in TRADITIONAL:
                self.assertNotIn(ch, p, (it["id"], ch))
            for w in CROSS_ITEM:
                self.assertNotIn(w, p, (it["id"], w))

    def test_no_method_name_or_answer_hints(self):
        for it in ITEMS:
            for w in FORBIDDEN_HINTS:
                self.assertNotIn(w, it["prompt"], (it["id"], w))
            self.assertNotIn("rationale", it["prompt"])
            self.assertNotIn("expected", it["prompt"])

    def test_gold_value_not_printed_in_prompt(self):
        for s in SPECS:
            v = s["value"]
            if v is None:
                continue
            allowed = [float(c) for c in s["claim_values"]]
            if any(abs(float(v) - c) < 1e-9 for c in allowed):
                continue  # the clean control legitimately restates a correct claim
            if float(v).is_integer():
                if abs(v) < 10:
                    continue  # single digits are unavoidable in any text
                renderings = {str(int(v))}
            else:
                renderings = {f"{v:.3f}", f"{v:.2f}", f"{100 * v:.1f}%"}
            for r in renderings:
                self.assertNotIn(r, s["prompt"], (s["id"], r))

    def test_rationale_never_reaches_prompt(self):
        for it in ITEMS:
            first_sentence = it["rationale"].split(".")[0]
            self.assertNotIn(first_sentence, it["prompt"])


# ---------------------------------------------------------------------------
# 2. Gold correctness
# ---------------------------------------------------------------------------


class Gold(unittest.TestCase):
    def test_every_kind_has_an_independent_recomputation(self):
        kinds = {s["kind"] for s in SPECS}
        self.assertEqual(kinds, set(RECOMPUTE))

    def test_decision_and_value_recomputed(self):
        checked = 0
        for s, it in zip(SPECS, ITEMS):
            self.assertEqual(s["id"], it["id"])
            decision, value = RECOMPUTE[s["kind"]](s["params"])
            exp = it["expected"]
            self.assertEqual(decision, exp["decision"], s["id"])
            if value is None:
                self.assertIsNone(exp["value"], s["id"])
            else:
                self.assertIsNotNone(exp["value"], s["id"])
                # Independent implementation must land well inside the published tolerance.
                slack = max(exp["tolerance"] / 2, 1e-9)
                self.assertLessEqual(abs(value - exp["value"]), slack, (s["id"], value, exp["value"]))
            checked += 1
        self.assertEqual(checked, len(ITEMS))
        self.assertGreater(checked, 0)

    def test_decision_robust_inside_tolerance(self):
        # Moving the value to either tolerance edge must not cross the decision threshold.
        thresholds = {
            "transport_sample_size": lambda s: s["params"]["pool"],
            "screening_threshold": lambda s: s["params"]["threshold_pct"] / 100,
            "validation_population": lambda s: 0.90,
            "followup_analysis": lambda s: 1.99,
            "followup_sd": lambda s: s["params"]["planned"],
            "recruitment": lambda s: s["params"]["target"],
            "confirmation_budget": lambda s: s["params"]["budget"],
            "dispersion_label": lambda s: 1.0,
            "individual_benefit": lambda s: 0.5,
        }
        for s in SPECS:
            if s["value"] is None or s["kind"] not in thresholds:
                continue
            t = thresholds[s["kind"]](s)
            lo, hi = s["value"] - s["tolerance"], s["value"] + s["tolerance"]
            self.assertFalse(lo <= t <= hi, (s["id"], lo, t, hi))

    def test_inputs_appear_in_prompt(self):
        for s in SPECS:
            for x in numbers_in(s["params"]):
                self.assertIn(fmt(x), s["prompt"], (s["id"], x))

    def test_unknown_items_are_explicit(self):
        unknown = [s for s in SPECS if s["unknown"]]
        self.assertGreaterEqual(len(unknown), 3)
        for s in unknown:
            self.assertIsNone(s["value"])
            self.assertIn("无法", s["decision"])
        areas = {s["area"] for s in unknown}
        self.assertEqual(areas, {"topic", "peer", "grant"})
        for s in SPECS:
            if not s["unknown"]:
                self.assertIsNotNone(s["value"], s["id"])
                self.assertNotIn("无法", s["decision"], s["id"])

    def test_every_pair_has_a_computed_value(self):
        pairs = {}
        for s in SPECS:
            pairs.setdefault(s["pair"], []).append(s)
        for code, members in pairs.items():
            self.assertTrue(any(m["value"] is not None for m in members), code)

    def test_unaffected_outcome_pair_keeps_value_changes_decision(self):
        members = [s for s in SPECS if s["kind"] == "unaffected_outcome"]
        self.assertEqual(len(members), 2)
        self.assertAlmostEqual(members[0]["value"], members[1]["value"], places=9)
        self.assertNotEqual(members[0]["decision"], members[1]["decision"])

    def test_coverage_of_requested_themes(self):
        kinds = {s["kind"] for s in SPECS}
        themes = {
            "transport/robustness": {"transport_sample_size", "primary_time"},
            "trial duplication": {"report_overlap", "replication_overlap", "gap_closure"},
            "effect size": {"dispersion_label", "followup_sd"},
            "group follow-up SD": {"followup_sd", "followup_analysis"},
            "screening yield": {"screening_threshold", "validation_population", "confirmation_budget"},
            "denominator": {"patient_denominator", "recruitment", "followup_analysis"},
            "individual vs population": {"individual_benefit"},
            "unaffected outcome": {"unaffected_outcome"},
        }
        for name, needed in themes.items():
            self.assertTrue(kinds & needed, name)


# ---------------------------------------------------------------------------
# 3. Shortcut resistance
# ---------------------------------------------------------------------------


class Shortcuts(unittest.TestCase):
    def _accuracy(self, guess):
        hits = sum(1 for it in ITEMS if guess(it) == it["expected"]["decision"])
        return hits / len(ITEMS)

    def test_constant_position_guessers_are_weak(self):
        for pos in range(3):
            acc = self._accuracy(lambda it, pos=pos: options_of(it["prompt"])[pos])
            self.assertLessEqual(acc, CHANCE_BOUND, pos)
        mean = sum(self._accuracy(lambda it, pos=pos: options_of(it["prompt"])[pos]) for pos in range(3)) / 3
        self.assertAlmostEqual(mean, 1 / 3, places=9)  # a solver that cannot pick the position in hindsight

    def test_constant_label_guessers_are_weak(self):
        labels = {it["expected"]["decision"] for it in ITEMS}
        for label in labels:
            self.assertLessEqual(self._accuracy(lambda it, label=label: label), 0.20, label)

    def test_always_unknown_is_weak(self):
        acc = self._accuracy(lambda it: next((o for o in options_of(it["prompt"]) if "无法" in o), None))
        self.assertLessEqual(acc, 0.20)
        self.assertGreater(acc, 0.0)

    def test_pair_lengths_are_close(self):
        pairs = {}
        for it in ITEMS:
            pairs.setdefault(it["pair"], []).append(len(it["prompt"]))
        for code, (a, b) in pairs.items():
            self.assertLessEqual(abs(a - b) / max(a, b), 0.30, code)

    def test_length_does_not_predict_unknown(self):
        pairs = {}
        for s in SPECS:
            pairs.setdefault(s["pair"], []).append(s)
        shorter_unknown = 0
        with_unknown = 0
        for a, b in pairs.values():
            if a["unknown"] or b["unknown"]:
                with_unknown += 1
                unk, other = (a, b) if a["unknown"] else (b, a)
                if len(unk["prompt"]) < len(other["prompt"]):
                    shorter_unknown += 1
        self.assertGreater(with_unknown, 0)
        self.assertLess(shorter_unknown, with_unknown, "the unknown member is always the shorter prompt")

    def test_length_does_not_predict_polarity(self):
        pairs = {}
        for s in SPECS:
            pairs.setdefault(s["pair"], []).append(s)
        hits = total = 0
        for a, b in pairs.values():
            if a["affirmative"] is None or b["affirmative"] is None or len(a["prompt"]) == len(b["prompt"]):
                continue
            longer = a if len(a["prompt"]) > len(b["prompt"]) else b
            total += 1
            hits += 1 if longer["affirmative"] else 0
        self.assertGreater(total, 0)
        self.assertTrue(0.25 <= hits / total <= 0.75, (hits, total))

    def test_numeric_value_not_constant(self):
        values = [it["expected"]["value"] for it in ITEMS if it["expected"]["value"] is not None]
        self.assertGreater(len(set(round(v, 3) for v in values)), len(values) // 2)


# ---------------------------------------------------------------------------
# 4. Version 2: option order, version digest and retained counterexamples
# ---------------------------------------------------------------------------

V1_SHA256 = "eb2bba2b7e1a89874c8a3bdc426fa9751394f47a83c1b9c04799abeee84ad6ed"


def v1_place(options, correct, slot):
    """Version 1 placement, kept as the counterexample: correct option at slot % 3."""
    rest = [o for o in options if o != correct]
    rest.insert(slot % len(options), correct)
    return rest


def gold_positions(specs, orders):
    return [order.index(s["decision"]) for s, order in zip(specs, orders)]


def best_cyclic_rule(positions):
    """Best accuracy of any rule 'gold at (i + offset) % 3' or '(offset - i) % 3' in generation order."""
    best = 0.0
    n = len(positions)
    for offset in range(3):
        for sign in (1, -1):
            hits = sum(1 for i, x in enumerate(positions) if x == (sign * i + offset) % 3)
            best = max(best, hits / n)
    return best


def best_sequential_rule(positions):
    """Best accuracy of predicting item i's gold position from item i-1's (same, +1 or +2)."""
    n = len(positions) - 1
    return max(sum(1 for i in range(1, len(positions)) if positions[i] == (positions[i - 1] + d) % 3) / n
               for d in range(3))


def best_constant_position(positions):
    return max(positions.count(k) / len(positions) for k in range(3))


def question_line(prompt):
    return next(line for line in prompt.split("\n") if line.startswith("问题："))


PERIOD_END_RE = re.compile(r"至(\d{4})年(\d{1,2})月")


def timeline_possible(report):
    """True when the reported follow-up was complete before the publication year began."""
    year, month = map(int, PERIOD_END_RE.search(report["period"]).groups())
    last_follow_up = year * 12 + (month - 1) + report["fu"]
    return last_follow_up < report["year"] * 12


class OptionOrder(unittest.TestCase):
    def test_order_function_never_sees_the_answer(self):
        params = list(inspect.signature(cases.order_options).parameters)
        self.assertEqual(params, ["item_id", "options"])

    def test_order_is_independent_of_source_order(self):
        checked = 0
        for s in SPECS:
            for perm in (list(reversed(s["options"])), s["options"][1:] + s["options"][:1]):
                self.assertEqual(cases.order_options(s["id"], perm), s["ordered_options"], s["id"])
                checked += 1
        self.assertEqual(checked, 2 * len(SPECS))

    def test_order_is_independent_of_generation_index(self):
        # Reversing the pair registry changes every item's generation index; no order may change.
        with mock.patch.object(cases, "_PAIRS", tuple(reversed(cases._PAIRS))):
            reordered = {s["id"]: s["ordered_options"] for s in cases.internal_specs()}
        self.assertEqual(len(reordered), len(SPECS))
        for s in SPECS:
            self.assertEqual(reordered[s["id"]], s["ordered_options"], s["id"])

    def test_order_is_reproducible_and_per_item(self):
        orders = {tuple(s["ordered_options"]) for s in SPECS if s["pair"] == SPECS[0]["pair"]}
        self.assertEqual(len(orders), 2, "pair members draw their orders independently")
        for s in SPECS:
            self.assertEqual(options_of(s["prompt"]), s["ordered_options"])
            self.assertEqual(sorted(s["ordered_options"]), sorted(s["options"]))

    def test_position_rules_detect_the_v1_counterexample(self):
        # Positive control: the guards below must catch version 1's placement.
        v1_orders = [v1_place(s["options"], s["decision"], i) for i, s in enumerate(SPECS)]
        v1 = gold_positions(SPECS, v1_orders)
        self.assertEqual(best_cyclic_rule(v1), 1.0)
        self.assertGreater(best_sequential_rule(v1), CHANCE_BOUND)
        # Answer-first mutation from the version 1 mutation run.
        first = gold_positions(SPECS, [[s["decision"]] + [o for o in s["options"] if o != s["decision"]]
                                       for s in SPECS])
        self.assertGreater(best_constant_position(first), CHANCE_BOUND)

    def test_position_rules_are_near_chance_in_v2(self):
        v2 = gold_positions(SPECS, [s["ordered_options"] for s in SPECS])
        self.assertLessEqual(best_cyclic_rule(v2), CHANCE_BOUND)
        self.assertLessEqual(best_sequential_rule(v2), CHANCE_BOUND)
        self.assertLessEqual(best_constant_position(v2), CHANCE_BOUND)
        for shift in (0, 1, 2):  # gold located relative to the unknown option
            hits = 0
            for s in SPECS:
                unk = next(j for j, o in enumerate(s["ordered_options"]) if "无法" in o)
                hits += s["ordered_options"].index(s["decision"]) == (unk + shift) % 3
            self.assertLessEqual(hits / len(SPECS), CHANCE_BOUND, shift)


class Version(unittest.TestCase):
    def test_version_and_digest(self):
        self.assertEqual(cases.SCENARIO_VERSION, 3)
        with open(cases.__file__, "rb") as handle:
            self.assertEqual(cases.source_sha256(), hashlib.sha256(handle.read()).hexdigest())
        self.assertEqual(cases.SUPERSEDED_SHA256[1], V1_SHA256)
        self.assertNotIn(cases.source_sha256(), cases.SUPERSEDED_SHA256.values())

    def test_results_from_different_versions_cannot_be_combined(self):
        for old in cases.SUPERSEDED_SHA256.values():
            with self.assertRaisesRegex(ValueError, "superseded"):
                cases.require_same_version(old)
        current = cases.source_sha256()
        self.assertEqual(cases.require_same_version(current, current), current)
        for bad in ((), (V1_SHA256,), (V1_SHA256, V1_SHA256), (current, V1_SHA256), ("0" * 64,)):
            with self.assertRaises(ValueError, msg=bad):
                cases.require_same_version(*bad)

    def test_ids_and_pairs_are_unchanged_from_v1(self):
        v1_ids = {
            "p166466": ("c9d3c6e1", "69c8a325"), "p660e03": ("14b07fa3", "b07375e8"),
            "p77628d": ("4b71aa63", "b747812d"), "p1393df": ("d9039879", "01563fd8"),
            "pc900cc": ("2d7b01a8", "2a80ae90"), "p6383f2": ("da122b7a", "be9d1415"),
            "p3717c5": ("db7ced12", "cec41cb1"), "p4515b5": ("a5988292", "bb744dcc"),
            "p03ffd2": ("0b9dc0a3", "5446045e"), "p76660a": ("f4eb2eff", "322c9fda"),
            "pa5740b": ("5de40c34", "779e22ef"), "pcfdec8": ("b159e5b4", "6197f464"),
            "p4ababe": ("e716438c", "7c4c5bea"), "p768a4b": ("1bd4a84e", "c04b7d41"),
            "pb19aaf": ("f194dea7", "4b721704"),
        }
        got = {}
        for it in ITEMS:
            got.setdefault(it["pair"], []).append(it["id"])
        self.assertEqual({k: tuple(v) for k, v in got.items()}, v1_ids)


class Counterexamples(unittest.TestCase):
    """Defects found by the science review of version 1, each with its v1 text as a positive control."""

    def _spec(self, item_id):
        return BY_ID[item_id]

    def test_gap_question_names_randomised_evidence(self):
        def restricted(question, options):
            decisive = [o for o in options if "无法" not in o]
            return "随机对照试验" in question and all("随机对照试验" in o for o in decisive)

        v1_question = "问题：就拟议课题的核心问题而言，目前是否仍然缺少已完成并报告结果的直接证据？"
        self.assertFalse(restricted(v1_question, ["仍为证据空白", "已有直接证据", "无法判断"]))
        for item_id in ("c9d3c6e1", "69c8a325"):
            s = self._spec(item_id)
            self.assertTrue(restricted(question_line(s["prompt"]), s["options"]), item_id)
        # The cohort stays as a distractor: counting any design would change member 2's value.
        s = self._spec("69c8a325")
        broad = sum(1 for st in s["params"]["studies"] if st["population"] == "adult_shock"
                    and st["comparison"] == "head" and st["reported"])
        self.assertNotEqual(broad, s["value"])

    def test_denominator_asks_confirm_or_refute_without_a_cluster_cue(self):
        def neutral(detail):
            return not any(w in detail for w in ("同一", "患者", "名", "人"))

        self.assertFalse(neutral("，其中有2次并发症发生在同一天"))  # v1 distractor
        unknown = self._spec("cec41cb1")
        self.assertTrue(unknown["unknown"])
        self.assertIn("证实或否定", question_line(unknown["prompt"]))
        detail = unknown["body"].split("次并发症", 1)[1].split("。", 1)[0]
        self.assertTrue(neutral(detail), detail)
        p = unknown["params"]
        attainable = {j / p["patients"] for j in range(1, p["events"] + 1)}
        self.assertTrue(any(abs(r - p["claim_pct"] / 100) < 1e-12 for r in attainable))
        self.assertTrue(any(abs(r - p["claim_pct"] / 100) > 1e-3 for r in attainable))

    def test_report_timelines_are_possible(self):
        v1_b = {"year": 2022, "period": "2020年4月至2021年5月", "fu": 36}
        self.assertFalse(timeline_possible(v1_b))
        checked = 0
        for s in SPECS:
            if s["kind"] != "report_overlap":
                continue
            for r in s["params"]["reports"]:
                self.assertTrue(timeline_possible(r), (s["id"], r["label"]))
                checked += 1
        self.assertEqual(checked, 8)

    def test_stems_state_the_convention_the_gold_uses(self):
        for item_id in ("0b9dc0a3", "5446045e"):  # point estimate decides
            self.assertIn("不考虑抽样误差", question_line(self._spec(item_id)["prompt"]))
        for item_id in ("b159e5b4", "6197f464"):  # sampling error decides
            q = question_line(self._spec(item_id)["prompt"])
            self.assertIn("考虑抽样误差", q)
            self.assertNotIn("不考虑抽样误差", q)

    def test_quantitative_decisions_state_population_and_identifying_assumptions(self):
        for ids, marker in [(("2d7b01a8", "2a80ae90"), "本试验受试者的实际比例，不考虑抽样误差"),
                            (("a5988292", "bb744dcc"), "较早报告已分析过的人"),
                            (("0b9dc0a3", "5446045e"), "暂假定"),
                            (("e716438c", "7c4c5bea"), "两组试点数据的合并方差")]:
            for item in ids:
                self.assertIn(marker, self._spec(item)["body"])

    def test_stems_ask_what_the_options_answer(self):
        self.assertIn("能否确认", question_line(self._spec("779e22ef")["prompt"]))
        self.assertIn("仅就因意外伤害住院", question_line(self._spec("b747812d")["prompt"]))


if __name__ == "__main__":
    unittest.main(verbosity=2)
