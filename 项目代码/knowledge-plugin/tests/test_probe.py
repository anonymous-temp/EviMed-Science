"""The production probe reads through each source's own exit and writes nothing."""

from __future__ import annotations

import io
import json

import pytest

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
