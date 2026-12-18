"""W2-10: the statistical review overlaps the checklist stages; a failure after the checklists keeps the checklist work;
one HTTP session serves a job's calls."""

from __future__ import annotations

import asyncio
import json
import time
from types import SimpleNamespace

import pytest

import evimed_runner
from src import main_v2
from src.main_v2 import ReviewIncomplete, ReviewOrchestratorV2
from src.services import llm_gateway as gateway_module
from src.services.llm_gateway import LLMGateway, LLMProvider, ModelTier
from src.services.partial_report import render_partial_markdown

DELAY = 0.15


def _item(item_id, verdict="FAIL", status="COMPLETED"):
    return SimpleNamespace(item_id=item_id, verdict=SimpleNamespace(value=verdict), status=SimpleNamespace(value=status),
                           missing_detail="randomisation not described", evidence_quote=["Patients were allocated"])


class _Recorder:
    def __init__(self):
        self.events: list[tuple[str, float]] = []
        self.origin = time.monotonic()

    def mark(self, name):
        self.events.append((name, round(time.monotonic() - self.origin, 3)))

    def at(self, name):
        return dict(self.events)[name]


def _orchestrator(recorder, *, narrative_error=None, meta_error=None, stat_error=None, stat_delay=DELAY * 3):
    ir = SimpleNamespace(title="A trial", extracted_info={})
    order = []

    async def analyze(text, parse_metadata=None):
        return ir, SimpleNamespace(study_types=["rct"]), None, SimpleNamespace(section_coverage_percentage=90.0)

    async def select(**_):
        return SimpleNamespace(rubrics=["consort"], status="ok", reason="", rejected_requests=[], design_note="")

    async def checklists(**_):
        recorder.mark("checklists-start")
        await asyncio.sleep(DELAY)
        recorder.mark("checklists-end")
        return {"consort": [SimpleNamespace(checklist_name="CONSORT", results=[_item("CONSORT_1"), _item("CONSORT_2", "PASS")])]}, {}

    async def cognitive(**_):
        await asyncio.sleep(DELAY)
        return SimpleNamespace(error="")

    async def meta(**_):
        await asyncio.sleep(DELAY)
        recorder.mark("meta-end")
        if meta_error:
            raise meta_error
        return SimpleNamespace(major_issues=["meta-major"], minor_issues=["meta-minor"], findings_accounting={})

    async def stat(document_ir):
        recorder.mark("stat-start")
        await asyncio.sleep(stat_delay)
        if stat_error:
            raise stat_error
        recorder.mark("stat-end")
        return [SimpleNamespace(severity="major", title="p-value mismatch")]

    async def narrative(**_):
        if narrative_error:
            raise narrative_error
        return "narrative"

    class Gateway:
        closed = 0

        async def aclose(self):
            Gateway.closed += 1

    orchestrator = ReviewOrchestratorV2.__new__(ReviewOrchestratorV2)
    orchestrator.language = "en"
    orchestrator.llm_gateway = Gateway()
    orchestrator.document_parser = SimpleNamespace(parse=lambda path: ("manuscript text", {"parse_method": "pypdf", "page_count": 3}))
    orchestrator.document_analyzer = SimpleNamespace(analyze=analyze)
    orchestrator.rubric_selector = SimpleNamespace(select=select)
    orchestrator.multi_rubric_orchestrator = SimpleNamespace(review_with_multiple_rubrics=checklists, language="en")
    orchestrator.cognitive_reviewer = SimpleNamespace(review=cognitive)
    orchestrator.meta_reviewer = SimpleNamespace(synthesize_multi_rubric_results=meta)
    orchestrator.statistical_reviewer = SimpleNamespace(review=stat, last_coverage={"status": "ok", "chars_read": 10, "chars_total": 10, "chunks": 1, "chunks_failed": 0})
    orchestrator.narrative_generator = SimpleNamespace(generate_narrative_report=narrative, language="en")
    orchestrator.progress = None
    orchestrator.on_partial = None
    orchestrator._gateway_stub = Gateway
    return orchestrator


@pytest.fixture(autouse=True)
def _stubs(monkeypatch):
    monkeypatch.setattr(main_v2, "verify_meta_review", lambda meta, text: {"quotes_checked": 0, "quotes_located": 0, "issues_demoted": 0})
    monkeypatch.setattr(main_v2, "MultiRubricReviewResult", lambda **kw: SimpleNamespace(**kw))


# ---- overlap ----------------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_statistical_review_starts_after_analysis_and_overlaps_the_later_stages():
    recorder = _Recorder()
    orchestrator = _orchestrator(recorder)
    result = await orchestrator.review_manuscript("m.pdf", job_id="j")
    elapsed = time.monotonic() - recorder.origin
    # checklists, cognitive and meta take 3 x DELAY; the statistical pass (3 x DELAY) runs beside them.
    assert recorder.at("stat-start") <= recorder.at("checklists-start") + 0.02
    assert elapsed < 3 * DELAY + 0.25, f"serial would be about {6 * DELAY:.2f}s, got {elapsed:.2f}s"
    # Same output as the serial order: the meta issues first, then the statistical issue appended.
    assert result.meta_review.major_issues == ["meta-major", result.meta_review.major_issues[1]]
    assert result.meta_review.major_issues[1].title == "p-value mismatch"
    assert result.meta_review.findings_accounting["statistical_issues"] == 1
    assert result.review_notes["statistical"]["chars_read"] == 10
    assert orchestrator._gateway_stub.closed == 1


@pytest.mark.asyncio
async def test_a_statistical_pass_that_raises_is_a_labelled_gap_not_a_lost_review():
    orchestrator = _orchestrator(_Recorder(), stat_error=RuntimeError("boom"), stat_delay=0.01)
    result = await orchestrator.review_manuscript("m.pdf", job_id="j")
    assert result.meta_review.major_issues == ["meta-major"]
    assert result.review_notes["statistical"]["status"] == "degraded" and "boom" in result.review_notes["statistical"]["reason"]


# ---- partial work -----------------------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_counterexample_a_narrative_failure_no_longer_discards_the_checklist_verdicts():
    seen = []
    orchestrator = _orchestrator(_Recorder(), narrative_error=RuntimeError("narrative model down"), stat_delay=0.01)
    orchestrator.on_partial = seen.append
    with pytest.raises(ReviewIncomplete, match="Peer-review pipeline failed") as caught:
        await orchestrator.review_manuscript("m.pdf", job_id="j")
    incomplete = caught.value
    assert isinstance(incomplete, RuntimeError), "callers that handled the old failure still do"
    assert incomplete.stage == "narrative" and "narrative model down" in str(incomplete.error)
    partial = incomplete.partial
    assert list(partial["rubric_results"]) == ["consort"] and partial["checklists"] == [
        {"id": "consort", "name": "CONSORT", "items": 2, "items_failed": 0}]
    assert len(partial["statistical_issues"]) == 1, "the statistical findings that finished are kept too"
    assert seen and seen[0]["rubric_results"] is partial["rubric_results"], "handed over before the later stages ran"


@pytest.mark.asyncio
async def test_a_failure_while_the_statistical_pass_still_runs_cancels_it_and_says_so():
    orchestrator = _orchestrator(_Recorder(), meta_error=RuntimeError("meta down"), stat_delay=5)
    with pytest.raises(ReviewIncomplete) as caught:
        await orchestrator.review_manuscript("m.pdf", job_id="j")
    stat = caught.value.partial["review_notes"]["statistical"]
    assert caught.value.stage == "meta" and stat["status"] == "skipped" and "meta" in stat["reason"]


@pytest.mark.asyncio
async def test_a_failure_before_the_checklists_is_the_old_plain_failure():
    orchestrator = _orchestrator(_Recorder())

    async def analyze(*_a, **_k):
        raise ValueError("cannot analyse")

    orchestrator.document_analyzer = SimpleNamespace(analyze=analyze)
    with pytest.raises(RuntimeError, match="Peer-review pipeline failed") as caught:
        await orchestrator.review_manuscript("m.pdf", job_id="j")
    assert not isinstance(caught.value, ReviewIncomplete)


def test_the_partial_report_is_a_projection_labelled_with_the_failed_stage():
    partial = {
        "document_title": "A trial",
        "checklists": [{"id": "consort", "name": "CONSORT", "items": 2, "items_failed": 1}],
        "rubric_results": {"consort": [SimpleNamespace(results=[_item("CONSORT_1"), _item("CONSORT_2", "UNCERTAIN", "EXECUTION_FAILED")])]},
        "statistical_issues": [SimpleNamespace(severity="major", title="p-value mismatch")],
    }
    text = render_partial_markdown(partial, stage="narrative", error="model down", language="en")
    assert "Partial review (incomplete)" in text and "narrative generation stage did not complete (model down)" in text
    assert "no recommendation or severity grading" in text
    assert "| CONSORT_1 | FAIL | COMPLETED | randomisation not described | Patients were allocated |" in text
    assert "consort: CONSORT_2" in text and "p-value mismatch" in text
    assert "推荐意见" not in text and "Recommendation" not in text
    zh = render_partial_markdown(partial, stage="meta", error="x", language="zh")
    assert "部分审稿结果（未完成）" in zh and "Meta 融合 阶段未能完成" in zh


def test_the_runner_delivers_a_degraded_partial_result_not_a_failure(tmp_path, monkeypatch):
    out = tmp_path / "out"
    out.mkdir()
    manuscript = tmp_path / "m.txt"
    manuscript.write_text("text", encoding="utf-8")
    progress = tmp_path / "progress.json"
    monkeypatch.setenv("EVIMED_JOB_PROGRESS_FILE", str(progress))

    class Failing(ReviewOrchestratorV2):
        def __init__(self, language="zh"):
            self.progress = self.on_partial = None

        async def review_manuscript(self, path, **_):
            partial = {
                "document_title": "A trial", "language": "en", "rubric_results": {"consort": [SimpleNamespace(results=[_item("CONSORT_1")])]},
                "checklists": [{"id": "consort", "name": "CONSORT", "items": 1, "items_failed": 0}],
                "review_notes": {"checklists": [{"id": "consort", "name": "CONSORT", "items": 1, "items_failed": 0}],
                                 "parse": {"parse_method": "pypdf", "page_count": 3}, "selection": {"status": "ok", "reason": ""}},
            }
            self.on_partial(partial)
            assert (out / "peer-review-partial.md").is_file(), "the verdicts are on disk before the later stages"
            assert json.loads(progress.read_text(encoding="utf-8"))["firstLook"] == "peer-review-partial.md"
            raise ReviewIncomplete("failed", stage="meta", error=RuntimeError("meta down"), partial=partial)

    monkeypatch.setattr(main_v2, "ReviewOrchestratorV2", Failing)
    request = tmp_path / "request.json"
    request.write_text(json.dumps({"manuscript": str(manuscript), "outputLanguage": "en"}), encoding="utf-8")
    assert evimed_runner.run(request, out) == 0
    result = json.loads((out / "result.json").read_text(encoding="utf-8"))
    assert result["status"] == "succeeded" and result["partial"] is True and result["degraded"] is True
    assert result["partialStage"] == "meta" and result["report"] == "peer-review-partial.md"
    assert result["recommendation"] is None and result["issues"] is None, "stages that did not run claim no result"
    assert result["modules"]["metaReview"]["status"] == "failed" and "meta down" in result["modules"]["metaReview"]["reason"]
    assert result["modules"]["quoteVerification"]["status"] == "skipped"
    assert result["modules"]["rubricEvaluation"]["status"] == "ok"
    assert "meta fusion stage did not complete" in (out / "peer-review-partial.md").read_text(encoding="utf-8")
    assert not (out / "peer-review-report.md").exists()


# ---- one HTTP session per job ---------------------------------------------------------------------------------


class _Session:
    def __init__(self, log):
        self.log = log
        self.closed = False

    async def __aenter__(self):
        self.log.append("open")
        return self

    async def __aexit__(self, *exc):
        self.log.append("close")
        self.closed = True
        return False


@pytest.mark.asyncio
async def test_calls_share_a_session_per_timeout_and_aclose_ends_it(monkeypatch):
    log: list[str] = []
    monkeypatch.setattr(gateway_module, "_make_session", lambda timeout: _Session(log))
    gateway = LLMGateway(provider=LLMProvider.DEEPSEEK, api_key="k")
    seen = []

    async def use(timeout):
        async with gateway._session(timeout) as session:
            seen.append(id(session))
            await asyncio.sleep(0.01)

    await asyncio.gather(*(use(120) for _ in range(20)), *(use(300) for _ in range(20)))
    assert log.count("open") == 2 and len(set(seen)) == 2, "40 calls, 2 timeouts, 2 sessions (not 40)"
    await gateway.aclose()
    assert log.count("close") == 2
    await gateway.aclose()  # twice is fine
    async with gateway._session(120):
        pass
    assert log.count("open") == 3, "after aclose a later call opens a fresh session"
    await gateway.aclose()


def test_a_second_event_loop_gets_its_own_session(monkeypatch):
    log: list[str] = []
    monkeypatch.setattr(gateway_module, "_make_session", lambda timeout: _Session(log))
    gateway = LLMGateway(provider=LLMProvider.DEEPSEEK, api_key="k")

    async def once():
        async with gateway._session(120):
            pass

    asyncio.run(once())
    asyncio.run(once())
    assert log.count("open") == 2, "a session opened in a finished loop is never reused"
