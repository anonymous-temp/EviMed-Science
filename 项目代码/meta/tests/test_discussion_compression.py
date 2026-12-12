from types import SimpleNamespace
from uuid import uuid4

import new_meta.main as main_module
from new_meta.core.project import Project


def test_disabled_manuscript_polish_does_not_compress_discussion(tmp_path, monkeypatch) -> None:
    project = Project("no polish should be no op", output_dir=tmp_path / uuid4().hex)
    long_discussion = "\n\n".join(
        [
            "# Manuscript",
            "## Discussion",
            *[
                (
                    f"Clinical paragraph {index}: baseline risk, absolute benefit, "
                    "endpoint components, safety, applicability, implementation, "
                    "certainty, and shared decision-making all matter."
                )
                for index in range(30)
            ],
            "### Strengths and limitations",
            (
                "The main limitation is that only two studies contributed, limiting "
                "heterogeneity, publication-bias, and subgroup assessment."
            ),
            "### Future research",
            "Future studies should report safety, quality of life, renal outcomes, and subgroups.",
            "## References",
            "[1] Example reference.",
        ]
    )
    project.save_text("draft.md", long_discussion, subdir="manuscript")
    monkeypatch.setattr(main_module, "MANUSCRIPT_POLISH_USE_LLM", False)

    result = main_module._polish_project_manuscript(
        project,
        SimpleNamespace(no_polish_manuscript=False, polish_manuscript=False),
        model=None,
        lang="en",
    )

    saved = (project.base_dir / "manuscript" / "draft.md").read_text(encoding="utf-8")
    audit = project.load_json("manuscript_polish_audit.json", subdir="manuscript")
    assert result is None
    assert saved == long_discussion
    assert "### Strengths and limitations" in saved
    assert audit["enabled"] is False
    assert audit["publication_body_cleanup"]["applied"] is False
