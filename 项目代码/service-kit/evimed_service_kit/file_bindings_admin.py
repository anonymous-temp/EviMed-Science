"""Operator-only initialization and import of independently verified file grants.

This module is a local administrative tool, not a network endpoint. It never
infers ownership from a file ID, URL, or a client-supplied claim.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import stat
import sys
from pathlib import Path
from urllib.parse import urlsplit

from .file_bindings import COLLECTION_NAME, _evimed_user_id, _identifier

MAX_IMPORT_BYTES = 10 * 1024 * 1024
MAX_RECORDS = 100000


class AdminError(Exception):
    """A bounded operator-facing error which contains no credential or row."""


def _private_file(path: str, limit: int) -> bytes:
    """Read an explicitly named private regular file without following links."""
    if not path or not Path(path).is_absolute():
        raise AdminError("A private absolute file path is required.")
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    if hasattr(os, "O_BINARY"):
        flags |= os.O_BINARY
    try:
        # On platforms without O_NOFOLLOW do not silently accept a symlink.
        if Path(path).is_symlink():
            raise AdminError("A private regular file is required.")
        fd = os.open(path, flags)
        with os.fdopen(fd, "rb") as handle:
            info = os.fstat(handle.fileno())
            if (not stat.S_ISREG(info.st_mode)
                    or (os.name == "posix" and (info.st_mode & 0o077 or info.st_uid != os.geteuid()))):
                raise AdminError("A private regular file is required.")
            data = handle.read(limit + 1)
    except AdminError:
        raise
    except OSError:
        raise AdminError("Could not read a private file.") from None
    if len(data) > limit:
        raise AdminError("The private file exceeds the size limit.")
    return data


def parse_records(raw: bytes) -> list[dict[str, str]]:
    """Validate the entire trusted export before making any database writes."""
    def unique_object(pairs):
        obj = {}
        for key, value in pairs:
            if key in obj:
                raise ValueError("duplicate field")
            obj[key] = value
        return obj

    try:
        records = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object)
    except (UnicodeDecodeError, ValueError):
        raise AdminError("The import must be UTF-8 JSON.") from None
    if not isinstance(records, list) or len(records) > MAX_RECORDS:
        raise AdminError("The import must be a bounded JSON array.")
    required = {"user_id", "file_id", "source", "resource_id"}
    seen: set[tuple[str, str, str, str]] = set()
    result: list[dict[str, str]] = []
    for row in records:
        if not isinstance(row, dict) or set(row) != required:
            raise AdminError("An import record has invalid fields.")
        if not _evimed_user_id(row["user_id"]) or any(not _identifier(row[key]) for key in required - {"user_id"}):
            raise AdminError("An import record has invalid identifiers.")
        key = tuple(row[k] for k in ("user_id", "file_id", "source", "resource_id"))
        if key not in seen:
            seen.add(key)
            result.append({key: row[key] for key in ("user_id", "file_id", "source", "resource_id")})
    return result


def apply_records(database, records: list[dict[str, str]]) -> tuple[int, int]:
    """Create indexes and insert absent bindings; never reactivate or overwrite."""
    collection = database[COLLECTION_NAME]
    collection.create_index([("user_id", 1), ("file_id", 1), ("state", 1)], name="file_binding_lookup")
    collection.create_index([("user_id", 1), ("file_id", 1), ("source", 1), ("resource_id", 1)],
                            name="file_binding_source_unique", unique=True)
    inserted = 0
    for row in records:
        # Existing bindings, including revoked bindings, remain unchanged.
        result = collection.update_one(row, {"$setOnInsert": {**row, "state": "active"}}, upsert=True)
        inserted += int(result.upserted_id is not None)
    return inserted, len(records) - inserted


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Initialize file binding indexes and import a trusted JSON export.")
    parser.add_argument("--input", help="Absolute path to a private, independently verified JSON export")
    parser.add_argument("--apply", action="store_true", help="Connect and write; without this flag only validate the export")
    args = parser.parse_args(argv)
    try:
        records = parse_records(_private_file(args.input, MAX_IMPORT_BYTES)) if args.input else []
        if not args.apply:
            print(f"Dry run: {len(records)} validated unique records; no database connection or writes.")
            return 0
        uri_file = os.environ.get("EVIMED_FILE_BINDINGS_MONGO_URI_FILE", "")
        db_name = os.environ.get("EVIMED_FILE_BINDINGS_MONGO_DB", "")
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,63}", db_name):
            raise AdminError("An explicit MongoDB database name is required.")
        try:
            uri = _private_file(uri_file, 8192).decode("utf-8").strip()
            parsed = urlsplit(uri)
            if parsed.scheme not in {"mongodb", "mongodb+srv"} or not parsed.netloc:
                raise ValueError("invalid URI")
        except (UnicodeDecodeError, ValueError):
            raise AdminError("The MongoDB URI file is invalid.") from None
        try:
            from pymongo import MongoClient
        except ImportError:
            raise AdminError("The operator environment requires pymongo.") from None
        client = None
        try:
            client = MongoClient(uri, serverSelectionTimeoutMS=5000)
            added, existing = apply_records(client[db_name], records)
        except Exception:
            raise AdminError("The database operation failed; some new records may have been inserted. Retrying is safe.") from None
        finally:
            if client is not None:
                client.close()
        print(f"Applied: {added} inserted, {existing} already existed; existing states were not changed.")
        return 0
    except AdminError as error:
        print(str(error), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
