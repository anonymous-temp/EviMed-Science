"""The narrative is three independent model calls; a failure is labelled, never hidden behind a template."""

from __future__ import annotations

import json
import threading
import time

from bibliometric.config import Config
from bibliometric.insight import ai_narrator
from bibliometric.insight.ai_narrator import NARRATIVE_GROUPS

ALL = {key for keys in NARRATIVE_GROUPS.values() for key in keys}


def _client(complete):
    class Client:
        available = True

        @classmethod
        def from_config(cls, config):
            return cls()

        def complete(self, messages, **kwargs):
            return complete(messages, **kwargs)

    return Client


def _requested(messages) -> set[str]:
    prompt = messages[0]["content"]
    return {key for key in ALL if f'"{key}":' in prompt.split("sections in JSON format:")[-1].split("WRITING GUIDELINES")[0]}


def test_the_groups_partition_the_thirteen_sections():
    flat = [key for keys in NARRATIVE_GROUPS.values() for key in keys]
    assert len(flat) == len(set(flat)) == 13


def test_each_group_prompt_asks_for_exactly_its_sections(monkeypatch):
    asked = []

    def complete(messages, **kwargs):
        keys = _requested(messages)
        asked.append(keys)
        return json.dumps({key: f"{key} text" for key in keys})

    monkeypatch.setattr("bibliometric.llm.client.DeepSeekClient", _client(complete))
    for lang in ("en", "zh"):
        asked.clear()
        result = ai_narrator._try_deepseek_api("summary", Config(deepseek_api_key="k"), lang=lang)
        assert set(result) == ALL
        assert sorted(map(sorted, asked)) == sorted(map(sorted, map(set, NARRATIVE_GROUPS.values())))


def test_the_three_calls_overlap_in_time(monkeypatch):
    state = {"active": 0, "peak": 0}
    lock = threading.Lock()

    def complete(messages, **kwargs):
        with lock:
            state["active"] += 1
            state["peak"] = max(state["peak"], state["active"])
        time.sleep(0.1)
        with lock:
            state["active"] -= 1
        return json.dumps({key: "x" for key in _requested(messages)})

    monkeypatch.setattr("bibliometric.llm.client.DeepSeekClient", _client(complete))
    started = time.monotonic()
    ai_narrator._try_deepseek_api("summary", Config(deepseek_api_key="k"))
    assert state["peak"] == 3 and time.monotonic() - started < 0.25


def _generate(monkeypatch, tmp_path, complete):
    monkeypatch.setattr("bibliometric.llm.client.DeepSeekClient", _client(complete))
    monkeypatch.setattr(ai_narrator, "_check_numbers", lambda narratives, *a, **k: narratives)
    stats: dict = {}
    config = Config(deepseek_api_key="k", output_dir=tmp_path)
    result = ai_narrator.generate_ai_narratives("diabetes", [{"year": "2024"}], stats, {}, config=config, lang="en")
    return result, stats, json.loads((tmp_path / "data" / "narrative_generation.json").read_text(encoding="utf-8"))


def test_positive_control_every_group_answers_so_nothing_is_a_template(monkeypatch, tmp_path):
    result, stats, record = _generate(
        monkeypatch, tmp_path, lambda m, **k: json.dumps({key: f"model {key}" for key in _requested(m)})
    )
    assert set(result) >= ALL and all(result[key] == f"model {key}" for key in ALL)
    assert record["mode"] == "llm" and record["template_sections"] == [] and stats["narrative_generation"] == record


def test_counterexample_a_failed_group_keeps_the_others_and_names_the_template_sections(monkeypatch, tmp_path):
    def complete(messages, **kwargs):
        keys = _requested(messages)
        if "discussion" in keys:
            raise TimeoutError("provider hung")
        return json.dumps({key: f"model {key}" for key in keys})

    result, stats, record = _generate(monkeypatch, tmp_path, complete)
    assert result["results_trends"] == "model results_trends", "the valid groups stand"
    assert not result["discussion"].startswith("model"), "the failed group is a template"
    assert record["mode"] == "partial_template"
    assert record["template_sections"] == ["discussion", "conclusion"]
    assert record["groups"]["synthesis"]["status"] == "failed" and "provider hung" in record["reason"]


def test_all_groups_failing_is_labelled_template_with_the_reason(monkeypatch, tmp_path):
    def complete(messages, **kwargs):
        raise RuntimeError("boom")

    _, _, record = _generate(monkeypatch, tmp_path, complete)
    assert record["mode"] == "template" and set(record["template_sections"]) == ALL
    assert record["model_sections"] == [] and "boom" in record["reason"]


def test_no_api_key_is_labelled_not_silent(monkeypatch, tmp_path):
    class NoKey:
        available = False

        @classmethod
        def from_config(cls, config):
            return cls()

    monkeypatch.setattr("bibliometric.llm.client.DeepSeekClient", NoKey)
    stats: dict = {}
    ai_narrator.generate_ai_narratives("d", [{"year": "2024"}], stats, {}, config=Config(output_dir=tmp_path))
    assert stats["narrative_generation"]["mode"] == "template"
    assert stats["narrative_generation"]["reason"] == "no_api_key"


def test_the_report_and_the_ledger_label_template_sections():
    from bibliometric.report.generator import _limitations

    ctx = {"stats": {"narrative_generation": {"template_sections": ["discussion"]}}, "lang": "zh"}
    assert "discussion" in _limitations(ctx) and "确定性模板" in _limitations(ctx)
    ctx["lang"] = "en"
    assert "deterministic templates" in _limitations(ctx)
    assert _limitations({"stats": {"narrative_generation": {"template_sections": []}}, "lang": "en"}) == ""

    import evimed_runner

    class Pipeline:
        stats = {"narrative_generation": {"template_sections": ["discussion"], "model_sections": ["introduction"], "reason": "synthesis: TimeoutError"}}

    ledger = evimed_runner._module_ledger(Pipeline(), True)
    assert ledger["narrative"]["status"] == "degraded" and "discussion" in ledger["narrative"]["reason"]
