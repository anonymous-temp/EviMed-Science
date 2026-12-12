"""audit-1210 F-META-P (R-CALLS MC-14): the analysis judgments of the studies run together.

`resolve_analysis_judgments` asked the model once per study with unresolved rows, one study after another,
in every unattended (hosted) job. The requests are independent; they now run on a pool under the request
cap and are written back in study order, so the decisions file and the warnings are the ones the
one-after-another order gave, whichever study answers first.
"""
import json
import re
import threading
import time
from unittest import mock

from hypothesis import HealthCheck, example, given, settings, strategies as st

from new_meta.core import autonomous_analysis
from new_meta.core.agent_base import BaseAgent
from new_meta.core.autonomous_analysis import AnalysisJudgment, RowJudgment, resolve_analysis_judgments
from new_meta.core.extraction_verification import calculation_fields
from new_meta.schemas.protocol import ResearchProtocol
from new_meta.schemas.study import ExtractedStudy
from test_partial_delivery import _uncertain_pairwise
from test_primary_analysis_alignment import SOURCE


def _studies(tmp_path, count):
    project, protocol, studies = _uncertain_pairwise(tmp_path)
    base = studies[0]
    studies = [base]
    for number in range(2, count + 1):
        copy = ExtractedStudy.model_validate(base.model_dump())
        copy.characteristics.study_id = f"S{number}"
        copy.outcomes[0].events_intervention = 5 + number
        studies.append(copy)
    project.save_json("all_extractions.json", studies, subdir="extraction")
    project.save_json("parsed_papers.json", {f"S{n}": {"full_text": SOURCE} for n in range(1, count + 1)}, subdir="papers")
    return project, protocol, studies


def _run(tmp_path_factory, count, workers, delays, failing, same_trial):
    project, protocol, studies = _studies(tmp_path_factory.mktemp("analysis"), count)
    seen = []
    lock = threading.Lock()

    def respond(self, prompt, schema, **kwargs):
        request = json.loads(prompt.split("REQUEST_JSON\n", 1)[1])
        study_id = request["study_id"]
        with lock:
            seen.append(study_id)
        time.sleep(delays[int(study_id[1:]) % len(delays)] / 1000)
        if study_id in failing:
            raise ValueError("offline judgment unavailable")
        study = next(item for item in studies if item.characteristics.study_id == study_id)
        parsed = ResearchProtocol.model_validate(request["protocol"])
        return AnalysisJudgment(rows=[RowJudgment(
            outcome_index=0, include=True, rationale=f"Use the estimate of {study_id}.",
            assumptions=["Independence is assumed."], trial_id="S1" if study_id in same_trial else study_id,
            numeric_quotes={field: SOURCE for field in calculation_fields(study.outcomes[0], parsed)})])

    with mock.patch.object(BaseAgent, "call_llm_structured", respond), \
            mock.patch.object(autonomous_analysis, "EXTRACTION_WORKERS", workers):
        resolve_analysis_judgments(project, protocol, studies)
    base = str(project.base_dir)
    text = (project.get_path("autonomous_analysis.json", subdir="analysis").read_text()
            + project.get_path("pipeline_warnings.json").read_text()) if (project.base_dir / "pipeline_warnings.json").exists() \
        else project.get_path("autonomous_analysis.json", subdir="analysis").read_text()
    text = re.sub(r'"timestamp": [0-9.]+', '"timestamp": 0', text)  # the warnings carry the clock
    return text.replace(base, "<project>"), sorted(seen)


@settings(max_examples=30, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(count=st.integers(1, 6), workers=st.integers(2, 8),
       delays=st.lists(st.integers(0, 8), min_size=1, max_size=6),
       failing=st.sets(st.sampled_from(["S1", "S2", "S3", "S4", "S5", "S6"]), max_size=3),
       same_trial=st.sets(st.sampled_from(["S2", "S3", "S4", "S5", "S6"]), max_size=3))
@example(count=3, workers=4, delays=[8, 0, 4], failing={"S2"}, same_trial=set())
@example(count=4, workers=8, delays=[0, 8], failing=set(), same_trial={"S3", "S4"})
def test_MC_14_judgments_in_parallel_write_the_decisions_and_warnings_of_the_serial_order(
        tmp_path_factory, count, workers, delays, failing, same_trial):
    parallel = _run(tmp_path_factory, count, workers, delays, failing, same_trial)
    serial = _run(tmp_path_factory, count, 1, delays, failing, same_trial)
    assert parallel == serial
    # same requests as the serial order (a refused answer is re-asked by the bounded retry, as before);
    # a study that answers is asked exactly once
    assert all(serial[1].count(f"S{n}") == 1 for n in range(1, count + 1) if f"S{n}" not in failing)
    assert {f"S{n}" for n in range(1, count + 1)} == set(serial[1])


def test_MC_14_wall_time_of_the_stand_in_job_falls_with_the_worker_count(tmp_path_factory):
    started = time.perf_counter()
    _run(tmp_path_factory, 6, 1, [60], set(), set())
    serial = time.perf_counter() - started
    started = time.perf_counter()
    _run(tmp_path_factory, 6, 6, [60], set(), set())
    parallel = time.perf_counter() - started
    print(f"MC-14 stand-in, 6 studies x 60 ms: 1 worker {serial:.2f} s, 6 workers {parallel:.2f} s")
    assert serial - parallel > 0.2
