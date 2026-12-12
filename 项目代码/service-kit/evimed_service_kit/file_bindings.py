"""Read trusted file grants without letting callers claim an existing file.

Only the service that verifies an upload or an existing feature record may
write these grants. This module exposes no grant-creation operation.
"""

from __future__ import annotations

COLLECTION_NAME = "evimed_file_user_bindings"


class FileBindingUnavailable(Exception):
    """The authority cannot be read. Callers must refuse the file request."""


def _identifier(value: object) -> bool:
    return (isinstance(value, str) and 0 < len(value) <= 256
            and value == value.strip() and all(ch.isprintable() for ch in value))


def _evimed_user_id(value: object) -> bool:
    """Match a positive signed BIGINT without accepting rounded JSON numbers."""
    return (isinstance(value, str) and value.isascii() and value.isdigit()
            and value[0:1] in "123456789" and len(value) <= 19
            and int(value) <= 9223372036854775807)


class FileBindingStore:
    """Read active grants for an EviMed ID from an async Mongo DB.

    The ID must come from the trusted control-plane mapping of a verified
    Science principal, never from a client request.
    """

    def __init__(self, database):
        self._collection = database[COLLECTION_NAME]

    async def ensure_indexes(self) -> None:
        """Initialize the lookup and per-feature uniqueness indexes, without grants."""
        try:
            await self._collection.create_index(
                [("user_id", 1), ("file_id", 1), ("state", 1)],
                name="file_binding_lookup",
            )
            await self._collection.create_index(
                [("user_id", 1), ("file_id", 1), ("source", 1), ("resource_id", 1)],
                name="file_binding_source_unique", unique=True,
            )
        except Exception:
            raise FileBindingUnavailable("File access authority is unavailable.") from None

    async def can_read(self, evimed_user_id: str, file_id: str) -> bool:
        """Check a trusted mapped EviMed user ID, never a client-supplied ID."""
        if not _evimed_user_id(evimed_user_id) or not _identifier(file_id):
            return False
        try:
            grant = await self._collection.find_one(
                {"user_id": evimed_user_id, "file_id": file_id, "state": "active"},
                {"_id": 0, "user_id": 1, "file_id": 1, "state": 1, "source": 1, "resource_id": 1},
            )
        except Exception:
            raise FileBindingUnavailable("File access authority is unavailable.") from None
        return bool(
            isinstance(grant, dict)
            and grant.get("user_id") == evimed_user_id
            and grant.get("file_id") == file_id
            and grant.get("state") == "active"
            and _identifier(grant.get("source"))
            and _identifier(grant.get("resource_id"))
        )
