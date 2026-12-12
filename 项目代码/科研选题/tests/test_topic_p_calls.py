"""F-TOPIC-P (2026-12-11): the report nobody reads, the serial judge, the checks that came late, the job without a deadline.

``tests/fixtures/topic_p_report_path_before.json`` holds what 40 generated jobs produced on the tree before
this change (HEAD 299dd03fc, produced by ``tests/topic_cases.py``): the hash of every file the adapter
hands to the run, the labels, and the number of calls made to the model and to the judge.
"""

import asyncio
import json
import threading
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from hypothesis import example, given, settings, strategies as st

import evimed_runner
from config.language import titles
from config.settings import settings as engine_settings
from design_helpers import internal_record, pubmed_record, pubmed_xml
from models.schemas import LiteratureRecord, ModuleOutput
from services.judge_pool import run_judge_calls
from services.pubmed_service import PubMedSearchService
from services.study_design import CLINICAL_DESIGNS, LABELS, resolve_designs
import topic_cases
from topic_cases import MODULES, build_case, digest, run_case, scrub

BEFORE = json.loads((Path(__file__).parent / "fixtures" / "topic_p_report_path_before.json").read_text(encoding="utf-8"))
SEEDS = sorted(int(seed) for seed in BEFORE)
PROP = settings(max_examples=100, deadline=None)
LABEL_KEYS = ("unsupportedValues", "malformedPmids", "placeholders", "uncalibratedScores")
NEW_RESULT_KEYS = {"narrativeReport", "reportNote", "designUnjudged", "designUnjudgedCount"}


@pytest.fixture(scope="module", autouse=True)
def _no_retry_pause():
    """The judge's retry interval grows from this; the tests that fail calls on purpose need not wait for it."""
    patch = pytest.MonkeyPatch()
    patch.setattr(engine_settings, "JUDGE_RETRY_BACKOFF_SECONDS", 0.0)
    yield
    patch.undo()


def _non_report(entries):
    return [item for item in entries if item["where"] != "report"]


# ---------------------------------------------------------------------------- TOPIC-P1: the report

@pytest.mark.parametrize("seed", SEEDS)
def test_TOPIC_P1_the_hosted_path_asks_for_no_prose_and_every_file_the_run_reads_is_unchanged(seed):
    before, case = BEFORE[str(seed)], build_case(seed)
    out = run_case(case, narrative=False)
    files, result = out["files"], out["result"]

    # Calls: the outline and the six chapters are gone; the judge is asked exactly as before.
    assert before["model_calls"] == 7 and out["calls"]["model"] == []
    assert len(out["calls"]["judge"]) == before["judge_calls"]

    # The files the skill tells the run to read and copy are byte-identical.
    assert {name: digest(files[name]) for name in before["unchanged"]} == before["unchanged"]
    run = scrub(json.loads(files["research-topic-run.json"]))
    core = {key: value for key, value in run.items() if key not in {"content", "releaseReview"}}
    assert digest(json.dumps(core, sort_keys=True, ensure_ascii=False)) == before["run_core_sha"]

    # The result: the same, but for what the digest report changes (labels found in the report text, the report's
    # ledger entry) and the keys that say so.
    expected, got = dict(before["result"]), scrub(result)
    assert NEW_RESULT_KEYS <= set(got)
    assert got["narrativeReport"] is False and "no narrative chapters" in got["reportNote"]
    assert got["designUnjudged"] == [] and got["designUnjudgedCount"] == 0
    for key in NEW_RESULT_KEYS:
        got.pop(key)
    for key in LABEL_KEYS:
        assert _non_report(got.pop(key)) == _non_report(expected.pop(key))
    assert got["notices"] == expected["notices"]
    got_modules, expected_modules = dict(got.pop("modules")), dict(expected.pop("modules"))
    got_report, expected_report = got_modules.pop("report"), expected_modules.pop("report")
    assert got_modules == expected_modules and got_report["status"] == expected_report["status"]
    assert got == {key: value for key, value in expected.items() if key != "modules"}
    review = json.loads(files["research-topic-run.json"])["releaseReview"]
    assert review["notices"] == before["release_review"]["notices"]
    for key in LABEL_KEYS:
        assert _non_report(review[key]) == _non_report(before["release_review"][key])

    # The report: everything code built before and after the chapters is unchanged, and each chapter is the
    # module's own key findings under the heading the narrative chapter would have had.
    content, words = out["content"], titles(case["request"]["outputLanguage"])
    head, tail = before["before"], before["after"]
    assert (len(content[: head["length"]]), digest(content[: head["length"]])) == (head["length"], head["sha"])
    assert digest(content[len(content) - tail["length"]:]) == tail["sha"]
    middle = content[head["length"]: len(content) - tail["length"]]
    expected_chapters = []
    for number, module_id in enumerate(MODULES, start=2):
        lines = [f"## {number}. {words[module_id]}", "", f"### {words['key_findings']}", ""]
        lines += [f"- {insight}" for insight in case["modules"][module_id]["key_insights"][:5]]
        expected_chapters.append("\n".join(lines) + "\n")
    assert middle == "\n\n".join(expected_chapters)


@pytest.mark.parametrize("seed", SEEDS)
def test_TOPIC_P1_the_standalone_report_is_unchanged_when_its_chapters_are_asked_together(seed):
    before = BEFORE[str(seed)]
    out = run_case(build_case(seed), narrative=True, delay_seed=seed)
    files, result = out["files"], scrub(out["result"])

    assert digest(out["content"]) == before["content_sha"]
    assert len(out["calls"]["model"]) == before["model_calls"] == 7
    assert len(out["calls"]["judge"]) == before["judge_calls"]
    assert {name: digest(files[name]) for name in before["unchanged"]} == before["unchanged"]
    assert digest(json.dumps(scrub(json.loads(files["research-topic-run.json"])), sort_keys=True, ensure_ascii=False)) == before["run_sha"]
    assert result["narrativeReport"] is True and "reportNote" not in result
    for key in NEW_RESULT_KEYS:
        result.pop(key, None)
    assert result == before["result"]


@settings(max_examples=25, deadline=None)
@given(delay_seed=st.integers(0, 10**6))
@example(delay_seed=0)
def test_TOPIC_P1_chapter_order_does_not_depend_on_the_order_the_model_answers_in(delay_seed):
    before = BEFORE["3"]
    out = run_case(build_case(3), narrative=True, delay_seed=delay_seed)
    assert digest(out["content"]) == before["content_sha"]


# ---------------------------------------------------------------------------- TOPIC-P2: the judge pool

@st.composite
def _calls(draw):
    keys = draw(st.lists(st.integers(0, 10**4), min_size=0, max_size=40, unique=True))
    return [(key, "J19", {"n": key, "delay": draw(st.floats(0, 0.004)), "fail": draw(st.booleans())}) for key in keys]


@PROP
@given(calls=_calls(), workers=st.integers(1, 8))
@example(calls=[(1, "J19", {"n": 1, "delay": 0.0, "fail": False})], workers=1)
def test_TOPIC_P2_the_pool_answers_per_key_whatever_order_the_calls_finish_in(calls, workers):
    flaky = {key for key, _site, payload in calls if payload["fail"]}
    inflight, peak, lock, seen = [0], [0], threading.Lock(), {}

    def ask(site, payload):
        with lock:
            inflight[0] += 1
            peak[0] = max(peak[0], inflight[0])
            seen[payload["n"]] = seen.get(payload["n"], 0) + 1
        time.sleep(payload["delay"])
        with lock:
            inflight[0] -= 1
        if payload["n"] in flaky:
            raise TimeoutError("down")
        return {"studyType": "RCT", "n": payload["n"]}

    outcomes = run_judge_calls(ask, calls, workers=workers, attempts=3, backoff=0.0)

    assert list(outcomes) == [key for key, _site, _payload in calls]
    assert peak[0] <= workers
    for key, _site, _payload in calls:
        if key in flaky:
            # a failure belongs to its own call: bounded tries, then recorded for that key
            assert seen[key] == 3 and outcomes[key].failure == "error:TimeoutError" and outcomes[key].verdict is None
        else:
            assert seen[key] == 1 and outcomes[key].failure is None and outcomes[key].verdict == {"studyType": "RCT", "n": key}


def test_TOPIC_P2_the_retry_waits_longer_each_time_and_a_set_event_starts_nothing_more():
    waits, asked = [], []

    def ask(site, payload):
        asked.append(payload)
        raise OSError("down")

    outcomes = run_judge_calls(ask, [(0, "J19", {})], workers=1, attempts=4, backoff=0.5, sleep=waits.append)
    assert waits == [0.5, 1.0, 2.0] and len(asked) == 4 and outcomes[0].failure == "error:OSError"

    stop = threading.Event()
    stop.set()
    asked.clear()
    cancelled = run_judge_calls(ask, [(i, "J19", {}) for i in range(5)], workers=2, attempts=2, backoff=0.0, cancel=stop)
    assert asked == [] and {outcome.failure for outcome in cancelled.values()} == {"cancelled"}


def test_TOPIC_P2_a_call_that_answers_with_no_verdict_is_not_asked_again():
    asked = []
    outcomes = run_judge_calls(lambda site, payload: asked.append(1), [(0, "J19", {})], workers=1, attempts=3, backoff=0.0)
    assert asked == [1] and outcomes[0].failure is None and outcomes[0].verdict is None


def _serial_design(spec, verdict):
    """The design before this change, one record at a time: the closed rules, the judge, the MeSH check tags."""
    texts = [kind.lower() for kind in spec["types"]]
    for needle, design in (
        ("meta-analysis", "Meta-analysis"), ("systematic review", "Systematic Review"),
        ("randomized controlled trial", "RCT"), ("clinical trial", "Clinical Trial"), ("review", "Review"),
        ("case report", "Case Report"), ("comparative study", "Comparative Study"),
    ):
        if any(needle in text for text in texts):
            return design
    label = verdict.get("studyType") if isinstance(verdict, dict) else None
    if isinstance(label, str) and label in LABELS:
        return LABELS[label]
    mesh = [term.lower() for term in spec["mesh"]]
    return "Animal Study" if "animals" in mesh and "humans" not in mesh else "Other"


_TYPES = st.lists(st.sampled_from([
    "Journal Article", "Randomized Controlled Trial", "Review", "Systematic Review", "Meta-Analysis",
    "Case Reports", "Comparative Study", "Clinical Trial, Phase II", "Letter",
]), max_size=3)
_SPEC = st.fixed_dictionaries({
    "types": _TYPES,
    "mesh": st.lists(st.sampled_from(["Humans", "Animals", "Mice", "Adult"]), max_size=3),
    "title": st.text(alphabet="abcdef", min_size=1, max_size=12),
    "verdict": st.sampled_from([None, {"studyType": "RCT"}, {"studyType": "observational"}, {"studyType": "review"},
                                {"studyType": "case-report"}, {"studyType": "meta-analysis"}, {"studyType": "other"},
                                {"studyType": "not-a-label"}, {"confidence": 1}]),
    "fails": st.booleans(),
})


@PROP
@given(specs=st.lists(_SPEC, min_size=0, max_size=30), workers=st.integers(1, 6))
@example(specs=[], workers=1)
def test_TOPIC_P2_the_design_of_each_record_is_what_the_serial_judge_gave_in_the_same_order(specs, workers):
    articles = [
        pubmed_xml(pmid=str(100 + index), title=f"{spec['title']} {index}", types=spec["types"], mesh=spec["mesh"])
        for index, spec in enumerate(specs)
    ]
    records = PubMedSearchService()._parse_pubmed_xml("<PubmedArticleSet>" + "".join(articles) + "</PubmedArticleSet>")
    assert len(records) == len(specs)
    by_title = {f"{spec['title']} {index}": spec for index, spec in enumerate(specs)}

    def ask(site, payload):
        spec = by_title[payload["title"]]
        if spec["fails"]:
            raise RuntimeError("judge down")
        return spec["verdict"]

    unjudged = resolve_designs(records, workers=workers, ask=ask)

    for index, (record, spec) in enumerate(zip(records, specs)):
        verdict = None if spec["fails"] else spec["verdict"]
        assert record.study_design == _serial_design(spec, verdict)
        assert record.is_clinical == (record.study_design in CLINICAL_DESIGNS)
        assert record._design_request is None
    # Only records the judge was asked about can be unjudged, and each is named once with its reason.
    asked = [r for r, spec in zip(records, specs) if not _serial_rule(spec)]
    assert {item["id"] for item in unjudged} <= {r.id for r in asked}
    assert [item["id"] for item in unjudged] == [r.id for r in asked if _unjudged(by_title[r.title])]


def _serial_rule(spec):
    texts = [kind.lower() for kind in spec["types"]]
    return any(
        needle in text for text in texts
        for needle in ("meta-analysis", "systematic review", "randomized controlled trial", "clinical trial", "review",
                       "case report", "comparative study")
    )


def _unjudged(spec):
    if spec["fails"]:
        return True
    verdict = spec["verdict"]
    return not (isinstance(verdict, dict) and verdict.get("studyType") in LABELS)


def test_TOPIC_P2_a_failure_for_one_record_leaves_the_others_judged_and_names_it():
    records = [pubmed_record(pmid=str(n), title=f"t{n}", abstract="x") for n in range(6)]

    def ask(site, payload):
        if payload["title"] == "t2":
            raise RuntimeError("down")
        return {"studyType": "observational"}

    unjudged = resolve_designs(records, workers=3, ask=ask)
    assert [r.study_design for r in records] == ["Cohort", "Cohort", "Other", "Cohort", "Cohort", "Cohort"]
    assert unjudged == [{"id": "pubmed_2", "reason": "error:RuntimeError"}]


def test_TOPIC_P2_the_internal_index_keeps_the_clinical_flag_it_states():
    stated = internal_record("", title="a", abstract="b", is_clinical=False)
    derived = internal_record("", title="a", abstract="b")
    resolve_designs([stated, derived], ask=lambda site, payload: {"studyType": "RCT"})
    assert (stated.study_design, stated.is_clinical) == ("RCT", False)
    assert (derived.study_design, derived.is_clinical) == ("RCT", True)


def test_TOPIC_P2_designs_are_asked_only_for_records_that_stay_in_the_evidence_set(monkeypatch):
    """The same article from the index and from PubMed, and an unrelated one, are not put to the design judge."""
    from services import task_service
    from services.pubmed_service import PubMedSearchResult, SubQueryOutcome

    service = task_service.TaskService()
    pubmed_records = [pubmed_record(pmid="1", title="Dup", abstract="x"), pubmed_record(pmid="2", title="Off topic", abstract="y"),
                      pubmed_record(pmid="3", title="Kept", abstract="z")]
    index_records = [internal_record("", title="Dup", abstract="x", id="9", doi=None)]
    index_records[0].pmid = "1"
    asked = []

    async def understand(_p):
        return {
            "pico_entities": {"population": [], "intervention": [], "comparison": [], "outcome": []},
            "synonyms": {}, "logical_structure": "", "concept_groups": [], "sub_queries": ["q"],
        }

    async def internal(_text):
        return index_records, None

    async def pubmed(sub_queries, max_results, date_range):
        return PubMedSearchResult(records=pubmed_records, outcomes=[SubQueryOutcome(query="q", status="ok", attempts=1)])

    monkeypatch.setattr("services.task_service.llm_service.analyze_query_structure", understand)
    monkeypatch.setattr(task_service, "search_internal_db_with_status", internal)
    monkeypatch.setattr(service.pubmed_service, "search_with_subqueries", pubmed)
    monkeypatch.setattr(task_service, "judge_ask", lambda site, payload: {"relation": "unrelated" if payload["title"] == "Off topic" else "related"})
    monkeypatch.setattr("services.study_design.judge_ask", lambda site, payload: asked.append(payload["title"]) or {"studyType": "RCT"})

    async def go():
        task = await service.create_task("a question", {})
        await service.start_retrieval_and_planning(task.task_id)
        return task

    task = asyncio.run(go())
    assert sorted(asked) == ["Dup", "Kept"]
    assert {r.id for r in task.evidence_records} == {"pubmed_1", "pubmed_3"}
    assert all(r.study_design == "RCT" for r in task.evidence_records)


def test_TOPIC_P5_the_event_loop_keeps_running_while_the_relevance_judge_works(monkeypatch):
    """The screen used to run on the loop itself: the progress file and the job deadline could not tick during it."""
    from services import task_service
    from services.pubmed_service import PubMedSearchResult, SubQueryOutcome

    service = task_service.TaskService()
    records = [LiteratureRecord(id=f"pubmed_{n}", pmid=str(n), title=f"t{n}", abstract="x", study_design="RCT") for n in range(24)]
    ticks = []

    async def understand(_p):
        return {
            "pico_entities": {"population": [], "intervention": [], "comparison": [], "outcome": []},
            "synonyms": {}, "logical_structure": "", "concept_groups": [], "sub_queries": ["q"],
        }

    async def internal(_text):
        return [], None

    async def pubmed(sub_queries, max_results, date_range):
        return PubMedSearchResult(records=records, outcomes=[SubQueryOutcome(query="q", status="ok", attempts=1)])

    def slow_judge(site, payload):
        time.sleep(0.02)
        return {"relation": "related"}

    async def ticker():
        while True:
            ticks.append(1)
            await asyncio.sleep(0.002)

    monkeypatch.setattr("services.task_service.llm_service.analyze_query_structure", understand)
    monkeypatch.setattr(task_service, "search_internal_db_with_status", internal)
    monkeypatch.setattr(service.pubmed_service, "search_with_subqueries", pubmed)
    monkeypatch.setattr(task_service, "judge_ask", slow_judge)

    async def go():
        task = await service.create_task("a question", {})
        clock = asyncio.ensure_future(ticker())
        await service.start_retrieval_and_planning(task.task_id)
        before = len(ticks)
        clock.cancel()
        return before

    # 24 calls of 20 ms on 8 workers take about 60 ms; a loop that is held counts almost no ticks in that time
    assert asyncio.run(go()) >= 10


# ---------------------------------------------------------------------------- TOPIC-P3: hotspot batches

@PROP
@given(
    count=st.integers(0, 130),
    plan=st.lists(st.sampled_from(["ok", "ok", "fail", "slow"]), min_size=1, max_size=4),
)
@example(count=0, plan=["ok"])
def test_TOPIC_P3_the_hotspot_counts_are_the_serial_counts_for_any_finishing_order(count, plan):
    import re
    from modules.new_analysis_modules import M2_ResearchEcosystemModule

    module = M2_ResearchEcosystemModule.__new__(M2_ResearchEcosystemModule)
    records = [LiteratureRecord(id=str(i), title=f"title {i}") for i in range(count)]
    categories = module._HOTSPOT_CATEGORIES

    def batch_of(prompt):
        return int(re.search(r"title (\d+)", prompt).group(1)) // module._HOTSPOT_BATCH

    def labels_of(index):
        return [categories[index % len(categories)]] if index % 5 else []

    async def complete(prompt, **kwargs):
        step = plan[batch_of(prompt) % len(plan)]
        if step == "slow":
            await asyncio.sleep(0.003)
        if step == "fail":
            raise RuntimeError("down")
        first = batch_of(prompt) * module._HOTSPOT_BATCH
        lines = [line for line in prompt.splitlines() if re.match(r"^\d+\. ", line)]
        return json.dumps({"items": [{"i": position, "categories": labels_of(first + position)} for position in range(len(lines))]})

    expected = {}
    for index in range(count):
        step = plan[(index // module._HOTSPOT_BATCH) % len(plan)]
        labels = [] if step == "fail" else labels_of(index)
        for label in labels or [module._HOTSPOT_UNCLASSIFIED]:
            expected[label] = expected.get(label, 0) + 1

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr("modules.new_analysis_modules.llm_service.client", object())
        patch.setattr("modules.new_analysis_modules.llm_service.complete", complete)
        counts = asyncio.run(module._classify_research_hotspots(records))
    assert dict(counts) == expected


# ---------------------------------------------------------------------------- TOPIC-P4: checks before the first model call

@PROP
@given(direction=st.text(alphabet="0123456789 .,;:-!?()[]/%+*=\t", min_size=1, max_size=40))
@example(direction="12")
@example(direction="-")
@example(direction=" 7 ")
def test_TOPIC_P4_a_direction_with_no_words_is_refused_before_any_model_call(direction, tmp_path_factory):
    service = SimpleNamespace(create_task=AsyncMock(), process_task=AsyncMock(), narrative_report=False)
    with pytest.raises(evimed_runner.NoInput) as refused:
        asyncio.run(evimed_runner._analyze_with_service(
            {"researchDirection": direction}, tmp_path_factory.mktemp("refused"), service))
    assert refused.value.missing == "researchDirection"
    service.create_task.assert_not_called()
    service.process_task.assert_not_called()


def test_TOPIC_P4_a_refused_direction_ends_as_the_named_no_input_outcome(tmp_path):
    request = tmp_path / "request.json"
    request.write_text(json.dumps({"researchDirection": "12"}), encoding="utf-8")
    assert evimed_runner.run(request, tmp_path / "out") == 1
    result = json.loads((tmp_path / "out" / "result.json").read_text(encoding="utf-8"))
    assert result["status"] == "no_input" and result["missing"] == "researchDirection"


# ---------------------------------------------------------------------------- TOPIC-P5: the whole-job deadline

class _SlowService:
    """A job that produced something and then never finishes."""

    narrative_report = False

    def __init__(self, records, modules, stats=True):
        self.records, self.modules, self.stats = records, modules, stats

    async def create_task(self, direction, context):
        self.task = SimpleNamespace(
            task_id="task-1", current_phase="执行模块: M3", progress_percentage=10, evidence_records=self.records,
            evidence_stats=SimpleNamespace(model_dump=lambda mode="json": {"evidence_count": len(self.records)}) if self.stats else None,
            module_outputs=self.modules, blueprint=None,
        )
        return self.task

    async def process_task(self, task_id):
        await asyncio.sleep(60)


@PROP
@given(n_records=st.integers(0, 4), n_modules=st.integers(0, 3), stats=st.booleans())
@example(n_records=2, n_modules=1, stats=True)
def test_TOPIC_P5_a_job_past_its_deadline_ends_with_a_named_code_and_what_it_had_produced(
    n_records, n_modules, stats, tmp_path_factory
):
    out = tmp_path_factory.mktemp("deadline")
    records = [LiteratureRecord(id=f"pubmed_{i}", pmid=str(i), title=f"t{i}") for i in range(n_records)]
    modules = {m: ModuleOutput(module_id=m, status="success", data={"k": 1}) for m in MODULES[:n_modules]}
    service = _SlowService(records, modules, stats)
    started = time.monotonic()
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(engine_settings, "JOB_DEADLINE_SECONDS", 0.05)
        with pytest.raises(RuntimeError) as failure:
            asyncio.run(evimed_runner._analyze_with_service({"researchDirection": "Dialysis adherence"}, out, service))
    assert time.monotonic() - started < 5
    error = failure.value
    produced = bool(n_records or n_modules or stats)
    assert error.code == "job_deadline_exceeded"
    assert ("partial files" in str(error)) == produced and ("nothing had been produced yet" in str(error)) == (not produced)
    written = {path.name for path in out.iterdir()}
    assert written == (
        ({"evidence-records.json"} if n_records else set())
        | ({"evidence-stats.json"} if stats else set())
        | ({"module-outputs.json"} if n_modules else set())
    )
    assert error.modules["pipeline"] == {"status": "failed", "reason": "job_deadline_exceeded", "fatal": True}
    assert {m for m in error.modules if m.startswith("M")} == set(MODULES[:n_modules])
    if n_modules:
        assert set(json.loads((out / "module-outputs.json").read_text(encoding="utf-8"))) == set(MODULES[:n_modules])
    assert "research-topic-report.md" not in written and "research-portfolio.json" not in written


def test_TOPIC_P5_the_deadline_reaches_the_result_file_and_the_job_may_be_run_again(tmp_path, monkeypatch):
    monkeypatch.setattr(engine_settings, "JOB_DEADLINE_SECONDS", 0.05)
    request = tmp_path / "request.json"
    request.write_text(json.dumps({"researchDirection": "Dialysis adherence"}), encoding="utf-8")

    async def analyze(request_, output_dir):
        return await evimed_runner._analyze_with_service(request_, output_dir, _SlowService([], {}))

    monkeypatch.setattr(evimed_runner, "_analyze", analyze)
    assert evimed_runner.run(request, tmp_path / "out") == 75
    result = json.loads((tmp_path / "out" / "result.json").read_text(encoding="utf-8"))
    assert result["status"] == "failed" and result["errorCode"] == "job_deadline_exceeded"
    assert result["modules"]["pipeline"]["reason"] == "job_deadline_exceeded"


def test_TOPIC_P5_the_deadline_is_below_the_waits_around_it():
    # the capability's skill waits 90 minutes for a job; the adapter stops an engine after three hours
    assert 0 < engine_settings.JOB_DEADLINE_SECONDS <= 90 * 60 < 3 * 3600


def test_TOPIC_P5_a_judge_pool_in_a_cancelled_job_starts_no_further_call():
    from services.judge_pool import off_loop

    started = []

    def work(cancel):
        for _ in range(200):
            if cancel.is_set():
                return "stopped"
            started.append(1)
            time.sleep(0.005)
        return "finished"

    async def go():
        task = asyncio.ensure_future(off_loop(lambda cancel: work(cancel)))
        await asyncio.sleep(0.05)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        await asyncio.sleep(0.1)
        return len(started)

    first = asyncio.run(go())
    time.sleep(0.1)
    assert len(started) == first < 200
