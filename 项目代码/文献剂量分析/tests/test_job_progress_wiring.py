"""The managed adapter polls EVIMED_JOB_PROGRESS_FILE; the pipeline says where the job is."""

from __future__ import annotations

import json

from bibliometric import job_runtime
from bibliometric.config import Config
from bibliometric.pipeline import AnalysisPipeline


def _pipeline(tmp_path):
    return AnalysisPipeline(Config(output_dir=tmp_path / "out"), "topic")


def test_the_pipeline_publishes_stage_percent_counts_and_a_first_look(tmp_path, monkeypatch):
    target = tmp_path / "progress.json"
    monkeypatch.setenv(job_runtime.PROGRESS_ENV, str(target))
    pipeline = _pipeline(tmp_path)
    pipeline._publish("清洗完成", 35, first_look="data/cleaned_records.csv", articles=812)
    value = json.loads(target.read_text(encoding="utf-8"))
    assert value == {
        "stage": "清洗完成", "percent": 35, "counts": {"articles": 812}, "firstLook": "data/cleaned_records.csv",
    }


def test_percent_is_monotone_across_the_pipelines_steps(tmp_path, monkeypatch):
    target = tmp_path / "progress.json"
    monkeypatch.setenv(job_runtime.PROGRESS_ENV, str(target))
    pipeline = _pipeline(tmp_path)
    seen = []
    for phase, percent in (("检索 PubMed", 5), ("清洗与去重", 30), ("获取被引数据", 55), ("检验文献计量定律", 50), ("生成图表", 65)):
        pipeline._publish(phase, percent)
        seen.append(json.loads(target.read_text(encoding="utf-8"))["percent"])
    assert seen == sorted(seen) and seen[-1] == 65


def test_outside_a_managed_job_publishing_is_a_silent_no_op(tmp_path, monkeypatch):
    monkeypatch.delenv(job_runtime.PROGRESS_ENV, raising=False)
    _pipeline(tmp_path)._publish("检索 PubMed", 5, matched=3)
    assert not list(tmp_path.glob("**/progress*"))


def test_fetch_progress_reaches_the_file_through_the_connector_hook(tmp_path, monkeypatch):
    from bibliometric.pubmed.connector import PubMedConnector

    target = tmp_path / "progress.json"
    monkeypatch.setenv(job_runtime.PROGRESS_ENV, str(target))
    pipeline = _pipeline(tmp_path)
    config = Config(batch_size=2)
    config.rate_limit = 1000.0
    connector = PubMedConnector(config)
    connector.progress = lambda phase, counts: pipeline._publish("下载文献记录", 15, **counts)
    connector._fetch_batch = lambda idx, chunk, total: (idx, "<x/>")
    connector.fetch_details(["1", "2", "3"])
    assert json.loads(target.read_text(encoding="utf-8"))["counts"] == {"fetched": 3, "total": 3}
