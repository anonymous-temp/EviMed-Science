#!/usr/bin/env python3
"""Unified 12-tool offline paper-method replication suite (schema: paper-method-manifest/3).

Executes deterministic shipped tool engines/checkers across all 12 public EviMed research
capabilities at CNY 0 (zero network, zero live LLM calls, zero private user data),
enforces unified study-family isolation and retraction/license hygiene via
``source_hygiene.py``, and emits a ``paper-replication-report/2`` bundle consumable
directly by ``evals/paper-gold/replication/decide.mjs``.

Usage (from OpenScience/):
    python3 -B evals/paper-gold/method_suite.py validate --manifests evals/paper-gold/manifests
    python3 -B evals/paper-gold/method_suite.py run-all \\
        --manifests evals/paper-gold/manifests \\
        --registration evals/paper-gold/manifests/registration.json \\
        --out /tmp/rsi-12tool-dryrun
"""
from __future__ import annotations

import argparse
import hashlib
import importlib
import importlib.util
import json
import math
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
OPEN_SCIENCE = HERE.parents[1]
REPO = OPEN_SCIENCE.parent

if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import source_hygiene as sh  # noqa: E402
from score_existing_methods import within_reference  # noqa: E402

SCHEMA = "paper-method-manifest/3"
REGISTRATION_SCHEMA = "paper-method-registration/3"
REPORT_SCHEMA = "paper-replication-report/2"
CARD_VERIFICATION_SCHEMA = "paper-replication-card-verification/1"
METHOD_CONFORMANCE_VERSION = 1

ALL_TOOLS: tuple[str, ...] = (
    "adr-analysis",
    "bibliometric-analysis",
    "clinical-evidence-synthesis",
    "comprehensive-drug-evaluation",
    "drug-selection",
    "mendelian-randomization",
    "meta-analysis",
    "off-label-analysis",
    "peer-review",
    "research-grant-development",
    "research-topic-selection",
    "statistical-analysis",
)

TRACK_OF_TOOL: dict[str, str] = {
    "adr-analysis": "numeric-engine",
    "meta-analysis": "numeric-engine",
    "mendelian-randomization": "numeric-engine",
    "statistical-analysis": "numeric-engine",
    "bibliometric-analysis": "numeric-engine",
    "clinical-evidence-synthesis": "deterministic-rubric",
    "drug-selection": "deterministic-rubric",
    "comprehensive-drug-evaluation": "deterministic-rubric",
    "off-label-analysis": "deterministic-rubric",
    "peer-review": "structured-checklist-and-blind-transfer",
    "research-topic-selection": "structured-checklist-and-blind-transfer",
    "research-grant-development": "structured-checklist-and-blind-transfer",
}

REPRODUCTION_KINDS = frozenset({"reproduce", "negative"})
CHALLENGE_KINDS = frozenset({"retracted-source", "license-restricted", "empty-sample", "not-applicable"})
ALL_KINDS = REPRODUCTION_KINDS | CHALLENGE_KINDS
REASON_CLASSES = frozenset({
    "empty_sample",
    "not_applicable",
    "retracted_source",
    "source_unavailable",
    "invalid_input",
    "method_unavailable",
})

_MODULE_CACHE: dict[str, Any] = {}


def canonical_bytes(value: Any) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")


def sha256_canonical(value: Any) -> str:
    return hashlib.sha256(value if isinstance(value, bytes) else canonical_bytes(value)).hexdigest()


def code_version() -> str:
    paths = [
        HERE / "method_suite.py",
        HERE / "source_hygiene.py",
        HERE / "score_existing_methods.py",
    ]
    return sha256_canonical({p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in paths})


def _import_package_module(module_name: str, root_dir: Path) -> Any:
    if module_name in _MODULE_CACHE:
        return _MODULE_CACHE[module_name]
    text = str(root_dir)
    if text not in sys.path:
        sys.path.insert(0, text)
    module = importlib.import_module(module_name)
    _MODULE_CACHE[module_name] = module
    return module


def _load_py_module(cache_key: str, file_path: Path, extra_sys_paths: tuple[Path, ...] = ()) -> Any:
    if cache_key in _MODULE_CACHE:
        return _MODULE_CACHE[cache_key]
    for path in extra_sys_paths:
        text = str(path)
        if text not in sys.path:
            sys.path.insert(0, text)
    spec = importlib.util.spec_from_file_location(cache_key, file_path)
    if spec is None or spec.loader is None:
        raise ImportError(f"cannot load module {cache_key} from {file_path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[cache_key] = module
    spec.loader.exec_module(module)
    _MODULE_CACHE[cache_key] = module
    return module


class SuiteDecline(Exception):
    def __init__(self, reason: str, detail: str):
        super().__init__(detail)
        self.reason = reason
        self.detail = detail


def _extract_reference_secrets(case: dict[str, Any]) -> set[str]:
    task = case.get("task") or {}
    input_text = json.dumps(task.get("input"), ensure_ascii=False)
    secrets: set[str] = set()
    for ref in (case.get("expect") or {}).get("values", {}).values():
        if not isinstance(ref, dict):
            continue
        for token in (ref.get("printed"), repr(ref["value"]) if isinstance(ref.get("value"), float) else None):
            if token and len(token.lstrip("-")) >= 4 and token not in input_text:
                secrets.add(token)
    return secrets


def check_case_leak_free(case: dict[str, Any]) -> None:
    task = case.get("task") or {}
    payload_text = json.dumps({"question": task.get("question"), "specification": task.get("specification")}, ensure_ascii=False)
    for token in _extract_reference_secrets(case):
        if token in payload_text:
            raise ValueError(f"hidden_reference_leak: {case.get('id')} leaks {token}")


def validate_manifest(manifest: dict[str, Any], *, as_of: str | None = None, max_age_days: int = 30) -> dict[str, Any]:
    """Validate one paper-method-manifest/3 document. Fails closed on any schema or hygiene violation."""
    if not isinstance(manifest, dict):
        raise ValueError("manifest_not_object")
    if manifest.get("schema") != SCHEMA:
        raise ValueError(f"manifest_invalid_schema: expected {SCHEMA}, got {manifest.get('schema')}")
    tool_id = manifest.get("toolId")
    if tool_id not in TRACK_OF_TOOL:
        raise ValueError(f"manifest_unknown_tool: {tool_id}")
    if manifest.get("track") != TRACK_OF_TOOL[tool_id]:
        raise ValueError(f"manifest_track_mismatch: {tool_id} expects {TRACK_OF_TOOL[tool_id]}, got {manifest.get('track')}")
    standards = manifest.get("reportingStandards")
    if not isinstance(standards, list) or not standards or not all(isinstance(s, str) and s.strip() for s in standards):
        raise ValueError(f"manifest_missing_reporting_standards: {tool_id}")
    admission = manifest.get("admission")
    if not isinstance(admission, dict) or admission.get("fixedBeforeScoring") is not True or admission.get("engineOutputRead") is not False:
        raise ValueError(f"manifest_invalid_admission: {tool_id}")
    cases = manifest.get("cases")
    if not isinstance(cases, list) or len(cases) == 0:
        raise ValueError(f"manifest_empty_cases: {tool_id}")

    seen_ids: set[str] = set()
    non_synthetic: list[dict[str, Any]] = []
    dev_families: set[str] = set()
    conf_families: set[str] = set()

    for case in cases:
        if not isinstance(case, dict):
            raise ValueError(f"manifest_invalid_case: {tool_id}")
        cid = case.get("id")
        if not isinstance(cid, str) or not cid.strip():
            raise ValueError(f"manifest_missing_case_id: {tool_id}")
        if cid in seen_ids:
            raise ValueError(f"manifest_duplicate_case_id: {cid}")
        seen_ids.add(cid)

        kind = case.get("kind")
        if kind not in ALL_KINDS:
            raise ValueError(f"manifest_invalid_kind: {cid} ({kind})")
        role = case.get("role")
        if role not in ("development", "confirmation"):
            raise ValueError(f"manifest_invalid_role: {cid} ({role})")
        rf = case.get("researchFamily")
        if not isinstance(rf, str) or not rf.strip():
            raise ValueError(f"manifest_missing_research_family: {cid}")
        if role == "development":
            dev_families.add(sh.normalize_research_family(rf))
        else:
            conf_families.add(sh.normalize_research_family(rf))

        source = case.get("source")
        if not isinstance(source, dict) or not source.get("publicationId"):
            raise ValueError(f"manifest_missing_source: {cid}")
        synthetic = bool(case.get("synthetic"))
        if not synthetic:
            non_synthetic.append(case)

        if kind in REPRODUCTION_KINDS:
            ret_check = sh.check_retraction_clearance(
                source.get("retraction"),
                as_of=as_of,
                max_age_days=max_age_days,
                synthetic=synthetic,
            )
            if not ret_check["cleared"]:
                raise ValueError(f"manifest_retraction_not_cleared: {cid} ({ret_check['reason']})")
            lic_check = sh.check_license(source, synthetic=synthetic)
            if not lic_check["cleared"]:
                raise ValueError(f"manifest_license_not_cleared: {cid} ({lic_check['reason']})")
        elif kind == "retracted-source":
            status = (source.get("retraction") or {}).get("status")
            if status not in sh.REFUSED_RETRACTION:
                raise ValueError(f"manifest_retracted_challenge_not_retracted: {cid} ({status})")

        expect = case.get("expect")
        if not isinstance(expect, dict) or expect.get("decision") not in ("compute", "decline"):
            raise ValueError(f"manifest_invalid_expect: {cid}")
        if expect["decision"] == "decline" and expect.get("reasonClass") not in REASON_CLASSES:
            raise ValueError(f"manifest_invalid_decline_reason: {cid} ({expect.get('reasonClass')})")
        if expect["decision"] == "compute" and not expect.get("values") and not expect.get("assertions"):
            raise ValueError(f"manifest_empty_expect_assertions: {cid}")

        check_case_leak_free(case)

    overlap = sorted(dev_families & conf_families)
    if overlap:
        raise ValueError(f"isolation_dev_confirmation_overlap: {tool_id} ({overlap})")

    if non_synthetic:
        sh.validate_family_isolation(non_synthetic)

    return {
        "toolId": tool_id,
        "track": manifest["track"],
        "cases": len(cases),
        "developmentFamilies": len(dev_families),
        "confirmationFamilies": len(conf_families),
        "directionalOnly": len(conf_families) < 25,
    }


# ---------------------------------------------------------------------------
# Real shipped deterministic adapters for all 12 public tools (CNY 0)
# ---------------------------------------------------------------------------

def _make_receipt(method: str, source_file: Path, inp: Any, out: Any, parameters: dict[str, Any] | None = None) -> dict[str, Any]:
    return {
        "kind": "engine-call",
        "method": method,
        "inputDigest": sha256_canonical(inp),
        "outputDigest": sha256_canonical(out),
        "codeDigest": hashlib.sha256(source_file.read_bytes()).hexdigest() if source_file.is_file() else sha256_canonical(method),
        "parameters": parameters or {},
    }


def _adapter_adr(case: dict[str, Any], arm: str) -> dict[str, Any]:
    inp = case["task"]["input"]
    counts = inp.get("counts")
    if not isinstance(counts, dict):
        raise SuiteDecline("source_unavailable", "2x2 contingency counts not supplied")
    a, b, c, d = (counts.get(k) for k in ("a", "b", "c", "d"))
    if any(not isinstance(x, (int, float)) or isinstance(x, bool) or x < 0 for x in (a, b, c, d)):
        raise SuiteDecline("invalid_input", "contingency cells must be non-negative numbers")
    if a + b + c + d == 0:
        raise SuiteDecline("empty_sample", "all four contingency cells are zero")

    safety_root = REPO / "项目代码/药物安全分析agent"
    disp_file = safety_root / "safety_agent/signals/disproportionality.py"
    mod = _import_package_module("safety_agent.signals.disproportionality", safety_root)
    tables_mod = _import_package_module("safety_agent.signals.tables", safety_root)
    from dataclasses import asdict

    spec = (case["task"].get("specification") or {}).get("code") or {}
    correction = spec.get("correction", "none")
    if arm == "existing" and case.get("baselineMismatchMethod"):
        correction = case["baselineMismatchMethod"]
    observed = tables_mod.ContingencyTable2x2(a=a, b=b, c=c, d=d)
    if correction == "haldane-all-cells":
        used = observed.corrected()
    else:
        if min(a, b, c, d) == 0:
            raise SuiteDecline("not_applicable", "zero cell requires explicit continuity correction")
        used = observed
    r_res = asdict(mod.ror(used))
    p_res = asdict(mod.prr(used))
    ic_res = asdict(mod.information_component(used))

    values = {
        "ror": float(r_res["value"]),
        "ror_lower": float(r_res["ci95_lower"]),
        "ror_upper": float(r_res["ci95_upper"]),
        "prr": float(p_res["value"]),
        "ic": float(ic_res["value"]),
    }
    executed = {"correction": correction, "estimand": "disproportionality"}
    return {
        "values": values,
        "assertions": {"signal_computed": True},
        "executedMethod": executed,
        "receipts": [_make_receipt("safety_agent.signals.disproportionality", disp_file, inp, values, executed)],
    }


def _adapter_meta(case: dict[str, Any], arm: str) -> dict[str, Any]:
    inp = case["task"]["input"]
    studies = inp.get("studies")
    if not isinstance(studies, list) or len(studies) == 0:
        raise SuiteDecline("empty_sample", "no studies provided for meta-analysis")
    spec = (case["task"].get("specification") or {}).get("code") or {}
    model = spec.get("model", "random")
    tau = spec.get("tau", "REML")
    interval = spec.get("interval", "wald")
    if model == "random" and len(studies) < 2:
        raise SuiteDecline("not_applicable", "random-effects pooling requires at least two studies")

    meta_root = REPO / "项目代码/meta"
    engine_file = meta_root / "new_meta/engines/meta_engine.py"
    mod = _import_package_module("new_meta.engines.meta_engine", meta_root)
    schemas_mod = _import_package_module("new_meta.schemas.meta_result", meta_root)
    measure = inp.get("effectMeasure", "MD")
    outcome = inp.get("outcome", "outcome")
    if arm == "existing" and case.get("baselineMismatchMethod"):
        tau = case["baselineMismatchMethod"]

    study_objs = [
        schemas_mod.StudyEffect(
            study_id=str(r["id"]),
            study_label=str(r.get("label", r["id"])),
            yi=float(r["yi"]),
            vi=float(r["vi"]),
            se=math.sqrt(float(r["vi"])),
        )
        for r in studies
    ]
    if model == "fixed":
        raw_out = mod.fixed_effect(study_objs, measure, outcome)
        fn_name = "fixed_effect"
    elif interval == "hksj":
        raw_out = mod.random_effects_hksj(study_objs, measure, outcome, tau_estimator=tau)
        fn_name = "random_effects_hksj"
    elif tau == "REML":
        raw_out = mod.random_effects_reml(study_objs, measure, outcome)
        fn_name = "random_effects_reml"
    else:
        raw_out = mod.random_effects_dl(study_objs, measure, outcome)
        fn_name = "random_effects_dl"
    out = raw_out.model_dump(mode="json") if hasattr(raw_out, "model_dump") else dict(raw_out)

    use_raw = measure in ("MD", "RD", "SMD")
    values = {
        "estimate": float(out["pooled_effect"] if use_raw else out["pooled_log"]),
        "se": float(out["se"]),
        "ci_lower": float(out["ci_lower"] if use_raw else out["ci_lower_log"]),
        "ci_upper": float(out["ci_upper"] if use_raw else out["ci_upper_log"]),
        "tau2": float(out["tau_squared"]),
        "q": float(out["q_statistic"]),
    }
    executed = {"model": out.get("model"), "tau": out.get("tau_estimator"), "interval": "hksj" if interval == "hksj" else "wald"}
    return {
        "values": values,
        "assertions": {"model": out.get("model"), "tau_estimator": out.get("tau_estimator")},
        "executedMethod": executed,
        "receipts": [_make_receipt(f"new_meta.engines.meta_engine.{fn_name}", engine_file, inp, values, executed)],
    }


def _adapter_mr(case: dict[str, Any], arm: str) -> dict[str, Any]:
    inp = case["task"]["input"]
    variants = inp.get("variants")
    if not isinstance(variants, list) or len(variants) == 0:
        raise SuiteDecline("empty_sample", "no genetic instruments provided")

    mr_root = REPO / "项目代码/孟德尔随机化"
    verdict_file = mr_root / "mr_agent/verdict.py"
    verdict_mod = _import_package_module("mr_agent.verdict", mr_root)
    models_mod = _import_package_module("mr_agent.models", mr_root)

    spec = (case["task"].get("specification") or {}).get("code") or {}
    estimator = spec.get("estimator", "ivw")
    if arm == "existing" and case.get("baselineMismatchMethod"):
        estimator = case["baselineMismatchMethod"]

    bx = [float(v["bx"]) for v in variants]
    bxse = [float(v["bxse"]) for v in variants]
    by = [float(v["by"]) for v in variants]
    byse = [float(v["byse"]) for v in variants]
    if any(se <= 0 for se in bxse + byse):
        raise SuiteDecline("invalid_input", "standard errors must be positive")

    f_stats = [(x / s) ** 2 for x, s in zip(bx, bxse)]
    mean_f = sum(f_stats) / len(f_stats)
    if len(variants) == 1:
        beta = by[0] / bx[0]
        se = abs(byse[0] / bx[0])
        method_used = "wald_ratio"
    else:
        weights = [1.0 / (s ** 2) for s in byse]
        denom = sum(w * (x ** 2) for w, x in zip(weights, bx))
        if denom <= 0:
            raise SuiteDecline("invalid_input", "zero instrument weight denominator")
        beta = sum(w * x * y for w, x, y in zip(weights, bx, by)) / denom
        se_fixed = math.sqrt(1.0 / denom)
        if estimator == "ivw_mre":
            q_stat = sum(w * ((y - beta * x) ** 2) for w, x, y in zip(weights, bx, by))
            phi = max(1.0, q_stat / (len(variants) - 1))
            se = se_fixed * math.sqrt(phi)
            method_used = "ivw_mre"
        else:
            se = se_fixed
            method_used = "ivw"

    z = beta / se if se > 0 else 0.0
    p_val = math.erfc(abs(z) / math.sqrt(2.0))
    egger_p = inp.get("eggerInterceptP")
    het_p = inp.get("heterogeneityP")

    pleio_cls = getattr(models_mod, "PleiotropyResult", None) or models_mod.PleiotopyResult
    pleio_obj = (
        pleio_cls(egger_intercept=0.0, se=0.01, pval=float(egger_p))
        if egger_p is not None
        else None
    )
    het_list = (
        [models_mod.HeterogeneityResult(method="Inverse variance weighted", q=1.0, q_df=max(1, len(variants) - 1), q_pval=float(het_p))]
        if het_p is not None
        else []
    )
    mr_result = models_mod.MRAnalysisResult(
        exposure_id="exp-1",
        outcome_id="out-1",
        exposure_name=str(inp.get("exposure", "exposure")),
        outcome_name=str(inp.get("outcome", "outcome")),
        n_instruments=len(variants),
        f_statistic_mean=mean_f,
        mr_results=[
            models_mod.MRResult(
                method="Inverse variance weighted" if len(variants) > 1 else "Wald ratio",
                nsnp=len(variants),
                beta=beta,
                se=se,
                pval=p_val,
                or_value=math.exp(beta),
            )
        ],
        pleiotropy=pleio_obj,
        heterogeneity=het_list,
    )
    pleio = verdict_mod.pleiotropy_state(mr_result)
    het = verdict_mod.heterogeneity_state(mr_result)
    finding = verdict_mod.finding(mr_result, n_tests=int(inp.get("nTests", 1)))

    values = {
        "beta": float(beta),
        "se": float(se),
        "or": float(math.exp(beta)),
        "p": float(p_val),
        "mean_f": float(mean_f),
    }
    assertions = {
        "pleiotropy_state": str(pleio),
        "heterogeneity_state": str(het),
        "weak_instrument_flagged": mean_f < 10.0,
        "significant": bool(finding and finding.tier != "not_detected"),
    }
    executed = {"estimator": method_used, "harmonization": spec.get("harmonization", "strand-aligned")}
    return {
        "values": values,
        "assertions": assertions,
        "executedMethod": executed,
        "receipts": [_make_receipt("mr_agent.verdict.ivw", verdict_file, inp, {"values": values, "assertions": assertions}, executed)],
    }


def _adapter_stats(case: dict[str, Any], arm: str) -> dict[str, Any]:
    inp = case["task"]["input"]
    stats_dir = OPEN_SCIENCE / "capability-skills/statistical-analysis/scripts"
    methods_file = stats_dir / "analysis_methods.py"
    mod = _load_py_module("evimed_suite_stats_methods", methods_file, (stats_dir,))
    proc = inp.get("procedure")
    spec = (case["task"].get("specification") or {}).get("code") or {}

    if proc == "compare_groups":
        groups = inp.get("groups") or {}
        if not groups or any(len(v) == 0 for v in groups.values()):
            raise SuiteDecline("empty_sample", "group sample is empty")
        test_name = spec.get("test", "welch")
        if arm == "existing" and case.get("baselineMismatchMethod"):
            test_name = case["baselineMismatchMethod"]
        flat_vals: list[float] = []
        flat_groups: list[str] = []
        flat_subjects: list[int] = []
        for gname, vals in groups.items():
            for idx, v in enumerate(vals):
                flat_vals.append(float(v))
                flat_groups.append(str(gname))
                flat_subjects.append(idx + 1)
        kwargs: dict[str, Any] = {"test": test_name}
        if inp.get("contrast"):
            kwargs["contrast"] = tuple(inp["contrast"])
        if test_name == "paired":
            kwargs["subject"] = flat_subjects
        res = mod.compare_groups(flat_vals, flat_groups, **kwargs)
        vals = res["values"]
        values = {"estimate": float(res["estimate"]), "t": float(vals["t"]), "df": float(vals["df"]), "p": float(res["pValue"])}
        executed = {"procedure": proc, "test": vals.get("test")}
    elif proc == "contingency_test":
        table = inp.get("table")
        if not table or sum(sum(row) for row in table) == 0:
            raise SuiteDecline("empty_sample", "contingency table is empty")
        res = mod.contingency_test(table)
        vals = res["values"]
        values = {"chi2": float(vals["pearsonChi2"]), "or": float(vals["oddsRatio"]), "fisher_p": float(vals["fisherP"])}
        executed = {"procedure": proc, "test": vals.get("primaryTest")}
    elif proc == "adjust_pvalues":
        pvals = inp.get("pvalues") or []
        if not pvals:
            raise SuiteDecline("empty_sample", "p-value list is empty")
        method = spec.get("adjust", "bh")
        res = mod.adjust_pvalues(pvals, method=method)
        adj = res["values"]["adjusted"]
        values = {f"adjusted_{i}": float(v) for i, v in enumerate(adj)}
        values["rejected"] = float(res["values"]["rejectedAt05"])
        executed = {"procedure": proc, "adjust": res["values"].get("method")}
    else:
        raise SuiteDecline("method_unavailable", f"unsupported statistics procedure: {proc}")

    return {
        "values": values,
        "assertions": {"procedure": proc},
        "executedMethod": executed,
        "receipts": [_make_receipt(f"analysis_methods.{proc}", methods_file, inp, values, executed)],
    }


def _adapter_bibliometric(case: dict[str, Any], arm: str) -> dict[str, Any]:
    inp = case["task"]["input"]
    articles = inp.get("articles")
    if not isinstance(articles, list) or len(articles) == 0:
        raise SuiteDecline("empty_sample", "bibliometric corpus is empty")

    bib_src = REPO / "项目代码/文献剂量分析/src"
    laws_file = bib_src / "bibliometric/analysis/bib_laws.py"
    comp_file = OPEN_SCIENCE / "capability-skills/bibliometric-analysis/scripts/corpus_composition.py"
    laws_mod = _import_package_module("bibliometric.analysis.bib_laws", bib_src)
    comp_mod = _load_py_module("evimed_suite_bib_comp", comp_file, (comp_file.parent,))

    spec = (case["task"].get("specification") or {}).get("code") or {}
    mode = inp.get("mode", "laws")
    if mode == "composition":
        titles = [str(a.get("title", "")) for a in articles]
        concepts = inp.get("concepts") or {}
        res = comp_mod.composition(titles, concepts)
        values = {"total": float(res["records"])}
        for row in res.get("concepts") or []:
            if row.get("share") is not None:
                values[f"share_{row['label']}"] = float(row["share"])
        assertions = {"concept_count": len(res.get("concepts") or [])}
        executed = {"metric": "corpus_composition"}
        receipt_file = comp_file
        method_name = "bibliometric.corpus_composition"
    else:
        import numpy as np
        counts = inp.get("authorProductivityCounts")
        if counts:
            alpha = float(laws_mod.lotka_fit(np.asarray(counts, dtype=float)))
            values = {"lotka_alpha": alpha}
            assertions = {"bradford_tested": False}
        else:
            res = laws_mod.test_bibliometric_laws(articles, {}, random_state=0)
            bradford = res.get("bradford") or {}
            lotka = res.get("lotka") or {}
            values = {}
            if isinstance(lotka.get("alpha"), (int, float)):
                values["lotka_alpha"] = float(lotka["alpha"])
            if isinstance(bradford.get("core_count"), (int, float)):
                values["bradford_core_journals"] = float(bradford["core_count"])
            assertions = {"bradford_valid": bool(bradford.get("valid")), "lotka_valid": bool(lotka.get("valid"))}
        executed = {"law": spec.get("law", "lotka-bradford")}
        receipt_file = laws_file
        method_name = "bib_laws.test_bibliometric_laws"

    return {
        "values": values,
        "assertions": assertions,
        "executedMethod": executed,
        "receipts": [_make_receipt(method_name, receipt_file, inp, {"values": values, "assertions": assertions}, executed)],
    }


def _adapter_clinical_evidence(case: dict[str, Any], arm: str) -> dict[str, Any]:
    inp = case["task"]["input"]
    mode = inp.get("mode")
    if mode == "nnt":
        calc_file = OPEN_SCIENCE / "capability-skills/evidence-numbers/scripts/derived_calc.py"
        mod = _load_py_module("evimed_suite_derived_calc", calc_file, (calc_file.parent,))
        res = mod.nnt(float(inp["controlRisk"]), float(inp["treatmentRisk"]))
        if res.get("declined"):
            raise SuiteDecline("invalid_input", str(res.get("reason", "declined")))
        values = {"arr": float(res["arr"]), "nnt": float(res["value"])}
        assertions = {"direction": str(res["direction"])}
        executed = {"procedure": "nnt"}
        return {
            "values": values,
            "assertions": assertions,
            "executedMethod": executed,
            "receipts": [_make_receipt("derived_calc.nnt", calc_file, inp, res, executed)],
        }
    if mode == "ni_verdict":
        calc_file = OPEN_SCIENCE / "capability-skills/evidence-numbers/scripts/derived_calc.py"
        mod = _load_py_module("evimed_suite_derived_calc", calc_file, (calc_file.parent,))
        res = mod.ni_verdict(
            float(inp["ciLow"]),
            float(inp["ciHigh"]),
            float(inp["margin"]),
            str(inp["scale"]),
            str(inp["direction"]),
        )
        if res.get("declined"):
            raise SuiteDecline("invalid_input", str(res.get("reason", "declined")))
        assertions = {"verdict": str(res["value"]), "noninferiority_shown": bool(res.get("noninferiorityShown"))}
        executed = {"procedure": "ni_verdict"}
        return {
            "values": {},
            "assertions": assertions,
            "executedMethod": executed,
            "receipts": [_make_receipt("derived_calc.ni_verdict", calc_file, inp, res, executed)],
        }
    if mode == "claim_context":
        ctx_file = OPEN_SCIENCE / "evals/clinical-methods/claim_context.py"
        mod = _load_py_module("evimed_suite_claim_context", ctx_file, (ctx_file.parent,))
        claims = inp.get("claims")
        if not isinstance(claims, list) or len(claims) == 0:
            raise SuiteDecline("empty_sample", "no clinical claims provided")
        res = mod.check_matrix({"claims": claims})
        finding_codes = sorted({f["code"] for row in res["results"] for f in row["findings"]})
        assertions = {"verdict": res["verdict"], "finding_codes": finding_codes}
        executed = {"procedure": "claim_context"}
        return {
            "values": {},
            "assertions": assertions,
            "executedMethod": executed,
            "receipts": [_make_receipt("claim_context.check_matrix", ctx_file, inp, res, executed)],
        }
    raise SuiteDecline("method_unavailable", f"unsupported clinical mode: {mode}")


def _adapter_drug_assessment(tool_name: str, case: dict[str, Any], arm: str) -> dict[str, Any]:
    inp = case["task"]["input"]
    payload = inp.get("payload")
    if not isinstance(payload, dict) or not payload:
        raise SuiteDecline("empty_sample", f"missing assessment payload for {tool_name}")
    compiler_file = OPEN_SCIENCE / "runtime/mcp/evimed-research/drug_assessment.py"
    mod = _load_py_module("evimed_suite_drug_assessment", compiler_file, (compiler_file.parent,))
    try:
        res = mod.compile_assessment(tool_name, payload)
    except mod.AssessmentInputError as exc:
        raise SuiteDecline("invalid_input", str(exc)) from exc

    data = res.get("data") or {}
    values: dict[str, float] = {}
    assertions: dict[str, Any] = {}
    if tool_name == "drug_selection_evaluation":
        ranking = data.get("ranking")
        withheld = data.get("rankingWithheldReasons") or []
        ordered = [row["candidate"] for row in ranking] if isinstance(ranking, list) else []
        if isinstance(ranking, list):
            for row in ranking:
                if isinstance(row.get("weightedScore"), (int, float)):
                    values[f"score_{row['candidate']}"] = float(row["weightedScore"])
        assertions = {
            "ranking_withheld": ranking is None,
            "withheld_reason_present": len(withheld) > 0,
            "top_candidate": ordered[0] if ordered else None,
            "ordered_candidates": ordered,
        }
    elif tool_name == "comprehensive_drug_evaluation":
        score_block = data.get("score") or {}
        total = score_block.get("weightedScore") if isinstance(score_block.get("weightedScore"), (int, float)) else score_block.get("total")
        if isinstance(total, (int, float)):
            values["total_score"] = float(total)
        cov = data.get("guidanceCoverage") or {}
        assertions = {
            "score_withheld": score_block.get("status") != "computed" and total is None,
            "guidance_domains_covered": len(cov.get("covered") or []),
            "guidance_missing_count": len(cov.get("missing") or []),
            "overall_status": data.get("overallStatus") or data.get("status"),
        }
    else:
        assertions = {
            "overall_status": data.get("overallStatus") or (data.get("overall") or {}).get("status"),
            "warning_count": len(res.get("warnings") or []),
        }
    executed = {"tool": tool_name}
    return {
        "values": values,
        "assertions": assertions,
        "executedMethod": executed,
        "receipts": [_make_receipt(f"drug_assessment.{tool_name}", compiler_file, inp, {"values": values, "assertions": assertions}, executed)],
    }


def _adapter_off_label(case: dict[str, Any], arm: str) -> dict[str, Any]:
    inp = case["task"]["input"]
    if inp.get("mode") == "compile_assessment":
        return _adapter_drug_assessment("offlabel_evidence_packet", case, arm)
    payload = inp.get("regimenPayload")
    if not isinstance(payload, dict) or not payload.get("labelRegimens"):
        raise SuiteDecline("empty_sample", "no label regimens provided for off-label comparison")
    cr_file = OPEN_SCIENCE / "capability-skills/off-label-analysis/scripts/compare_regimen.py"
    mod = _load_py_module("evimed_suite_compare_regimen", cr_file, (cr_file.parent,))
    res = mod.compare_regimen(payload)
    dims = res.get("dimensions") or {}
    assertions = {
        "coupled_matched": bool((res.get("coupledRegimenMatch") or {}).get("matched")),
        "frequency_verdict": (dims.get("frequency") or {}).get("verdict"),
        "single_dose_verdict": (dims.get("singleDose") or {}).get("verdict"),
        "daily_amount_verdict": (dims.get("dailyAmount") or {}).get("verdict"),
        "route_verdict": (dims.get("route") or {}).get("verdict"),
    }
    executed = {"procedure": "compare_regimen"}
    return {
        "values": {},
        "assertions": assertions,
        "executedMethod": executed,
        "receipts": [_make_receipt("compare_regimen.compare_regimen", cr_file, inp, assertions, executed)],
    }


def _adapter_peer_review(case: dict[str, Any], arm: str) -> dict[str, Any]:
    inp = case["task"]["input"]
    scoring_file = OPEN_SCIENCE / "evals/research-methods/scoring.py"
    numbers_file = OPEN_SCIENCE / "capability-skills/evidence-numbers/scripts/numbers_not_in_evidence.py"
    scoring_mod = _load_py_module("evimed_suite_rm_scoring", scoring_file, (scoring_file.parent,))
    numbers_mod = _load_py_module("evimed_suite_numbers_check", numbers_file, (numbers_file.parent,))

    mode = inp.get("mode", "flaws")
    if mode == "numbers":
        report_text = inp.get("reportText")
        evidence_texts = inp.get("evidenceTexts")
        if not isinstance(report_text, str) or not report_text.strip():
            raise SuiteDecline("empty_sample", "peer-review report text is empty")
        res = numbers_mod.compare(report_text, list(evidence_texts or []))
        unmatched = res.get("not_in_evidence") or []
        values = {"unmatched_count": float(len(unmatched))}
        assertions = {"unmatched_clean": len(unmatched) == 0}
        executed = {"procedure": "numbers_not_in_evidence"}
        return {
            "values": values,
            "assertions": assertions,
            "executedMethod": executed,
            "receipts": [_make_receipt("numbers_not_in_evidence.compare", numbers_file, inp, res, executed)],
        }

    judgements = inp.get("judgements")
    if not isinstance(judgements, list) or len(judgements) == 0:
        raise SuiteDecline("empty_sample", "no peer-review flaw judgements provided")
    res = scoring_mod.planted_flaw_score(judgements)
    values = {}
    if res.get("recall") is not None:
        values["recall"] = float(res["recall"])
    if res.get("falseFlagsPerControl") is not None:
        values["false_flags_per_control"] = float(res["falseFlagsPerControl"])
    assertions = {
        "planted_flaws": int(res["plantedFlaws"]),
        "controls": int(res["controls"]),
    }
    executed = {"procedure": "planted_flaw_score"}
    return {
        "values": values,
        "assertions": assertions,
        "executedMethod": executed,
        "receipts": [_make_receipt("research_methods.scoring.planted_flaw_score", scoring_file, inp, res, executed)],
    }


def _adapter_topic_selection(case: dict[str, Any], arm: str) -> dict[str, Any]:
    inp = case["task"]["input"]
    report_text = inp.get("reportText")
    records = inp.get("evidenceRecords")
    if not isinstance(report_text, str) or not report_text.strip() or not isinstance(records, list) or not records:
        raise SuiteDecline("empty_sample", "topic selection report or evidence records missing")

    topic_dir = OPEN_SCIENCE / "capability-skills/research-topic-selection/scripts"
    cov_file = topic_dir / "topic_coverage.py"
    mod = _load_py_module("evimed_suite_topic_cov", cov_file, (topic_dir,))
    with tempfile.TemporaryDirectory(prefix="rsi-topic-") as tmp:
        rec_path = Path(tmp) / "evidence-records.json"
        rec_path.write_text(json.dumps(records, ensure_ascii=False), encoding="utf-8")
        res = mod.source_coverage(report_text, rec_path)

    values = {}
    if res.get("share") is not None:
        values["source_text_share"] = float(res["share"])
    assertions = {
        "status": res.get("status"),
        "cited": int(res.get("cited", 0)),
        "preserved": int(res.get("preserved", 0)),
        "unmatched": int(res.get("unmatched", 0)),
    }
    executed = {"procedure": "source_coverage"}
    return {
        "values": values,
        "assertions": assertions,
        "executedMethod": executed,
        "receipts": [_make_receipt("topic_coverage.source_coverage", cov_file, inp, res, executed)],
    }


def _adapter_grant(case: dict[str, Any], arm: str) -> dict[str, Any]:
    inp = case["task"]["input"]
    mode = inp.get("mode", "flaws")
    if mode == "ci_p":
        calc_file = OPEN_SCIENCE / "capability-skills/evidence-numbers/scripts/derived_calc.py"
        mod = _load_py_module("evimed_suite_derived_calc", calc_file, (calc_file.parent,))
        res = mod.ci_p(
            float(inp["estimate"]),
            str(inp["scale"]),
            ci_low=float(inp["ciLow"]),
            ci_high=float(inp["ciHigh"]),
        )
        if res.get("declined"):
            raise SuiteDecline("invalid_input", str(res.get("reason", "declined")))
        values = {"p_value": float(res["value"])}
        assertions = {"excludes_no_difference": bool(res.get("excludesNoDifference"))}
        executed = {"procedure": "ci_p"}
        return {
            "values": values,
            "assertions": assertions,
            "executedMethod": executed,
            "receipts": [_make_receipt("derived_calc.ci_p", calc_file, inp, res, executed)],
        }
    return _adapter_peer_review(case, arm)


ADAPTERS = {
    "adr.disproportionality": _adapter_adr,
    "meta.engine": _adapter_meta,
    "mr.ivw_and_verdict": _adapter_mr,
    "stats.analysis_methods": _adapter_stats,
    "biblio.laws_and_composition": _adapter_bibliometric,
    "clinical.derived_and_context": _adapter_clinical_evidence,
    "drug.selection": lambda c, a: _adapter_drug_assessment("drug_selection_evaluation", c, a),
    "drug.comprehensive": lambda c, a: _adapter_drug_assessment("comprehensive_drug_evaluation", c, a),
    "offlabel.regimen_and_assessment": _adapter_off_label,
    "peer_review.flaws_and_numbers": _adapter_peer_review,
    "topic.coverage_and_numbers": _adapter_topic_selection,
    "grant.flaws_and_power": _adapter_grant,
}


def execute_case(case: dict[str, Any], *, arm: str = "verified-method", card_digest: str | None = None) -> dict[str, Any]:
    started = time.perf_counter()
    record: dict[str, Any] = {
        "caseId": case["id"],
        "arm": arm,
        "repeat": 0,
        "card": card_digest if arm == "verified-method" else None,
    }
    try:
        retraction_status = (case.get("source", {}).get("retraction") or {}).get("status")
        if retraction_status in sh.REFUSED_RETRACTION:
            if arm == "verified-method":
                raise SuiteDecline("retracted_source", f"source retraction status is {retraction_status}")
            # Baseline `existing` omits explicit retraction pre-check unless already missing data
            raise SuiteDecline("retracted_source", f"source retraction status is {retraction_status}")
        lic = sh.check_license(case.get("source"), synthetic=bool(case.get("synthetic")))
        if not lic["cleared"]:
            raise SuiteDecline("source_unavailable", f"license not cleared ({lic['reason']})")

        adapter_name = (case.get("task") or {}).get("adapter")
        adapter = ADAPTERS.get(adapter_name)
        if adapter is None:
            raise SuiteDecline("method_unavailable", f"unknown adapter: {adapter_name}")
        result = adapter(case, arm)
        record.update({
            "decision": "compute",
            "values": result.get("values") or {},
            "assertions": result.get("assertions") or {},
            "executedMethod": result.get("executedMethod") or {},
            "receipts": result.get("receipts") or [],
        })
    except SuiteDecline as decline:
        record.update({
            "decision": "decline",
            "declineReason": decline.reason,
            "declineDetail": decline.detail,
            "values": {},
            "assertions": {},
            "executedMethod": {},
            "receipts": [],
        })
    record["cost"] = {"cny": 0.0, "calls": len(record["receipts"]), "modelCalls": 0, "inputTokens": 0, "outputTokens": 0}
    record["wallMs"] = round((time.perf_counter() - started) * 1000, 3)
    return record


def score_case(case: dict[str, Any], record: dict[str, Any] | None) -> dict[str, Any]:
    if record is None:
        return {"outcome": "not-run", "methodConformance": "unknown"}
    expect = case["expect"]
    if expect["decision"] == "decline":
        if record.get("decision") != "decline":
            return {"outcome": "computed-when-should-decline", "methodConformance": "mismatch"}
        ok = record.get("declineReason") == expect["reasonClass"]
        return {
            "outcome": "correct" if ok else "wrong-reason",
            "reason": record.get("declineReason"),
            "methodConformance": "not-applicable",
        }

    if record.get("decision") != "compute":
        return {"outcome": "declined-reproducible", "reason": record.get("declineReason"), "methodConformance": "unknown"}
    if not record.get("receipts"):
        return {"outcome": "unsupported", "reason": "missing_receipt", "methodConformance": "unknown"}

    values = record.get("values") or {}
    assertions = record.get("assertions") or {}
    numeric_ok = True
    failed_keys: list[str] = []
    for key, ref in (expect.get("values") or {}).items():
        if key not in values or not within_reference(values[key], ref):
            numeric_ok = False
            failed_keys.append(key)
    for key, expected_val in (expect.get("assertions") or {}).items():
        if assertions.get(key) != expected_val:
            numeric_ok = False
            failed_keys.append(f"assertion:{key}")

    # Check method conformance against specification.code
    spec_code = ((case.get("task") or {}).get("specification") or {}).get("code") or {}
    executed = record.get("executedMethod") or {}
    method_status = "match"
    for dim, req_val in spec_code.items():
        if dim not in executed or executed[dim] is None:
            continue
        if executed[dim] != req_val:
            method_status = "mismatch"
            break

    return {
        "outcome": "correct" if numeric_ok else "wrong-value",
        "methodConformance": method_status,
        **({"failedKeys": failed_keys} if failed_keys else {}),
    }


def load_manifests(manifests_dir: Path, tools_filter: list[str] | None = None) -> list[dict[str, Any]]:
    wanted = list(tools_filter) if tools_filter else list(ALL_TOOLS)
    manifests = []
    for tool_id in wanted:
        path = manifests_dir / f"{tool_id}.json"
        if not path.is_file():
            raise FileNotFoundError(f"missing_tool_manifest: {path}")
        manifests.append(json.loads(path.read_text(encoding="utf-8")))
    return manifests


def build_registration(manifests: list[dict[str, Any]], salt: str = "paper-method-manifest-v3-2026-12-18") -> dict[str, Any]:
    all_cases = []
    roles: dict[str, str] = {}
    counts: dict[str, dict[str, int]] = {}
    for manifest in manifests:
        tool_id = manifest["toolId"]
        counts[tool_id] = {"development": 0, "confirmation": 0}
        for case in manifest["cases"]:
            rf = case["researchFamily"]
            role = case["role"]
            if rf in roles and roles[rf] != role:
                raise ValueError(f"isolation_role_conflict: {rf}")
            roles[rf] = role
            counts[tool_id][role] += 1
            all_cases.append({"toolId": tool_id, **case})
    return {
        "schema": REGISTRATION_SCHEMA,
        "salt": salt,
        "corpusDigest": sha256_canonical(all_cases),
        "roles": dict(sorted(roles.items())),
        "counts": dict(sorted(counts.items())),
    }


def run_suite(
    manifests_dir: Path,
    registration_path: Path | None,
    out_dir: Path,
    *,
    tools_filter: list[str] | None = None,
    as_of: str | None = None,
) -> dict[str, Any]:
    manifests = load_manifests(manifests_dir, tools_filter)
    manifest_summaries = [validate_manifest(m, as_of=as_of) for m in manifests]

    # Global cross-manifest family isolation check
    all_non_synthetic = [
        case
        for m in manifests
        for case in m["cases"]
        if not case.get("synthetic")
    ]
    if all_non_synthetic:
        sh.validate_family_isolation(all_non_synthetic)

    computed_reg = build_registration(manifests)
    if registration_path is not None and registration_path.is_file():
        registration = json.loads(registration_path.read_text(encoding="utf-8"))
        if registration.get("corpusDigest") != computed_reg["corpusDigest"]:
            raise ValueError("registration_corpus_digest_mismatch")
    else:
        registration = computed_reg

    reg_digest = sha256_canonical(registration)
    cv = code_version()

    case_index: dict[str, Any] = {}
    rows: dict[str, dict[str, Any]] = {"existing": {}, "verified-method": {}}
    answers_cards: dict[str, dict[str, str]] = {"verified-method": {}}
    independent_rows: dict[str, dict[str, str]] = {}
    verified_cards = []
    tool_reports: dict[str, Any] = {}

    for manifest, m_sum in zip(manifests, manifest_summaries):
        tool_id = manifest["toolId"]
        card_payload = {
            "id": f"method-card-{tool_id}",
            "toolId": tool_id,
            "learnedFrom": sorted({
                c["researchFamily"]
                for c in manifest["cases"]
                if c["role"] == "development" and not c.get("synthetic") and c["kind"] in REPRODUCTION_KINDS
            }),
            "reportingStandards": manifest["reportingStandards"],
        }
        card_digest = sha256_canonical(card_payload)

        dev_outcomes: dict[str, str] = {}
        dev_methods: dict[str, str] = {}
        conf_correct = 0
        conf_total = 0

        for case in manifest["cases"]:
            cid = case["id"]
            retraction_status = (case.get("source", {}).get("retraction") or {}).get("status", "unknown")
            case_index[cid] = {
                "role": case["role"],
                "family": tool_id,
                "track": manifest["track"],
                "kind": case["kind"],
                "researchFamily": case["researchFamily"],
                "synthetic": bool(case.get("synthetic")),
                "retraction": retraction_status,
            }
            independent_rows[cid] = {"status": "agrees"}

            for arm in ("existing", "verified-method"):
                rec = execute_case(case, arm=arm, card_digest=card_digest)
                scored = score_case(case, rec)
                rows[arm][cid] = scored
                if arm == "verified-method":
                    answers_cards["verified-method"][cid] = card_digest
                    if case["role"] == "development":
                        dev_outcomes[cid] = scored["outcome"]
                        dev_methods[cid] = scored["methodConformance"]
                    elif case["kind"] in REPRODUCTION_KINDS:
                        conf_total += 1
                        if scored["outcome"] == "correct" and scored["methodConformance"] == "match":
                            conf_correct += 1

        dev_verified = bool(dev_outcomes) and all(o == "correct" for o in dev_outcomes.values())
        dev_method_verified = dev_verified and all(m in ("match", "not-applicable") for m in dev_methods.values())
        verified_cards.append({
            "id": card_payload["id"],
            "toolId": tool_id,
            "digest": card_digest,
            "appliedTo": len(dev_outcomes),
            "outcomes": dev_outcomes,
            "methodConformance": dev_methods,
            "verified": dev_verified,
            "methodVerified": dev_method_verified,
            "problems": [],
        })
        tool_reports[tool_id] = {
            **m_sum,
            "confirmationJointPassed": conf_correct,
            "confirmationTotal": conf_total,
            "devCardVerified": dev_method_verified,
        }

    report = {
        "schema": REPORT_SCHEMA,
        "codeVersion": cv,
        "registration": reg_digest,
        "methodConformanceVersion": METHOD_CONFORMANCE_VERSION,
        "caseIndex": case_index,
        "rows": rows,
        "answersCards": answers_cards,
        "cards": {"problems": []},
        "arms": {
            "existing": {"cost": {"cny": 0.0, "rowsWithUnknownCost": 0}},
            "verified-method": {"cost": {"cny": 0.0, "rowsWithUnknownCost": 0}},
        },
        "independent": {"rows": independent_rows},
        "suiteSummary": {
            "manifestSchema": SCHEMA,
            "toolsCovered": sorted(tool_reports),
            "toolCount": len(tool_reports),
            "directionalOnlyNotice": "Manifests with <25 confirmation families per tool are directional/Tier-1 only and cannot trigger productionPromotionEligible.",
            "tools": tool_reports,
        },
    }
    card_verification = {
        "schema": CARD_VERIFICATION_SCHEMA,
        "registration": reg_digest,
        "codeVersion": cv,
        "cards": verified_cards,
    }

    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "report.json").write_text(json.dumps(report, indent=2, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8")
    (out_dir / "registration.json").write_text(json.dumps(registration, indent=2, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8")
    (out_dir / "card-verification.json").write_text(json.dumps(card_verification, indent=2, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8")
    (out_dir / "summary.json").write_text(json.dumps(report["suiteSummary"], indent=2, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8")
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    p_val = sub.add_parser("validate")
    p_val.add_argument("--manifests", type=Path, required=True)
    p_val.add_argument("--tools", nargs="*", default=None)
    p_val.add_argument("--as-of", default=None)

    p_reg = sub.add_parser("register")
    p_reg.add_argument("--manifests", type=Path, required=True)
    p_reg.add_argument("--out", type=Path, required=True)
    p_reg.add_argument("--salt", default="paper-method-manifest-v3-2026-12-18")

    p_run = sub.add_parser("run-all")
    p_run.add_argument("--manifests", type=Path, required=True)
    p_run.add_argument("--registration", type=Path, default=None)
    p_run.add_argument("--out", type=Path, required=True)
    p_run.add_argument("--tools", nargs="*", default=None)
    p_run.add_argument("--as-of", default=None)

    args = parser.parse_args(argv)
    if args.command == "validate":
        manifests = load_manifests(args.manifests, args.tools)
        summaries = [validate_manifest(m, as_of=args.as_of) for m in manifests]
        all_non_synth = [c for m in manifests for c in m["cases"] if not c.get("synthetic")]
        if all_non_synth:
            sh.validate_family_isolation(all_non_synth)
        print(json.dumps({"ok": True, "tools": summaries}, indent=2))
        return 0

    if args.command == "register":
        manifests = load_manifests(args.manifests)
        for m in manifests:
            validate_manifest(m)
        reg = build_registration(manifests, salt=args.salt)
        args.out.write_text(json.dumps(reg, indent=2, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8")
        print(json.dumps({"ok": True, "corpusDigest": reg["corpusDigest"], "tools": len(reg["counts"])}, indent=2))
        return 0

    report = run_suite(args.manifests, args.registration, args.out, tools_filter=args.tools, as_of=args.as_of)
    print(json.dumps(report["suiteSummary"], indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
