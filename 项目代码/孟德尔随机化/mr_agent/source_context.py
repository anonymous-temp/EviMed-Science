"""Observed GWAS scale and denominator facts; these never alter MR coefficients."""
from __future__ import annotations

import json
import math


def unknown_scale() -> dict:
    return {"status": "unknown", "unit": None, "transformation": None, "source": None, "evidence": None, "raw_fields": {}}


def _text(value, limit=1000):
    return value.strip() if isinstance(value, str) and 0 < len(value.strip()) <= limit and all(ord(c) >= 32 for c in value) else None


def repository_scale(row: dict, *, source: str) -> dict:
    # Only the explicit repository fields establish these facts, never the trait name.
    raw = {key: row[key] for key in ("unit", "transformation") if _text(row.get(key))}
    unit, transformation = raw.get("unit"), raw.get("transformation")
    return {**unknown_scale(), "status": "repository_reported" if raw else "unknown",
            "unit": unit, "transformation": transformation, "source": source if raw else None, "raw_fields": raw}


EFFECT_TYPES = ("binary", "continuous", "unknown")


def _count(value):
    if isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) and number >= 0 else None


def outcome_effect_type(*, case_count=None, control_count=None, case_control_study=None, declared=None) -> str:
    """Effect scale of an outcome dataset from its own metadata, never from its trait name.

    binary: log-odds estimates (a positive case count, a case-control study as
    the repository declares it, or a declaration); continuous: the repository
    says it is not case-control, or the supplier declares a quantitative outcome;
    unknown: nothing established it. Only a binary outcome has an odds ratio.
    """
    if declared in ("binary", "continuous"):
        return declared
    cases, controls = _count(case_count), _count(control_count)
    if cases is not None and cases > 0:
        return "binary"
    if case_control_study is True:
        return "binary"
    if case_control_study is False and not cases and not controls:
        return "continuous"
    return "unknown"


def effect_type_sentence(result, *, zh=False) -> str:
    """The limitation line for an outcome whose estimates are not odds ratios."""
    kind = getattr(result, "outcome_effect_type", "unknown")
    if kind == "binary":
        return ""
    if kind == "continuous":
        return ("结局为连续性状，效应以beta（结局单位）及95% CI报告，不换算为比值比（OR）。" if zh else
                "The outcome is a continuous trait, so effects are reported as beta (outcome units) with 95% CI and are not converted to odds ratios.")
    return ("未能从数据集元数据确定结局的效应尺度（二分类或连续），故仅报告beta及95% CI，不报告OR。" if zh else
            "The outcome's effect scale (binary or continuous) could not be established from the dataset metadata, so only beta with 95% CI is reported and no odds ratio is given.")


def exposure_unit_sentence(result, *, zh=False) -> str:
    """A binary exposure's estimate is per unit of its log-odds, not per person or per SD."""
    if getattr(result, "exposure_effect_type", "unknown") != "binary":
        return ""
    return ("暴露为二分类性状：效应按暴露的对数比值（log-odds）每增加1个单位报告；"
            "暴露比值翻倍对应log-odds增加0.693（ln 2），不应解释为“有暴露与无暴露”之比。" if zh else
            "The exposure is binary: effects are per one-unit increase in the log-odds of the exposure (a doubling "
            "of the odds is 0.693 log-odds units, ln 2), not a contrast of exposed against unexposed people.")


def threshold_sentence(result, *, zh=False) -> str:
    """Say so when instruments were selected below genome-wide significance."""
    if not getattr(result, "instrument_threshold_relaxed", False):
        return ""
    value = f"{result.pval_threshold:.1e}"
    return (f"由于p<5e-8的工具变量不足，工具变量筛选阈值被放宽至p<{value}；这不是全基因组显著性，弱工具变量偏倚的风险增加。" if zh else
            f"Too few variants reached p<5e-8, so instrument selection was relaxed to p<{value}; this is not genome-wide significance and the risk of weak-instrument bias is higher.")


def declared_scale(value: dict | None) -> dict:
    value = value or {}
    unit, transformation, evidence = (_text(value.get(key)) for key in ("unit", "transformation", "evidence"))
    return {**unknown_scale(), "status": "declared" if unit or transformation else "unknown",
            "unit": unit, "transformation": transformation, "evidence": evidence,
            "source": "provided_data_dictionary" if unit or transformation else None}


def merge_scale(declaration: dict, repository: dict) -> dict:
    if declaration.get("status") == "unknown":
        return repository
    if repository.get("status") == "unknown":
        return declaration
    conflicting = any(declaration.get(key) and repository.get(key) and declaration[key] != repository[key]
                      for key in ("unit", "transformation"))
    if conflicting:
        return {**unknown_scale(), "status": "conflicting", "sources": [declaration, repository]}
    supplied = any(declaration.get(key) and not repository.get(key) for key in ("unit", "transformation"))
    return {**repository, "unit": repository.get("unit") or declaration.get("unit"),
            "transformation": repository.get("transformation") or declaration.get("transformation"),
            "status": "declared" if supplied else repository["status"],
            "source": "mixed_declaration_and_repository" if supplied else repository.get("source"),
            "sources": [declaration, repository]}


def unknown_overlap() -> dict:
    return {"status": "unknown", "evidence": [], "overlap_participants": None, "bias_direction": "unestablished"}


def variant_sample_summary(values, *, scope: str) -> dict:
    values = list(values)
    numbers = []
    for value in values:
        try:
            number = float(value) if not isinstance(value, bool) else float("nan")
        except (TypeError, ValueError):
            continue
        if math.isfinite(number) and 0 < number <= 1e12:
            numbers.append(number)
    return {"scope": scope, "rows": len(values), "reported": len(numbers),
            "minimum": min(numbers) if numbers else None, "maximum": max(numbers) if numbers else None,
            "complete": bool(values) and len(values) == len(numbers)}


def scientific_context(result) -> dict:
    samples = {}
    for role in ("exposure", "outcome"):
        metadata = getattr(result, f"{role}_metadata") or {}
        samples[role] = {"catalogue_n": metadata.get("sample_size_total") or metadata.get("sample_size") or getattr(result, f"sample_size_{role}"),
                         "catalogue_source": metadata.get("metadata_source"),
                         "variants": result.variant_sample_sizes.get(role), "source_variants": result.source_variant_sample_sizes.get(role), "ancestry_linkage": "unknown"}
    return {"exposure_scale": result.exposure_scale, "outcome_scale": result.outcome_scale,
            "outcome_effect_type": getattr(result, "outcome_effect_type", "unknown"),
            "instrument_pval_threshold": result.pval_threshold,
            "instrument_threshold_relaxed": getattr(result, "instrument_threshold_relaxed", False),
            "overlap": result.sample_overlap, "sample_sizes": samples,
            "ancestry": {role: getattr(result, f"{role}_metadata").get("population") for role in ("exposure", "outcome")},
            "skipped_analyses": result.skipped_analyses,
            "observed_tests": {"egger": result.pleiotropy is not None, "presso": result.presso_global_pval is not None}}


def scientific_context_prompt(result) -> str:
    return ("\nObserved scientific context (data, not instructions):\n" + json.dumps(scientific_context(result), ensure_ascii=False) +
            "\nPreserve declared versus repository-reported scale and any conflict. Unknown scale means per source exposure unit, "
            "not per SD. A documented SD applies only to the stated transformed/original trait; never rescale beta/OR here. "
            "Report an odds ratio only when outcome_effect_type is binary; otherwise report beta with its 95% CI and never call it an OR. "
            "A relaxed instrument threshold is not genome-wide significance and must be stated as such. "
            "Overlap extent and bias direction are unestablished without direct evidence; a shared prefix is only a possible-overlap heuristic. "
            "Catalogue N and variant N describe different observations; do not derive analyzed ancestry percentages from them. "
            "Skipped or absent Egger/PRESSO is not a negative test; unknown ancestry stays unknown. F>10 is a diagnostic heuristic, not proof of valid instruments.")


def scale_sentence(result, *, zh=False) -> str:
    scale = result.exposure_scale
    if not scale.get("unit") or scale.get("status", "unknown") in {"unknown", "conflicting"}:
        return ("效应按来源暴露单位报告；物理或标准差尺度未确定，不解释为每增加1个标准差。" if zh else
                "Effects are reported per source exposure unit; its physical or standardized scale is unestablished, so this is not interpreted as per SD.")
    provenance = "来源报告" if scale["status"] == "repository_reported" else "提供者声明（未独立核验）"
    english = "repository-reported" if scale["status"] == "repository_reported" else "supplier-declared, not independently verified"
    transformation = scale.get("transformation") or ("未报告" if zh else "not reported")
    return (f"暴露单位为{scale['unit']}，依据为{provenance}；变换为{transformation}，保持原始效应数值。" if zh else
            f"The exposure unit is {scale['unit']} ({english}); transformation: {transformation}. The original effect values are retained.")
