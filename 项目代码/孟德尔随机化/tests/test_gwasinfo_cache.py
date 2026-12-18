"""The adapter-owned, read-only cache of the public OpenGWAS `/gwasinfo` listing (engines-perf #4).

Every job used to download the 50k-row listing (15-30 s) because the in-memory copy died with the job's process. A
copy the adapter keeps (at most 24 hours old, written atomically, mounted read-only) is read first; a stale, foreign,
linked or oversized copy is ignored and the API is asked as before.
"""
from __future__ import annotations

import json
import os
import time

import pytest

from mr_agent.tools import gwas

LISTING = {"ieu-a-2": {"id": "ieu-a-2", "trait": "Body mass index"}}


@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    monkeypatch.setattr(gwas, "_gwas_db_cache", None)
    monkeypatch.setattr(gwas, "gwas_db_provenance", None)
    calls = []

    class Response:
        status_code = 200

        def raise_for_status(self):
            return None

        def json(self):
            return {"api-row": {"id": "api-row"}}

    def post(*_args, **_kwargs):
        calls.append(1)
        return Response()
    monkeypatch.setattr(gwas.requests, "post", post)
    return calls


def test_a_fresh_cache_is_read_and_the_api_is_not_asked(tmp_path, monkeypatch, fresh):
    gwas.write_gwasinfo_cache(str(tmp_path), LISTING, fetched_at=time.time() - 3600)
    monkeypatch.setenv(gwas.GWASINFO_CACHE_ENV, str(tmp_path))
    assert gwas._get_gwas_db() == LISTING
    assert fresh == [] and gwas.gwas_db_provenance["source"] == "cache"


@pytest.mark.parametrize("change", ["stale", "foreign_api", "symlink", "empty", "garbage"])
def test_an_unusable_cache_falls_back_to_the_api(tmp_path, monkeypatch, fresh, change):
    directory = tmp_path / "cache"
    if change == "stale":
        gwas.write_gwasinfo_cache(str(directory), LISTING, fetched_at=time.time() - 25 * 3600)
    elif change == "foreign_api":
        directory.mkdir()
        (directory / gwas.GWASINFO_CACHE_FILE).write_text(json.dumps({"api": "https://elsewhere", "fetched_at": time.time(), "data": LISTING}))
    elif change == "symlink":
        real = tmp_path / "real"
        gwas.write_gwasinfo_cache(str(real), LISTING)
        directory.mkdir()
        os.symlink(real / gwas.GWASINFO_CACHE_FILE, directory / gwas.GWASINFO_CACHE_FILE)
    elif change == "empty":
        directory.mkdir()
        (directory / gwas.GWASINFO_CACHE_FILE).write_text(json.dumps({"api": gwas.OPENGWAS_API, "fetched_at": time.time(), "data": {}}))
    else:
        directory.mkdir()
        (directory / gwas.GWASINFO_CACHE_FILE).write_text("{not json")
    monkeypatch.setenv(gwas.GWASINFO_CACHE_ENV, str(directory))
    assert gwas._get_gwas_db() == {"api-row": {"id": "api-row"}}
    assert fresh == [1] and gwas.gwas_db_provenance["source"] == "api"


def test_without_the_variable_the_api_is_asked(monkeypatch, fresh):
    monkeypatch.delenv(gwas.GWASINFO_CACHE_ENV, raising=False)
    assert gwas._get_gwas_db() == {"api-row": {"id": "api-row"}} and fresh == [1]


def test_an_oversized_cache_is_not_read(tmp_path, monkeypatch, fresh):
    gwas.write_gwasinfo_cache(str(tmp_path), LISTING)
    monkeypatch.setattr(gwas, "GWASINFO_CACHE_MAX_BYTES", 10)
    monkeypatch.setenv(gwas.GWASINFO_CACHE_ENV, str(tmp_path))
    assert gwas._get_gwas_db() == {"api-row": {"id": "api-row"}} and fresh == [1]


def test_the_writer_refuses_an_empty_listing(tmp_path):
    with pytest.raises(ValueError):
        gwas.write_gwasinfo_cache(str(tmp_path), {})
