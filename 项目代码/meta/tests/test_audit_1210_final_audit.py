"""audit-1210 F-META-P (R-CALLS MC-25): the job ends without a whole-manuscript model review.

The final readiness review sent the whole manuscript, the facts and every gate to the model (one thinking
call of 1-3 minutes, the last of the job) and wrote its answer to `manuscript_llm_readiness_review.json`
inside the export archive. No decision, label, warning or report read it. The deterministic citation audit
that ran beside it stays: it refreshes `manuscript/citation_audit_review.json` against the final draft.
"""
import json
from uuid import uuid4

from hypothesis import HealthCheck, example, given, settings, strategies as st

import new_meta.main as main_module
from new_meta.agents.writing_agent import WritingAgent
from new_meta.core.artifact_package_entries import PACKAGE_SUBDIR_FILES
from new_meta.core.method_artifacts import STALE_MANUSCRIPT_ARTIFACTS
from new_meta.core.project import Project

REVIEW_FILE = "manuscript_llm_readiness_review.json"
AUDIT = {"passed": True, "summary": {"issue_count": 0}, "issues": []}


def _no_model(self, *args, **kwargs):
    raise AssertionError("the end of the job must not call a model")


def _project(tmp_path, draft, facts):
    project = Project("final audit", output_dir=tmp_path / uuid4().hex)
    if draft is not None:
        project.save_text("draft.md", draft, subdir="manuscript")
    if facts is not None:
        project.save_json("manuscript_facts.json", facts, subdir="manuscript")
    return project


@settings(max_examples=200, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(
    draft=st.one_of(st.none(), st.text(min_size=1, max_size=200)),
    facts=st.one_of(st.none(), st.just({}), st.fixed_dictionaries({"report_type": st.sampled_from(["meta", "evidence_gap"])})),
    key=st.sampled_from(["", "test-key"]),
)
@example(draft="# Title\n\n## Discussion\n\nText.\n", facts={"report_type": "meta"}, key="test-key")
def test_MC_25_the_tail_makes_no_model_call_and_writes_only_the_deterministic_audit(draft, facts, key, tmp_path_factory, monkeypatch):
    tmp_path = tmp_path_factory.mktemp("tail")
    monkeypatch.setattr(main_module, "LLM_API_KEY", key)
    monkeypatch.setattr(WritingAgent, "call_llm_structured", _no_model)
    monkeypatch.setattr(WritingAgent, "call_llm", _no_model)
    import new_meta.core.artifact_package as artifact_package
    monkeypatch.setattr(artifact_package, "_build_citation_audit_review", lambda _project: dict(AUDIT))
    project = _project(tmp_path, draft, facts)
    before = {path.name: path.read_bytes() for path in (project.base_dir / "manuscript").glob("*")}
    returned = main_module._save_final_citation_audit(project)
    after = {path.name: path.read_bytes() for path in (project.base_dir / "manuscript").glob("*")}
    assert REVIEW_FILE not in after
    ready = draft is not None and bool(facts)
    assert returned == (AUDIT if ready else None)
    changed = {name for name in after if after[name] != before.get(name)}
    assert changed == ({"citation_audit_review.json"} if ready else set())
    if ready:
        assert json.loads(after["citation_audit_review.json"]) == AUDIT
    assert after.get("draft.md") == before.get("draft.md")


def test_MC_25_a_failing_audit_is_logged_and_never_stops_the_job(tmp_path, monkeypatch, caplog):
    import new_meta.core.artifact_package as artifact_package

    def boom(_project):
        raise RuntimeError("audit fault")

    monkeypatch.setattr(artifact_package, "_build_citation_audit_review", boom)
    project = _project(tmp_path, "# T\n", {"report_type": "meta"})
    assert main_module._save_final_citation_audit(project) is None
    assert "audit fault" in caplog.text


def test_MC_25_nothing_names_the_deleted_review_any_more():
    assert not hasattr(main_module, "_run_final_manuscript_llm_readiness_review")
    for retired in ("_llm_final_manuscript_readiness_review", "_final_manuscript_readiness_prompt",
                    "_sanitize_final_readiness_review_payload",
                    # the rewrite rounds the review once drove (build to delete)
                    "_llm_apply_final_minor_revision", "_llm_ground_existing_reference_citations",
                    "_llm_apply_final_subsection_revision", "_final_review_can_auto_revise"):
        assert not hasattr(WritingAgent, retired), retired
    assert REVIEW_FILE not in PACKAGE_SUBDIR_FILES["manuscript"]
    assert REVIEW_FILE not in STALE_MANUSCRIPT_ARTIFACTS
