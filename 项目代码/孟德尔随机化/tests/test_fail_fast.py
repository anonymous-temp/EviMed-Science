"""A job that cannot read its data ends in about a minute and says why (audit 2026-12-11, E3 §B7 / D5).

On 2026-12-10 a Mendelian randomization run spent 105 minutes and computed nothing: the OpenGWAS token was missing and
ftp.ebi.ac.uk could not be reached. Two properties hold that class shut:

  - MR-fail-fast-1: a request that can only be answered from OpenGWAS ends inside the runner, before any engine work,
    when the token is missing or past its ``exp`` claim, with a plain reason and without the token anywhere in what it
    writes; a request that needs no OpenGWAS goes on.
  - MR-fail-fast-2: an unreachable host costs one bounded set of attempts — at most about a minute at the default
    connect timeout — and every later request to it fails at once.
"""

from __future__ import annotations

import base64
import json
import time
import urllib.error

import pytest

import evimed_runner
from evimed_local_inputs import MRInputError
from mr_agent.tools import open_sumstats as osm

NOW = time.time()


def jwt(claims: dict) -> str:
    def part(value: dict) -> str:
        return base64.urlsafe_b64encode(json.dumps(value).encode()).decode().rstrip("=")

    return f"{part({'alg': 'RS256', 'typ': 'JWT'})}.{part(claims)}.signature"


def _run(tmp_path, request: dict):
    tmp_path.mkdir(parents=True, exist_ok=True)
    request_path = tmp_path / "request.json"
    request_path.write_text(json.dumps(request), encoding="utf-8")
    output = tmp_path / "out"
    started = time.monotonic()
    code = evimed_runner.run(request_path, output)
    elapsed = time.monotonic() - started
    return code, json.loads((output / "result.json").read_text(encoding="utf-8")), elapsed, output


@pytest.fixture
def no_engine(monkeypatch):
    """Any attempt to start the analysis engine is a failure of this property."""
    import mr_agent.core.engine as engine

    class Refused:
        def __init__(self, *args, **kwargs):
            raise AssertionError("the engine was started for a request that could not read its data")

    monkeypatch.setattr(engine, "MRAgent", Refused)


@pytest.mark.parametrize(
    "token, reason",
    [(None, "missing"), ("", "missing"), ("   ", "missing"), ("expired", "expired"), ("expired-long-ago", "expired")],
)
def test_MR_fail_fast_1_an_opengwas_request_without_a_usable_token_ends_before_the_engine(
    tmp_path, monkeypatch, no_engine, token, reason
):
    secret = None
    if token == "expired":
        secret = jwt({"exp": NOW - 60, "sub": "researcher"})
    elif token == "expired-long-ago":
        secret = jwt({"exp": NOW - 30 * 86400})
    else:
        secret = token
    if secret is None:
        monkeypatch.delenv("OPENGWAS_JWT", raising=False)
    else:
        monkeypatch.setenv("OPENGWAS_JWT", secret)
    code, result, elapsed, output = _run(tmp_path, {"exposure": "BMI", "outcome": "coronary artery disease"})
    assert code == 1
    assert result["status"] == "failed"
    assert result["errorCode"] == "mr_input_remote_auth_required"
    assert f"OpenGWAS token {reason}" in result["error"]
    assert "GWAS Catalog" in result["error"], "the refusal names the way forward"
    assert elapsed < 10, f"ended in {elapsed:.1f} s"
    if secret and secret.strip():
        written = "".join(path.read_text(encoding="utf-8", errors="ignore") for path in output.rglob("*") if path.is_file())
        assert secret not in written, "the token is never written"


def test_MR_fail_fast_1_a_live_token_or_an_open_catalogue_pair_goes_on_to_the_sources(tmp_path, monkeypatch):
    reached = []

    def sentinel(*args, **kwargs):
        reached.append(True)
        raise MRInputError("sentinel_sources_reached", "sources were asked for")

    monkeypatch.setattr(evimed_runner, "runner_sources", sentinel)
    monkeypatch.setattr(evimed_runner, "open_catalog_sources", sentinel)

    monkeypatch.setenv("OPENGWAS_JWT", jwt({"exp": NOW + 86400}))
    _, live, _, _ = _run(tmp_path / "live", {"exposure": "BMI", "outcome": "CAD"})
    assert live["errorCode"] == "sentinel_sources_reached"

    monkeypatch.delenv("OPENGWAS_JWT", raising=False)
    open_pair = {
        "exposure": "BMI",
        "outcome": "CAD",
        "exposureSource": {"type": "gwas_catalog", "accession": "GCST002783"},
        "outcomeSource": {"type": "gwas_catalog", "accession": "GCST003116"},
    }
    _, catalogue, _, _ = _run(tmp_path / "open", open_pair)
    assert catalogue["errorCode"] == "sentinel_sources_reached", catalogue
    assert len(reached) == 2


class _DeadHost:
    def __init__(self):
        self.calls = 0
        self.timeouts: list[float] = []

    def __call__(self, request, timeout=None):
        self.calls += 1
        self.timeouts.append(float(timeout))
        raise urllib.error.URLError("no route to host")


@pytest.mark.parametrize("later", [1, 5, 25])
def test_MR_fail_fast_2_an_unreachable_host_is_given_up_within_about_a_minute(monkeypatch, later):
    slept: list[float] = []
    monkeypatch.setattr(osm.time, "sleep", lambda seconds: slept.append(seconds))
    monkeypatch.delenv("EVIMED_MR_OPEN_HTTP_TIMEOUT_SECONDS", raising=False)
    dead = _DeadHost()
    http = osm._Http(opener=dead)
    url = "https://ftp.ebi.ac.uk/pub/databases/gwas/summary_statistics/GCST002001-GCST003000/GCST002783/harmonised/x.h.tsv.gz"
    with pytest.raises(osm.OpenSourceError) as first:
        http.open(url)
    assert first.value.code == "mr_open_source_unavailable"
    assert "could not be reached" in str(first.value)
    worst = sum(dead.timeouts) + sum(slept)
    assert dead.calls >= 1
    assert worst <= 70, f"an unreachable host could hold the job {worst:.0f} s"
    for _ in range(later):
        with pytest.raises(osm.OpenSourceDown):
            http.open(url, headers={"Range": "bytes=0-9"})
    assert dead.calls == len(dead.timeouts), "no further connection was tried after the host was given up"
    assert dead.calls <= 3
