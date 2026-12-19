"""How many screened reactions are signals under each published criterion, and under all of them.

The report's signal flag is the union of two rules (ROR lower bound above 1, or
the Evans PRR/chi-square criterion), the most sensitive and the least specific
way to call a signal. When a panel of up to 100 candidate PTs is screened, the
reader cannot tell a robust signal from a screening hit unless the report says
how many PTs were screened and how many pass the stricter, shrinkage-based
criteria as well. This module counts exactly that, from the rows the report
already prints, with no new statistics:

* ``ror025``: ROR 95% CI lower bound > 1 with at least 3 cases (EMA screening);
* ``evans``: PRR >= 2, Yates chi-square >= 4, at least 3 cases (Evans et al. 2001);
* ``ic025``: IC025 > 0 (Noren et al. 2013);
* ``eb05``: EB05 >= 2 (DuMouchel 1999).

``union_rule`` is what the report flags (``SignalRow.is_signal``). Pooled
endpoint rows and non-reaction PTs are not part of the screened set.
"""

from __future__ import annotations

import math
from typing import Any

from safety_agent.analysis.models import AnalysisResult, SignalRow
from safety_agent.analysis.top_pt_filter import REACTION
from safety_agent.signals.rules import DEFAULT_CRITERIA

#: Only the criteria below are counted; the thresholds are the ones the rule and the
#: literature fix, repeated in the output so a reader can check them.
EB05_THRESHOLD = 2.0
IC025_THRESHOLD = 0.0
CRITERION_KEYS = ("ror025", "evans", "ic025", "eb05")


def _cases(a: float) -> int:
    """Reports behind a cell: a Haldane 0.5 never counts as a case."""
    return int(a) if a == int(a) else int(a - 0.5)


def row_criteria(row: SignalRow) -> dict[str, bool | None]:
    """Which criteria one row meets; None when the value needed is missing or not finite."""
    cases_ok = _cases(row.a) >= DEFAULT_CRITERIA.min_cases

    def finite(value: float | None) -> bool:
        return value is not None and math.isfinite(value)

    evans: bool | None
    if not (finite(row.prr) and finite(row.chi2_yates)):
        evans = None
    else:
        evans = cases_ok and row.prr >= DEFAULT_CRITERIA.prr_gte and row.chi2_yates >= DEFAULT_CRITERIA.chi2_gte
    return {
        "ror025": cases_ok and row.ror_ci95_lower > DEFAULT_CRITERIA.ror_ci_lower_gt if finite(row.ror_ci95_lower) else None,
        "evans": evans,
        "ic025": row.ic025 > IC025_THRESHOLD if finite(row.ic025) else None,
        "eb05": row.eb05 >= EB05_THRESHOLD if finite(row.eb05) else None,
    }


def signal_concordance(result: AnalysisResult) -> dict[str, Any]:
    """The concordance block for one finished analysis (JSON-ready)."""
    screened_rows = [r for r in result.signals if r.source != "user-pooled" and r.pt_category == REACTION]
    set_aside = [r for r in result.signals if r.source != "user-pooled" and r.pt_category != REACTION]
    per_row = [(row, row_criteria(row)) for row in screened_rows]
    counts = {key: sum(1 for _, met in per_row if met[key] is True) for key in CRITERION_KEYS}
    unavailable = {key: sum(1 for _, met in per_row if met[key] is None) for key in CRITERION_KEYS}
    all_four = sum(1 for _, met in per_row if all(met[key] is True for key in CRITERION_KEYS))
    union = sum(1 for row in screened_rows if row.is_signal)
    union_only = sum(
        1 for row, met in per_row
        if row.is_signal and not all(met[key] is True for key in CRITERION_KEYS)
    )
    live = result.data_source != "frozen_faers"
    return {
        "screened": len(screened_rows),
        "screened_by_source": {
            "user-specified": sum(1 for r in screened_rows if r.source == "user-specified"),
            "top-pt": sum(1 for r in screened_rows if r.source == "top-pt"),
        },
        "set_aside_non_reactions": len(set_aside),
        "counts": {"union_rule": union, **counts, "all_four": all_four},
        "union_only": union_only,
        "unavailable": {k: v for k, v in unavailable.items() if v},
        "thresholds": {
            "min_cases": DEFAULT_CRITERIA.min_cases,
            "ror_ci95_lower_gt": DEFAULT_CRITERIA.ror_ci_lower_gt,
            "prr_gte": DEFAULT_CRITERIA.prr_gte,
            "chi2_yates_gte": DEFAULT_CRITERIA.chi2_gte,
            "ic025_gt": IC025_THRESHOLD,
            "eb05_gte": EB05_THRESHOLD,
        },
        "multiplicity_adjusted": False,
        # EB05 on the live tier comes from the default, unfitted prior.
        "eb05_prior": "fitted" if result.gps_prior_fitted else "default_unfitted",
        "dedup_tier": dedup_tier(result),
        "assessed": len(screened_rows) > 0,
    }


def dedup_tier(result: AnalysisResult) -> dict[str, str]:
    """Which case-level deduplication the counts carry: the snapshot's, or none for live openFDA."""
    if result.data_source == "frozen_faers":
        return {
            "tier": "frozen_faers",
            "deduplication": result.snapshot_deduplication or "unrecorded",
            "label_zh": f"冻结 FAERS 快照,已按病例去重({result.snapshot_deduplication or '去重规则未记录'})",
        }
    return {
        "tier": "openfda_live",
        "deduplication": "none",
        "label_zh": "openFDA live,无病例级去重(同一病例由多家厂商上报时可能被重复计数)",
    }


def concordance_sentence(block: dict[str, Any]) -> str:
    """One generated sentence (Chinese, the report's language) from a concordance block."""
    if not block.get("assessed"):
        return "本次没有可用于一致性判断的反应 PT(未筛查任何 PT),不作信号稳健性判断。"
    c = block["counts"]
    src = block["screened_by_source"]
    sentence = (
        f"本次共筛查 {block['screened']} 个反应 PT(用户指定 {src['user-specified']} 个、自动 top PT {src['top-pt']} 个):"
        f"满足 ROR 下限>1 且 n≥3 的 {c['ror025']} 个,满足 Evans 标准的 {c['evans']} 个,"
        f"IC025>0 的 {c['ic025']} 个,EB05≥2 的 {c['eb05']} 个;四项同时满足的 {c['all_four']} 个。"
        f"本报告的「信号」按 ROR 或 Evans 任一满足(并集规则)判定,共 {c['union_rule']} 个,"
        f"其中 {block['union_only']} 个未同时获得 IC025 与 EB05 的支持,应视为筛查命中而非稳健信号。"
        "上述计数未做多重比较校正。"
    )
    missing = block.get("unavailable") or {}
    if missing:
        sentence += " 个别指标缺失,未计入满足数:" + "、".join(f"{k} {v} 个" for k, v in missing.items()) + "。"
    return sentence
