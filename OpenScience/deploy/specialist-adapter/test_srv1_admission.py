"""Admission properties of the adapter (R-PERF B10 / B12, D4-5 / D5-1's `no_input`): a manuscript the person put in the workspace is found
by any form a model can hold for it, and a missing one is told apart from a malformed path; the model credential is asked for again when
the control plane was busy, with a growing pause and a bound, and never when it refused the job; the engines' model concurrency is a
bounded configuration key; an engine that ends because there was nothing to work on is its own state."""
from __future__ import annotations

import json
import urllib.error
from pathlib import Path

import uuid

import pytest

from hypothesis import HealthCheck, example, given, settings, strategies as st
from test_engine_model import GATEWAY, JOB_TOKEN, TOKEN_URL, _Answer
from test_service import _load_service, _token

from evimed_specialist_adapter import engine_model

NAMES = st.from_regex(r"[a-z][a-z0-9]{0,8}", fullmatch=True)
SUFFIXES = st.sampled_from([".pdf", ".docx", ".txt", ".md"])


@pytest.fixture
def service(tmp_path, monkeypatch):
    """The peer-review service loaded once for a test; each generated example works in a directory of its own."""
    module, client, secret, workspace = _load_service(tmp_path, monkeypatch, kind="peer-review")
    (tmp_path / "agent" / "src" / "main_v2.py").write_text("# marker\n", encoding="utf-8")
    return module, client, secret, workspace


# -- the manuscript path ---------------------------------------------------------------------------------------------


@settings(max_examples=200, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(folders=st.lists(NAMES, max_size=3), stem=NAMES, suffix=SUFFIXES, form=st.sampled_from(["relative", "dot", "runtime"]))
@example(folders=["uploads"], stem="paper", suffix=".pdf", form="runtime")
def test_B12_a_manuscript_in_the_workspace_is_found_by_every_form_a_model_holds_for_it(service, folders, stem, suffix, form):
    module, workspace = service[0], service[3] / uuid.uuid4().hex
    workspace.mkdir()
    relative = "/".join([*folders, stem + suffix])
    target = workspace / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(b"%PDF fixture")
    given_as = {"relative": relative, "dot": "./" + relative, "runtime": "/workspace/" + relative}[form]
    assert module._workspace_file(workspace, given_as) == target.resolve()


@settings(max_examples=200, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(present=st.lists(st.tuples(NAMES, SUFFIXES), max_size=6, unique=True), asked=NAMES)
@example(present=[("ppi", ".pdf")], asked="ppi-cap-cohort")
def test_D4_5_a_manuscript_that_was_never_added_is_not_found_and_names_what_is_there(service, present, asked):
    module, workspace = service[0], service[3] / uuid.uuid4().hex
    workspace.mkdir()
    for stem, suffix in present:
        (workspace / "data").mkdir(exist_ok=True)
        (workspace / "data" / (stem + suffix)).write_bytes(b"x")
    request = f"data/manuscripts/{asked}.pdf"
    try:
        module._workspace_file(workspace, request)
    except module.ManuscriptNotFound as error:
        assert error.code == "specialist_input_not_found", "absent is not malformed"
        assert set(error.candidates) == {f"data/{stem}{suffix}" for stem, suffix in present}
    else:
        raise AssertionError("a file that is not in the workspace was resolved")


def test_B12_the_peer_review_start_answers_not_found_with_next_steps_not_path_invalid(tmp_path, monkeypatch) -> None:
    module, client, secret, workspace = _load_service(tmp_path, monkeypatch, kind="peer-review")
    (tmp_path / "agent" / "src").mkdir(parents=True, exist_ok=True)
    (tmp_path / "agent" / "src" / "main_v2.py").write_text("# marker\n", encoding="utf-8")
    (workspace / "drafts").mkdir()
    (workspace / "drafts" / "cohort.docx").write_bytes(b"x")
    body = client.post("/api/v1/evimed/peer-review", json={"action": "start", "manuscript": "data/manuscripts/ppi-cap-cohort.pdf"},
                       headers={"Authorization": f"Bearer {_token(secret)}"}).json()
    assert body["status"] == "error"
    assert body["error"]["code"] == "specialist_input_not_found"
    assert any("drafts/cohort.docx" in step for step in body["next_actions"])
    # An absolute path outside the runtime's mount is the malformed one.
    malformed = client.post("/api/v1/evimed/peer-review", json={"action": "start", "manuscript": "/etc/passwd"},
                            headers={"Authorization": f"Bearer {_token(secret)}"}).json()
    assert malformed["error"]["code"] == "specialist_input_path_invalid"


@settings(max_examples=200, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(rubrics=st.one_of(st.lists(st.text(max_size=12), max_size=12), st.integers(), st.text(max_size=5)),
       language=st.one_of(st.sampled_from(["zh", "en", "fr", ""]), st.integers()))
def test_peer_review_inputs_are_bounded_in_form(service, rubrics, language):
    module = service[0]
    base = {"action": "start", "manuscript": "m.pdf"}
    good_rubrics = isinstance(rubrics, list) and 1 <= len(rubrics) <= 8 and all(
        isinstance(item, str) and __import__("re").fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", item) for item in rubrics)
    for extra, good in (({"rubrics": rubrics}, good_rubrics), ({"outputLanguage": language}, language in {"zh", "en"})):
        try:
            module._validated_arguments({**base, **extra})
            accepted = True
        except ValueError:
            accepted = False
        assert accepted == good, extra


# -- the model credential ----------------------------------------------------------------------------------------------


class _Refusal(urllib.error.HTTPError):
    def __init__(self, status: int) -> None:
        super().__init__(TOKEN_URL, status, "refused", {}, None)

    def read(self, _limit: int = -1) -> bytes:
        return json.dumps({"error": "no", "code": "engine_model_token_refused"}).encode("utf-8")


def _ask(script: list, *, sleeps: list):
    """Calls request_credential with an opener that plays `script` (an exception to raise, or an answer)."""
    plays = iter(script)
    seen_timeouts: list[float] = []

    def opener(_request, timeout=None):
        seen_timeouts.append(timeout)
        play = next(plays)
        if isinstance(play, Exception):
            raise play
        return play

    result = engine_model.request_credential(url=TOKEN_URL, secret="s" * 40, workload_token="w", kind="bibliometric-analysis",
                                             job_id="bibliometric-20261210000000-abcdef012345", opener=opener, sleep=sleeps.append)
    return result, seen_timeouts


ANSWER = _Answer({"data": {"token": JOB_TOKEN, "baseUrl": GATEWAY}})
TRANSIENT = [TimeoutError("slow"), urllib.error.URLError("down"), ConnectionResetError("reset"), _Refusal(503), _Refusal(429)]


@settings(max_examples=200, deadline=None)
@given(failures=st.lists(st.integers(min_value=0, max_value=len(TRANSIENT) - 1), max_size=5))
@example(failures=[0])  # the observed case: one time-out under load, then the control plane answers
def test_B12_a_busy_control_plane_is_asked_again_with_growing_pauses_and_a_bound(failures):
    script = [TRANSIENT[index] for index in failures] + [ANSWER]
    sleeps: list[float] = []
    attempts = len(engine_model.ATTEMPT_TIMEOUTS)
    if len(failures) < attempts:
        environment, timeouts = _ask(script, sleeps=sleeps)
        assert engine_model.TOKEN_ENV in environment
        assert len(timeouts) == len(failures) + 1
    else:
        try:
            _ask(script, sleeps=sleeps)
        except engine_model.EngineModelUnavailable:
            pass
        else:
            raise AssertionError("a control plane that never answered must refuse the job")
    assert sleeps == sorted(sleeps) and len(set(sleeps)) == len(sleeps), "the pauses grow"
    assert len(sleeps) <= len(engine_model.RETRY_PAUSES)
    assert sum(sleeps) + sum(engine_model.ATTEMPT_TIMEOUTS) < 30, "admission stays within half a minute"


@settings(max_examples=200, deadline=None)
@given(status=st.sampled_from([400, 401, 402, 403, 404, 409, 422]))
def test_a_refusal_of_the_job_is_final_and_asked_once(status):
    sleeps: list[float] = []
    plays = [_Refusal(status), ANSWER]
    seen: list[int] = []

    def opener(_request, timeout=None):
        seen.append(1)
        play = plays.pop(0)
        if isinstance(play, Exception):
            raise play
        return play

    try:
        engine_model.request_credential(url=TOKEN_URL, secret="s" * 40, workload_token="w", kind="bibliometric-analysis",
                                        job_id="bibliometric-20261210000000-abcdef012345", opener=opener, sleep=sleeps.append)
    except engine_model.EngineModelUnavailable as error:
        assert f"HTTP {status}" in str(error)
    else:
        raise AssertionError("a 4xx is the control plane's answer")
    assert len(seen) == 1 and sleeps == []


# -- B10: the engines' model concurrency ---------------------------------------------------------------------------------


@settings(max_examples=200, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(raw=st.one_of(st.none(), st.text(alphabet="0123456789-+ abc", max_size=4), st.integers(min_value=-5, max_value=20).map(str)))
@example(raw=None)
def test_B10_the_model_concurrency_is_a_bounded_key_with_a_default_of_four(service, monkeypatch, raw):
    module = service[0]
    if raw is None:
        monkeypatch.delenv("EVIMED_ENGINE_LLM_MAX_CONCURRENT", raising=False)
    else:
        monkeypatch.setenv("EVIMED_ENGINE_LLM_MAX_CONCURRENT", raw)
    value = module._engine_llm_concurrency()
    assert 1 <= value <= module.ENGINE_LLM_CONCURRENCY_MAX
    parsed = __import__("re").fullmatch(r"\s*([+-]?\d+)\s*", raw) if raw is not None else None
    wanted = int(parsed.group(1)) if parsed and 1 <= int(parsed.group(1)) <= 8 else 4
    assert value == wanted
    assert module._child_environment()["LLM_MAX_CONCURRENT"] == str(wanted)


# -- no_input is its own state -----------------------------------------------------------------------------------------


def test_D4_5_an_engine_that_ends_for_want_of_input_is_a_named_state_not_an_engine_failure(tmp_path, monkeypatch) -> None:
    module, client, secret, workspace = _load_service(tmp_path, monkeypatch, kind="peer-review")
    agent = tmp_path / "agent"
    (agent / "src").mkdir(parents=True, exist_ok=True)
    (agent / "src" / "main_v2.py").write_text("# marker\n", encoding="utf-8")
    (agent / "evimed_runner.py").write_text(
        "import argparse,json,sys\nfrom pathlib import Path\n"
        "p=argparse.ArgumentParser();p.add_argument('--request');p.add_argument('--output-dir');a=p.parse_args()\n"
        "Path(a.output_dir,'result.json').write_text(json.dumps({'status':'no_input','error':'no_input: the file has no text layer.',"
        "'missing':'a manuscript with a text layer','howToSupply':'Upload a text PDF or Word file.'}),encoding='utf-8')\nsys.exit(1)\n",
        encoding="utf-8",
    )
    (workspace / "m.pdf").write_bytes(b"%PDF fixture")

    class _Idle:
        def poll(self):
            return None

        def wait(self, timeout=None):
            return 0

    original_popen = module.subprocess.Popen
    monkeypatch.setattr(module.subprocess, "Popen", lambda *args, **kwargs: _Idle())
    headers = {"Authorization": f"Bearer {_token(secret)}"}
    started = client.post("/api/v1/evimed/peer-review", json={"action": "start", "manuscript": "m.pdf"}, headers=headers).json()
    job_id = started["data"]["jobId"]
    monkeypatch.setattr(module.subprocess, "Popen", original_popen)
    module.run_job(str(workspace / "peer-review-runs" / ".jobs" / f"{job_id}.json"))
    status = client.post("/api/v1/evimed/peer-review", json={"action": "status", "jobId": job_id}, headers=headers).json()
    assert status["status"] == "error"
    assert status["error"]["code"] == "specialist_no_input"
    assert status["error"]["retryable"] is False
    assert "a manuscript with a text layer" in status["summary"]
    assert status["next_actions"] == ["Upload a text PDF or Word file."]
