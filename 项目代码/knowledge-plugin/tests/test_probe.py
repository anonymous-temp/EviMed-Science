"""The production probe reads through each source's own exit and writes nothing."""

from __future__ import annotations

import io
import json
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from knowledge_plugin.model import FetchResult, ParseOutput, RequestSpec
from knowledge_plugin.probe import main, probe


async def test_browser_sources_are_refused_by_name_without_a_browser(plain_settings):
    out = io.StringIO()
    code = await probe(plain_settings, egress="browser", source_ids=[], limit=3, out=out)
    lines = [json.loads(line) for line in out.getvalue().splitlines()]
    assert len(lines) == 3 and code == 1
    assert all(line["egress"] == "browser" and line["detail"] == "egress_unavailable" for line in lines)


def test_the_retired_relay_exit_is_not_a_choice():
    with pytest.raises(SystemExit) as refused:
        main(["--egress", "relay"])
    assert refused.value.code == 2


@pytest.mark.parametrize("body,api,expected", [
    (b'<html><head><title>Loading</title></head><body><script src="/loader.js"></script></body></html>', False, "challenge"),
    (("<html><body>" + "Publisher navigation and archive text. " * 30 + "</body></html>").encode(), False, "empty"),
    (b'{"items":[]}', True, "empty"),
])
async def test_empty_shell_is_a_challenge_but_real_empty_pages_and_apis_are_not(monkeypatch, plain_settings, body, api, expected):
    import knowledge_plugin.probe as module
    from knowledge_plugin.adapters import REGISTRY

    spec = RequestSpec("https://www.example.org/news", api=api)
    source = SimpleNamespace(id="probe-shell", egress="direct", access="probe-test", config={})
    result = FetchResult(spec, spec.url, 200,
                         {"content-type": "application/json" if api else "text/html"}, body, datetime.now(timezone.utc))
    adapter = SimpleNamespace(plan=lambda *args: [spec], parse=lambda *args: ParseOutput(entries=[]))
    fake = SimpleNamespace(fetch=AsyncMock(return_value=result), aclose=AsyncMock())
    monkeypatch.setitem(REGISTRY, "probe-test", adapter)
    monkeypatch.setattr(module, "load_registry", lambda path: [SimpleNamespace(source=source, enabled=True)])
    monkeypatch.setattr(module, "ProtectedFetcher", lambda *args: fake)
    out = io.StringIO()
    code = await probe(plain_settings, egress="direct", source_ids=[], limit=1, out=out)
    record = json.loads(out.getvalue())
    assert record["outcome"] == expected and record["status"] == 200
    assert record["bytes"] == len(body)
    assert code == (1 if expected == "challenge" else 0)
    if expected == "challenge":
        assert record["detail"] == "empty_shell"
    fake.aclose.assert_awaited_once()
