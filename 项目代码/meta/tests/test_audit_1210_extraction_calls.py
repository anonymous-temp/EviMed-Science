"""audit-1210 F-META-P (R-CALLS MC-11): a study's characteristics and outcomes are asked together.

Neither prompt contains the other's answer, yet the two calls of one study ran one after another
(~30-90 s each on a full paper, 33 studies on 8 workers). They now run together; the study that is
extracted, its failure and the failure's cause are what the one-after-another order gave.
"""
import threading
import time

import pytest
from hypothesis import example, given, settings, strategies as st

from new_meta.agents.data_extraction_agent import DataExtractionAgent, OutcomeList, StudyExtractionFailed
from new_meta.core.project import Project
from new_meta.schemas.protocol import PICO, ResearchProtocol
from new_meta.schemas.study import StudyCharacteristics

SOURCE = "Adults with CKD were randomized to Drug or placebo. The renal endpoint HR was 0.38 (95% CI 0.12 to 1.22)."


def _protocol():
    return ResearchProtocol(research_question="Drug versus placebo for renal progression",
                            pico=PICO(population="CKD", intervention="Drug", comparator="Placebo",
                                      outcome_primary="Kidney failure"),
                            review_family="intervention_rct", primary_outcome_type="time_to_event", effect_measure="HR")


def _run(tmp_path_factory, delays, failing, title):
    agent = DataExtractionAgent()
    calls = []
    lock = threading.Lock()

    def extract(prompt, schema, identity):
        with lock:
            calls.append(schema.__name__)
        time.sleep(delays[0 if schema is StudyCharacteristics else 1] / 1000)
        if schema.__name__ in failing:
            raise StudyExtractionFailed(identity, schema.__name__, [{"attempt": 1, "error_type": "X", "status_code": None}])
        if schema is OutcomeList:
            return OutcomeList.model_validate({"outcomes": [{
                "outcome_name": "Kidney failure", "comparative_design": "", "outcome_type": "time_to_event", "hazard_ratio": 0.38,
                "hr_ci_lower": 0.12, "hr_ci_upper": 1.22, "reported_effect_measure": "HR",
                "source_quote": "The renal endpoint HR was 0.38 (95% CI 0.12 to 1.22)."}]})
        return StudyCharacteristics(study_id="S", pmid="S", title=title)

    agent._extract_with_retry = extract
    project = Project("calls", output_dir=tmp_path_factory.mktemp("extraction"))
    try:
        study = agent._extract_single({"pmid": "S"}, {"full_text": SOURCE}, _protocol(), project)
        return "ok", study.model_dump_json(), sorted(calls)
    except StudyExtractionFailed as exc:
        return "failed", exc.failure["schema"], sorted(calls)


@settings(max_examples=60, deadline=None)
@given(delays=st.tuples(st.integers(0, 8), st.integers(0, 8)),
       failing=st.sets(st.sampled_from(["StudyCharacteristics", "OutcomeList"])),
       title=st.text(min_size=1, max_size=20, alphabet="abcdefg XYZ"))
@example(delays=(0, 8), failing={"StudyCharacteristics", "OutcomeList"}, title="t")
@example(delays=(8, 0), failing={"OutcomeList"}, title="t")
def test_MC_11_the_two_reads_of_a_study_run_together_with_the_serial_result(tmp_path_factory, delays, failing, title):
    result = _run(tmp_path_factory, delays, failing, title)
    assert result[2] == ["OutcomeList", "StudyCharacteristics"]  # both are asked, once each
    if not failing:
        assert result[0] == "ok" and f'"title":"{title}"' in result[1].replace(": ", ":") and "Kidney failure" in result[1]
    else:
        # the characteristics read decides the failure when both fail, as when it was asked first
        assert result[:2] == ("failed", "StudyCharacteristics" if "StudyCharacteristics" in failing else "OutcomeList")


def test_MC_11_wall_time_of_the_stand_in_study_is_one_call_not_two(tmp_path_factory):
    def timed(delays):
        started = time.perf_counter()
        assert _run(tmp_path_factory, delays, set(), "t")[0] == "ok"
        return time.perf_counter() - started

    overhead = timed((0, 0))
    elapsed = timed((80, 80))
    print(f"MC-11 stand-in study, two 80 ms calls: {elapsed:.3f} s, {overhead:.3f} s of it the study's own work "
          "(one after another: 0.160 s more)")
    assert elapsed - overhead < 0.128
