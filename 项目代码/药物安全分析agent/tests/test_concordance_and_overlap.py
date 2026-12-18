"""W2-12 signal concordance, M11 request bounds, and the overlapped independent reads."""

from __future__ import annotations

import asyncio
import json
import time

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

import evimed_runner
from safety_agent.analysis.concordance import concordance_sentence, row_criteria, signal_concordance
from safety_agent.analysis.live_counts import LiveUniverse, gather_all
from safety_agent.analysis.pipeline import AnalysisPipeline
from safety_agent.core.exceptions import NoDataError
from safety_agent.report.markdown import render_markdown, signal_provenance
from test_pipeline import EmptyOpenFDA, StubLLM, StubOpenFDA, _pipeline


async def _result(**kwargs):
    return await _pipeline(StubOpenFDA(), llm=StubLLM(), **kwargs).run("Atorvastatin", ["肌痛"])


def _variant(row, *, source="top-pt", reaction="pt", **update):
    return row.model_copy(update={"source": source, "reaction": reaction, **update})


def _union_only(row, name):
    """A screening hit: the ROR lower bound is above 1, the shrinkage measures are not."""
    return _variant(row, reaction=name, is_signal=True, ror_ci95_lower=1.4, prr=1.2, chi2_yates=1.0, ic025=-0.2, eb05=1.1)


def _robust(row, name):
    return _variant(row, reaction=name, is_signal=True, ror_ci95_lower=3.0, prr=4.0, chi2_yates=30.0, ic025=1.2, eb05=3.5)


def _noise(row, name):
    return _variant(row, reaction=name, is_signal=False, ror_ci95_lower=0.5, prr=1.0, chi2_yates=0.1, ic025=-1.0, eb05=0.6)


# ---- W2-12 concordance ---------------------------------------------------------------------


async def test_counterexample_thirty_pts_three_union_only_signals_report_zero_under_all_criteria():
    result = await _result()
    base = result.signals[0]
    rows = [_union_only(base, f"hit{i}") for i in range(3)] + [_noise(base, f"noise{i}") for i in range(27)]
    result = result.model_copy(update={"signals": rows})
    block = signal_concordance(result)
    assert block["screened"] == 30 and block["counts"]["union_rule"] == 3
    assert block["counts"]["all_four"] == 0 and block["union_only"] == 3
    assert block["counts"]["ic025"] == 0 and block["counts"]["eb05"] == 0
    sentence = concordance_sentence(block)
    assert "30 个反应 PT" in sentence and "四项同时满足的 0 个" in sentence and "筛查命中而非稳健信号" in sentence
    assert "未做多重比较校正" in sentence and block["multiplicity_adjusted"] is False


async def test_positive_control_robust_signals_are_counted_under_all_four():
    result = await _result()
    base = result.signals[0]
    rows = [_robust(base, "a"), _robust(base, "b"), _union_only(base, "c"), _noise(base, "d")]
    block = signal_concordance(result.model_copy(update={"signals": rows}))
    assert block["screened"] == 4 and block["counts"]["all_four"] == 2 and block["union_only"] == 1
    assert block["counts"] == {"union_rule": 3, "ror025": 3, "evans": 2, "ic025": 2, "eb05": 2, "all_four": 2}


async def test_pooled_rows_and_non_reactions_are_not_screened_pts():
    result = await _result()
    base = result.signals[0]
    rows = [
        _robust(base, "real"),
        _variant(_robust(base, "pooled"), source="user-pooled"),
        _variant(_robust(base, "death"), pt_category="outcome"),
    ]
    block = signal_concordance(result.model_copy(update={"signals": rows}))
    assert block["screened"] == 1 and block["set_aside_non_reactions"] == 1


async def test_nothing_screened_is_not_assessed_rather_than_zero_of_zero_pass():
    result = await _result()
    block = signal_concordance(result.model_copy(update={"signals": []}))
    assert block["assessed"] is False and block["screened"] == 0
    assert "未筛查任何 PT" in concordance_sentence(block)
    assert "四项同时满足" not in concordance_sentence(block)


async def test_a_missing_metric_is_unavailable_not_met():
    result = await _result()
    row = _robust(result.signals[0], "x").model_copy(update={"chi2_yates": None})
    assert row_criteria(row)["evans"] is None
    block = signal_concordance(result.model_copy(update={"signals": [row]}))
    assert block["counts"]["evans"] == 0 and block["unavailable"] == {"evans": 1}
    assert block["counts"]["all_four"] == 0, "a criterion that could not be evaluated is not satisfied"


@settings(max_examples=120, deadline=None)
@given(
    rows=st.lists(
        st.tuples(
            st.integers(0, 40), st.floats(0.05, 12), st.floats(0.1, 8), st.floats(0, 60),
            st.floats(-2, 3), st.floats(0.1, 6),
        ),
        min_size=0, max_size=30,
    )
)
async def test_property_all_criteria_implies_each_criterion_and_the_union_rule(rows):
    result = await _result()
    base = result.signals[0]
    built = []
    for index, (a, ror_low, prr, chi2, ic025, eb05) in enumerate(rows):
        row = _variant(base, reaction=f"p{index}", a=a, ror_ci95_lower=ror_low, prr=prr, chi2_yates=chi2, ic025=ic025, eb05=eb05)
        met = row_criteria(row)
        built.append(row.model_copy(update={"is_signal": bool(met["ror025"] or met["evans"])}))
    block = signal_concordance(result.model_copy(update={"signals": built}))
    counts = block["counts"]
    assert block["screened"] == len(built)
    assert counts["all_four"] <= min(counts["ror025"], counts["evans"], counts["ic025"], counts["eb05"])
    assert counts["all_four"] <= counts["union_rule"] <= block["screened"]
    assert block["union_only"] == counts["union_rule"] - counts["all_four"]


async def test_the_report_and_provenance_state_the_block_and_the_dedup_tier():
    result = await _result()
    text = render_markdown(result)
    assert "信号一致性" in text and "四项同时满足" in text and "筛查的反应 PT" in text
    assert "**病例去重**:openFDA live,无病例级去重" in text
    assert signal_concordance(result)["dedup_tier"]["tier"] == "openfda_live"
    frozen = result.model_copy(update={"data_source": "frozen_faers", "snapshot_deduplication": "latest_case_version", "snapshot_id": "s1"})
    assert "已按病例去重(latest_case_version)" in render_markdown(frozen)
    assert signal_concordance(frozen)["dedup_tier"] == {
        "tier": "frozen_faers", "deduplication": "latest_case_version",
        "label_zh": "冻结 FAERS 快照,已按病例去重(latest_case_version)",
    }
    assert signal_provenance(result)["data_source"] == "openfda_live"


# ---- overlapped independent reads ----------------------------------------------------------------


class SlowEvidence:
    enabled = True

    def __init__(self, delay):
        self.delay, self.started, self.cancelled = delay, 0, False

    async def search_guidelines(self, query, count=5):
        self.started += 1
        try:
            await asyncio.sleep(self.delay)
        except asyncio.CancelledError:
            self.cancelled = True
            raise
        return []


class SlowCountsOpenFDA(StubOpenFDA):
    """Every count and top-PT read costs a fixed delay, so the wall time shows what overlaps."""

    def __init__(self, delay):
        super().__init__()
        self.delay = delay
        self.live = 0
        self.peak = 0

    async def _slow(self):
        self.live += 1
        self.peak = max(self.peak, self.live)
        try:
            await asyncio.sleep(self.delay)
        finally:
            self.live -= 1

    async def count_total(self, search=None):
        await self._slow()
        return await super().count_total(search)

    async def count_terms(self, field, search=None, *, limit=100):
        await self._slow()
        return await super().count_terms(field, search, limit=limit)


async def test_the_guideline_search_overlaps_the_signal_reads_and_the_outputs_are_unchanged():
    serial_evidence = 0.5
    evidence = SlowEvidence(serial_evidence)
    pipeline = AnalysisPipeline(openfda=SlowCountsOpenFDA(0.01), llm=StubLLM(), evidence=evidence)
    started = time.monotonic()
    result = await pipeline.run("Atorvastatin", ["肌痛"])
    elapsed = time.monotonic() - started
    baseline = await AnalysisPipeline(openfda=SlowCountsOpenFDA(0.01), llm=StubLLM(), evidence=None).run("Atorvastatin", ["肌痛"])
    assert evidence.started == 1 and result.evidence.status != "failed" and result.evidence.enabled
    # Run serially the 0.5 s search would add to the baseline; overlapped, it hides inside the signal reads.
    assert elapsed < serial_evidence + 0.15, elapsed
    assert [r.model_dump(mode="json", exclude={"generated_at"}) for r in result.signals] == [
        r.model_dump(mode="json", exclude={"generated_at"}) for r in baseline.signals
    ]


async def test_no_label_or_guideline_call_is_spent_on_a_drug_with_no_reports():
    evidence = SlowEvidence(0.01)
    with pytest.raises(NoDataError):
        await AnalysisPipeline(openfda=EmptyOpenFDA(), llm=StubLLM(), evidence=evidence).run("Atorvastatin", ["肌痛"])
    assert evidence.started == 0


async def test_a_failing_signal_read_cancels_the_pending_cross_check():
    class Boom(StubOpenFDA):
        async def count_terms(self, field, search=None, *, limit=100):
            if field == "patient.reaction.reactionmeddrapt.exact":
                raise RuntimeError("openFDA down")
            return await super().count_terms(field, search, limit=limit)

    evidence = SlowEvidence(5.0)
    with pytest.raises(RuntimeError, match="openFDA down"):
        await AnalysisPipeline(openfda=Boom(), llm=StubLLM(), evidence=evidence).run("Atorvastatin", ["肌痛"])
    assert evidence.started == 1 and evidence.cancelled is True


async def test_gather_all_cancels_siblings_when_one_fails():
    cancelled = []

    async def slow():
        try:
            await asyncio.sleep(5)
        except asyncio.CancelledError:
            cancelled.append(1)
            raise

    async def fail():
        raise ValueError("x")

    with pytest.raises(ValueError):
        await gather_all(slow(), fail(), slow())
    assert cancelled == [1, 1]


async def test_a_universe_table_reads_its_counts_together():
    live = {"now": 0, "peak": 0}

    async def count(search):
        live["now"] += 1
        live["peak"] = max(live["peak"], live["now"])
        await asyncio.sleep(0.02)
        live["now"] -= 1
        return 10

    same = LiveUniverse("d", 100, None, 2000, None, 100)
    table, _ = await same.table(count, "r")
    assert live["peak"] == 2 and table is not None
    live.update(now=0, peak=0)
    different = LiveUniverse("d", 100, "bg", 2000, "dbg", 150)
    await different.table(count, "r")
    assert live["peak"] == 3


# ---- M11: the request is bounded before anything is spent -------------------------------------------


def _request(tmp_path, body):
    path = tmp_path / "request.json"
    path.write_text(json.dumps(body), encoding="utf-8")
    return path


async def _fake_run(drug, reactions, **_):
    raise AssertionError("a refused request must not reach the pipeline")


@pytest.mark.parametrize(
    "body",
    [
        {"drug": "x" * 201},
        {"drug": "metformin", "reactions": [f"reaction {i}" for i in range(21)]},
        {"drug": "metformin", "reactions": ["y" * 201]},
        {"drug": "metformin", "reactions": "lactic acidosis"},
    ],
)
def test_counterexamples_oversized_requests_are_refused_before_any_call(tmp_path, monkeypatch, body):
    monkeypatch.setattr(evimed_runner, "run_to_files", _fake_run)
    out = tmp_path / "out"
    assert evimed_runner.run(_request(tmp_path, body), out) == 1
    result = json.loads((out / "result.json").read_text(encoding="utf-8"))
    assert result["status"] == "failed" and result["error"]


def test_positive_control_the_limits_themselves_are_accepted_and_repeats_collapse(tmp_path, monkeypatch):
    seen = {}

    async def capture(drug, reactions, **kwargs):
        seen.update(drug=drug, reactions=reactions)
        out = kwargs["outdir"]
        (out / "safety-report.md").write_text("#", encoding="utf-8")
        (out / "signals.csv").write_text("a\n", encoding="utf-8")
        return {"markdown": out / "safety-report.md", "csv": out / "signals.csv", "docx": None, "pdf": None}

    monkeypatch.setattr(evimed_runner, "run_to_files", capture)
    reactions = ["r" * 200] + [f"reaction {i}" for i in range(17)] + ["reaction 3", "  "]
    assert len(reactions) == 20
    assert evimed_runner.run(_request(tmp_path, {"drug": "d" * 200, "reactions": reactions}), tmp_path / "out") == 0
    assert seen["drug"] == "d" * 200 and len(seen["reactions"]) == 18 and seen["reactions"][0] == "r" * 200


def test_the_runner_publishes_each_stage_to_the_progress_file(tmp_path, monkeypatch):
    target = tmp_path / "progress.json"
    monkeypatch.setenv("EVIMED_JOB_PROGRESS_FILE", str(target))
    seen = []

    async def staged(drug, reactions, *, on_stage, outdir, **_):
        for stage, status in (("normalize", "started"), ("normalize", "finished"), ("signals", "started"),
                              ("evidence", "started"), ("signals", "finished"), ("evidence", "finished")):
            on_stage(stage, status, {"rows": 4} if status == "finished" and stage == "signals" else {})
            seen.append(json.loads(target.read_text(encoding="utf-8")))
        (outdir / "safety-report.md").write_text("#", encoding="utf-8")
        (outdir / "signals.csv").write_text("a\n", encoding="utf-8")
        return {"markdown": outdir / "safety-report.md", "csv": outdir / "signals.csv", "docx": None, "pdf": None}

    monkeypatch.setattr(evimed_runner, "run_to_files", staged)
    assert evimed_runner.run(_request(tmp_path, {"drug": "metformin"}), tmp_path / "out") == 0
    percents = [item["percent"] for item in seen]
    assert percents == sorted(percents), "overlapped stages never move the bar back"
    assert seen[-1]["percent"] == 80 and seen[4]["counts"] == {"rows": 4}


def test_the_job_result_carries_the_concordance_and_says_onset_was_not_computed(tmp_path, monkeypatch):
    async def run(drug, reactions, *, outdir, **_):
        (outdir / "safety-report.md").write_text("#", encoding="utf-8")
        (outdir / "signals.csv").write_text("a\n", encoding="utf-8")
        (outdir / "signal-provenance.json").write_text(
            json.dumps({"modules": {}, "signal_concordance": {"screened": 30, "counts": {"all_four": 0}}}), encoding="utf-8"
        )
        return {"markdown": outdir / "safety-report.md", "csv": outdir / "signals.csv", "docx": None, "pdf": None,
                "provenance": outdir / "signal-provenance.json"}

    monkeypatch.setattr(evimed_runner, "run_to_files", run)
    out = tmp_path / "out"
    assert evimed_runner.run(_request(tmp_path, {"drug": "metformin"}), out) == 0
    result = json.loads((out / "result.json").read_text(encoding="utf-8"))
    assert result["signalConcordance"] == {"screened": 30, "counts": {"all_four": 0}}
    assert result["timeToOnsetAvailable"] is False


def test_the_skill_reads_the_onset_flag_instead_of_a_blanket_denial():
    from pathlib import Path

    skill = (Path(__file__).resolve().parents[3] / "OpenScience/capability-skills/adr-analysis/SKILL.md").read_text(encoding="utf-8")
    assert "Time-to-onset is not computed by this workflow" not in skill
    assert "timeToOnsetAvailable" in skill and "time_to_onset_available" in skill
    assert "signalConcordance" in skill and "dedup_tier" in skill
