"""The administrative importer never reactivates a revoked file binding."""

import json
import os
import sys
from types import SimpleNamespace

import pytest

from evimed_service_kit.file_bindings import COLLECTION_NAME
from evimed_service_kit.file_bindings_admin import AdminError, _private_file, apply_records, main, parse_records


def row(user="5666564418381549568", file_id="abcdef0123456789abcdef0123456789", source="peer-review", resource="case-1"):
    return {"user_id": user, "file_id": file_id, "source": source, "resource_id": resource}


class Collection:
    def __init__(self):
        self.rows = []
        self.indexes = []

    def create_index(self, keys, **options):
        self.indexes.append((keys, options))

    def update_one(self, query, update, *, upsert):
        assert upsert is True
        found = next((value for value in self.rows if all(value.get(k) == v for k, v in query.items())), None)
        if found is not None:
            return SimpleNamespace(upserted_id=None)
        self.rows.append(update["$setOnInsert"].copy())
        return SimpleNamespace(upserted_id="new")


def test_import_is_idempotent_and_never_reactivates_a_revoked_source():
    collection = Collection()
    first = row()
    shared = row(source="topic-selection", resource="case-2")
    collection.rows.append({**first, "state": "revoked"})
    records = parse_records(json.dumps([first, shared, shared]).encode())
    assert len(records) == 2
    assert apply_records({COLLECTION_NAME: collection}, records) == (1, 1)
    assert collection.rows[0]["state"] == "revoked"
    assert collection.rows[1]["state"] == "active"
    assert apply_records({COLLECTION_NAME: collection}, records) == (0, 2)
    assert collection.indexes[1][1]["unique"] is True


@pytest.mark.parametrize("value", [
    {**row(), "user_id": 5666564418381549568},
    {**row(), "user_id": "05666564418381549568"},
    {**row(), "file_id": {"$ne": None}},
    {**row(), "source": "peer-review\nforged"},
    {**row(), "state": "active"},
])
def test_untrusted_fields_cannot_reach_the_database(value):
    with pytest.raises(AdminError):
        parse_records(json.dumps([row(), value]).encode())


def test_duplicate_json_fields_are_rejected():
    with pytest.raises(AdminError):
        parse_records(b'[{"user_id":"1","user_id":"2","file_id":"f","source":"s","resource_id":"r"}]')


def test_dry_run_does_not_need_a_database_or_emit_record(tmp_path, monkeypatch, capsys):
    f = tmp_path / "verified.json"
    f.write_text(json.dumps([row()]), encoding="utf-8")
    f.chmod(0o600)
    monkeypatch.delenv("EVIMED_FILE_BINDINGS_MONGO_URI_FILE", raising=False)
    monkeypatch.delenv("EVIMED_FILE_BINDINGS_MONGO_DB", raising=False)
    assert main(["--input", str(f)]) == 0
    out = capsys.readouterr().out
    assert "1 validated unique records" in out
    assert row()["user_id"] not in out and row()["file_id"] not in out


def test_apply_requires_explicit_database_config(monkeypatch, capsys):
    monkeypatch.delenv("EVIMED_FILE_BINDINGS_MONGO_DB", raising=False)
    assert main(["--apply"]) == 1
    assert "explicit MongoDB database name" in capsys.readouterr().err


def test_database_failures_do_not_print_uri_or_claim_an_atomic_import(tmp_path, monkeypatch, capsys):
    secret = tmp_path / "mongo-uri"
    secret.write_text("mongodb://private-user:example-private-pass@db.example/test", encoding="utf-8")
    secret.chmod(0o600)
    monkeypatch.setenv("EVIMED_FILE_BINDINGS_MONGO_URI_FILE", str(secret))
    monkeypatch.setenv("EVIMED_FILE_BINDINGS_MONGO_DB", "evimed_test")

    def bad_client(*args, **kwargs):
        raise RuntimeError("private-user:example-private-pass")

    monkeypatch.setitem(sys.modules, "pymongo", SimpleNamespace(MongoClient=bad_client))
    assert main(["--apply"]) == 1
    err = capsys.readouterr().err
    assert "private-user" not in err and "example-private-pass" not in err
    assert "some new records may have been inserted" in err


@pytest.mark.skipif(os.name != "posix", reason="POSIX permissions and symlinks")
def test_private_files_refuse_shared_permissions_and_symlinks(tmp_path):
    f = tmp_path / "export.json"
    f.write_text("[]", encoding="utf-8")
    f.chmod(0o644)
    with pytest.raises(AdminError):
        _private_file(str(f), 100)
    f.chmod(0o600)
    link = tmp_path / "link.json"
    link.symlink_to(f)
    with pytest.raises(AdminError):
        _private_file(str(link), 100)
