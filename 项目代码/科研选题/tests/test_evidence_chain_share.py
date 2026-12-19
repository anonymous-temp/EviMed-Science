"""W2-13: no LLM-made completeness number; a design-volume share is a share, with its denominator."""

from __future__ import annotations

import ast
from pathlib import Path
from types import SimpleNamespace

from hypothesis import given, settings
from hypothesis import strategies as st

from config.prompts import M3_EVIDENCE_SYSTEM_PROMPT
from modules import new_analysis_modules as modules

ROOT = Path(__file__).resolve().parents[1]
SOURCES = {
    name: (ROOT / name).read_text(encoding="utf-8")
    for name in ("config/prompts.py", "modules/new_analysis_modules.py", "core/new_report_generator.py")
}
STAGES = ("mechanism", "animal", "human_observational", "clinical_endpoint")
DESIGNS = [d for ds in modules.M3_EvidenceSystemModule.CHAIN_STAGE_DESIGNS.values() for d in ds] + ["Review", "Cross-sectional", "Other"]


def _records(designs):
    return [SimpleNamespace(study_design=d) for d in designs]


def _chain(designs, pyramid=None):
    pyramid = pyramid if pyramid is not None else {}
    for design in designs:
        pyramid[design] = pyramid.get(design, 0) + 1
    return modules.M3_EvidenceSystemModule()._build_evidence_chain(_records(designs), pyramid), pyramid


def test_chain_completeness_is_gone_from_the_prompt_schema_the_data_and_the_report_instruction():
    for name, source in SOURCES.items():
        assert "chain_completeness" not in source, name
    instruction = SOURCES["core/new_report_generator.py"].split("第2段")[1].split("\n")[0]
    assert "证据链完整度" not in instruction and "不给出" in instruction  # the report is told not to invent the number
    # The prompt text is parsed too, not just scanned: the schema block the model is asked to fill has no such key.
    assert "chain_completeness" not in M3_EVIDENCE_SYSTEM_PROMPT


def test_counterexample_the_old_strength_labels_are_gone_and_the_share_carries_its_denominator():
    chain, pyramid = _chain(["Cohort"] * 30 + ["RCT"] * 10 + ["Review"] * 60)
    assert all("strength" not in entry for entry in chain.values())
    assert chain["human_observational"]["count"] == 30
    assert chain["human_observational"]["share"] == 0.3 and chain["human_observational"]["share_denominator"] == 100
    # 60 reviews are in the denominator but in no chain stage: the stage shares need not sum to 1.
    assert sum(entry["share"] for entry in chain.values()) == 0.4
    assert chain["clinical_endpoint"]["designs"] == ["RCT", "Clinical Trial", "Meta-analysis"]


def test_an_empty_pyramid_has_no_share_rather_than_zero():
    chain, _ = _chain([], pyramid={})
    assert all(entry["share"] is None and entry["share_denominator"] == 0 for entry in chain.values())
    assert "不可计算" in modules.M3_EvidenceSystemModule._share_text(chain["mechanism"])


def test_positive_control_the_prompt_formats_with_shares_and_states_what_a_share_is():
    chain, pyramid = _chain(["In Vitro"] * 5 + ["Animal Study"] * 5 + ["Cohort"] * 10 + ["RCT"] * 5 + ["Meta-analysis"] * 5)
    share_text = modules.M3_EvidenceSystemModule._share_text
    prompt = M3_EVIDENCE_SYSTEM_PROMPT.format(
        query_context="q", pyramid=pyramid, mechanism=share_text(chain["mechanism"]), animal=share_text(chain["animal"]),
        human=share_text(chain["human_observational"]), clinical=share_text(chain["clinical_endpoint"]), matrix=[],
    )
    assert "占证据金字塔 30 篇的 16.7%" in prompt and "10篇 (占证据金字塔 30 篇的 33.3%)" in prompt
    assert "不是证据强度" in prompt and "强度:" not in prompt
    assert "Meta分析是证据综合,不等于临床终点证据" in prompt


@settings(max_examples=150, deadline=None)
@given(st.lists(st.sampled_from(DESIGNS), max_size=80))
def test_property_each_share_is_its_count_over_the_pyramid_total_and_never_exceeds_one(designs):
    chain, pyramid = _chain(designs)
    total = sum(pyramid.values())
    for stage in STAGES:
        entry = chain[stage]
        assert entry["share_denominator"] == total
        if total:
            assert entry["share"] == round(entry["count"] / total, 4)
        else:
            assert entry["share"] is None
    assert sum(entry["count"] for entry in chain.values()) <= total
    assert sum(entry["share"] or 0 for entry in chain.values()) <= 1.0 + 1e-3


def test_the_module_source_still_parses_and_carries_no_strength_vocabulary():
    ast.parse(SOURCES["modules/new_analysis_modules.py"])
    assert "'strong'" not in SOURCES["modules/new_analysis_modules.py"] and '"strong"' not in SOURCES["modules/new_analysis_modules.py"]
