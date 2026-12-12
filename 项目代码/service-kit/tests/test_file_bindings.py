"""File grants never trust a request's claimed owner or malformed identifiers."""

import asyncio

import pytest

from evimed_service_kit.file_bindings import COLLECTION_NAME, FileBindingStore, FileBindingUnavailable


class Collection:
    def __init__(self, rows=(), fail=False):
        self.rows = list(rows)
        self.fail = fail
        self.queries = []
        self.indexes = []

    async def find_one(self, query, projection):
        self.queries.append(query)
        if self.fail:
            raise RuntimeError("database credential must not be exposed")
        return next((row for row in self.rows if all(row.get(k) == v for k, v in query.items())), None)

    async def create_index(self, keys, **options):
        if self.fail:
            raise RuntimeError("database credential must not be exposed")
        self.indexes.append((keys, options))


def binding(user="5666564418381549568", file_id="file-1", **overrides):
    return {"user_id": user, "file_id": file_id, "state": "active", "source": "peer-review",
            "resource_id": "trusted-record-1", **overrides}


def store(collection):
    return FileBindingStore({COLLECTION_NAME: collection})


def test_user_scoped_grant_requires_exact_unrounded_id_and_active_state():
    collection = Collection([binding(), binding(file_id="file-2", state="revoked")])
    access = store(collection)
    assert asyncio.run(access.can_read("5666564418381549568", "file-1")) is True
    assert asyncio.run(access.can_read("5666564418381549569", "file-1")) is False
    assert asyncio.run(access.can_read("5666564418381549568", "file-2")) is False
    assert asyncio.run(access.can_read("5666564418381549568", "other")) is False


def test_a_file_can_be_shared_and_ids_need_not_be_objectid_length():
    file_id = "abcdef0123456789abcdef0123456789"
    collection = Collection([binding(file_id=file_id), binding(user="5666564418381549569", file_id=file_id)])
    access = store(collection)
    assert asyncio.run(access.can_read("5666564418381549568", file_id)) is True
    assert asyncio.run(access.can_read("5666564418381549569", file_id)) is True
    assert asyncio.run(access.can_read("5666564418381549570", file_id)) is False


def test_revoking_one_source_preserves_a_second_active_binding():
    collection = Collection([
        binding(state="revoked", source="feature-a", resource_id="case-1"),
        binding(source="feature-b", resource_id="case-2"),
    ])
    access = store(collection)
    assert asyncio.run(access.can_read("5666564418381549568", "file-1")) is True
    collection.rows[1]["state"] = "revoked"
    assert asyncio.run(access.can_read("5666564418381549568", "file-1")) is False


@pytest.mark.parametrize("user,file_id", [
    (5666564418381549568, "file-1"), ("05666564418381549568", "file-1"),
    ("9223372036854775808", "file-1"), ("0", "file-1"),
    ("5666564418381549568", {"$ne": None}), ("5666564418381549568", " file-1"),
])
def test_untrusted_or_malformed_ids_never_reach_mongo(user, file_id):
    collection = Collection([binding()])
    assert asyncio.run(store(collection).can_read(user, file_id)) is False
    assert collection.queries == []


def test_invalid_source_evidence_is_not_a_grant():
    collection = Collection([binding(source="")])
    assert asyncio.run(store(collection).can_read("5666564418381549568", "file-1")) is False


def test_database_failure_refuses_access_and_does_not_expose_error():
    with pytest.raises(FileBindingUnavailable, match="^File access authority is unavailable\\.$"):
        asyncio.run(store(Collection(fail=True)).can_read("5666564418381549568", "file-1"))


def test_initialization_creates_indexes_but_no_grants():
    collection = Collection()
    asyncio.run(store(collection).ensure_indexes())
    assert len(collection.indexes) == 2
    assert collection.indexes[1][1]["unique"] is True
    assert collection.indexes[1][0] == [("user_id", 1), ("file_id", 1), ("source", 1), ("resource_id", 1)]
    assert collection.rows == []


def test_index_initialization_fails_closed():
    with pytest.raises(FileBindingUnavailable):
        asyncio.run(store(Collection(fail=True)).ensure_indexes())
