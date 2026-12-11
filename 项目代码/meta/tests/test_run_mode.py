from pathlib import Path

import pytest

from new_meta.core.project import Project
from new_meta.core.run_mode import (
    RunMode,
    configure_project_run_mode,
    load_benchmark_reference_manifest,
    project_run_mode,
)


def test_project_defaults_to_review_and_ignores_stale_benchmark_manifest(tmp_path: Path) -> None:
    project = Project("safe review", output_dir=tmp_path / "project")
    project.save_json(
        "known_source_reference_set.json",
        {"source_id": "stale-benchmark"},
        subdir="extraction",
    )

    assert project_run_mode(project) is RunMode.REVIEW
    assert load_benchmark_reference_manifest(project) is None


def test_project_mode_is_persisted_and_cannot_silently_change(tmp_path: Path) -> None:
    project = Project("locked benchmark", output_dir=tmp_path / "project")

    assert configure_project_run_mode(project, RunMode.BENCHMARK) is RunMode.BENCHMARK
    assert project_run_mode(project) is RunMode.BENCHMARK
    with pytest.raises(ValueError, match="cannot be changed"):
        configure_project_run_mode(project, RunMode.REVIEW)
