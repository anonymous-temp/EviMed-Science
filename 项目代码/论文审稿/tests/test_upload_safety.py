"""Safety checks for the review API's manuscript upload and cleanup paths."""

import asyncio
import io
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import BackgroundTasks, HTTPException, UploadFile
from evimed_service_kit import Principal

from src.api import main as api


@pytest.fixture()
def authorized_request(monkeypatch):
    # The route receives an authenticated principal and audits its outcome.
    # Authentication and audit delivery have their own HTTP-level tests.
    monkeypatch.setattr(api, "audit", lambda *_args, **_kwargs: None)
    return SimpleNamespace(), Principal("alice", (), frozenset({"peer-review.submit"}), "test-token", 2**31, "test")


@pytest.mark.parametrize("name", ["../../outside.pdf", r"C:\\outside\\paper.pdf"])
def test_submission_keeps_untrusted_filename_inside_its_job(tmp_path, monkeypatch, name, authorized_request):
    monkeypatch.setattr(api.tempfile, "gettempdir", lambda: str(tmp_path))
    monkeypatch.setattr(api.job_store, "set", AsyncMock())
    upload = UploadFile(file=io.BytesIO(b"paper"), filename=name)
    request, principal = authorized_request
    result = asyncio.run(api.submit_review(request, BackgroundTasks(), upload, False, True, principal))
    stored = api.job_store.set.await_args.args[1]
    path = Path(stored.manuscript_path)
    assert path.parent.parent == tmp_path / "medical_review"
    assert path.parent.name == result.job_id
    assert path.read_bytes() == b"paper"
    assert stored.owner_user_id == principal.user_id


def test_oversize_upload_is_rejected_without_removing_other_jobs(tmp_path, monkeypatch, authorized_request):
    monkeypatch.setattr(api.tempfile, "gettempdir", lambda: str(tmp_path))
    monkeypatch.setattr(api, "MAX_UPLOAD_BYTES", 4)
    monkeypatch.setattr(api.job_store, "set", AsyncMock())
    other = tmp_path / "medical_review" / "other" / "paper.pdf"
    other.parent.mkdir(parents=True)
    other.write_bytes(b"keep")
    upload = UploadFile(file=io.BytesIO(b"12345"), filename="paper.pdf")
    request, principal = authorized_request
    with pytest.raises(HTTPException) as caught:
        asyncio.run(api.submit_review(request, BackgroundTasks(), upload, False, True, principal))
    assert caught.value.status_code == 413
    assert other.read_bytes() == b"keep"
    assert list(other.parent.parent.iterdir()) == [other.parent]
    api.job_store.set.assert_not_awaited()


def test_cleanup_rejects_paths_outside_the_job_root(tmp_path, monkeypatch):
    monkeypatch.setattr(api.tempfile, "gettempdir", lambda: str(tmp_path))
    root = tmp_path / "medical_review"
    assert api._job_temp_dir(root / "job-1" / "paper.pdf") == (root / "job-1").resolve()
    assert api._job_temp_dir(root / "paper.pdf") is None
    assert api._job_temp_dir(tmp_path / "outside" / "paper.pdf") is None
