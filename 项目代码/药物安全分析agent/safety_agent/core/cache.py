"""Two-level TTL cache: in-memory dict in front of JSON files on disk.

Used by the openFDA client so repeated count queries within the TTL
never hit the network twice. An entry may carry its own TTL (the client keeps
FAERS event answers for a release cycle, labels for the default). All failures
of the disk layer degrade to "cache miss" — a broken cache must never break a
request, but every degradation is logged (no silent swallowing).
"""

from __future__ import annotations

import hashlib
import json
import time
from collections import OrderedDict
from pathlib import Path
from typing import Any

from .logging import get_logger

logger = get_logger(__name__)


class TwoLevelCache:
    """Memory + disk cache keyed by a SHA-256 of the request identity."""

    def __init__(
        self,
        cache_dir: Path | None,
        ttl_seconds: float,
        *,
        max_memory_entries: int = 2048,
    ) -> None:
        if max_memory_entries < 1:
            raise ValueError("max_memory_entries must be positive")
        self._dir = cache_dir
        self._ttl = ttl_seconds
        self._max_memory_entries = max_memory_entries
        self._memory: OrderedDict[str, tuple[float, Any]] = OrderedDict()

    @staticmethod
    def make_key(*parts: str) -> str:
        """Stable cache key from request-defining parts."""
        h = hashlib.sha256()
        for part in parts:
            h.update(part.encode("utf-8"))
            h.update(b"\x00")
        return h.hexdigest()

    @property
    def ttl_seconds(self) -> float:
        """The default time-to-live of an entry stored without its own."""
        return self._ttl

    @property
    def enabled(self) -> bool:
        return self._ttl > 0

    def get(self, key: str) -> Any | None:
        """Return the cached payload or None on miss/expiry."""
        if not self.enabled:
            return None
        now = time.time()
        entry = self._memory.get(key)
        if entry is not None:
            expires_at, payload = entry
            if expires_at > now:
                self._memory.move_to_end(key)
                return payload
            del self._memory[key]
        record = self._read_disk(key, now)
        if record is None:
            return None
        expires_at, payload = record
        self._remember(key, expires_at, payload)
        return payload

    def set(self, key: str, payload: Any, *, ttl_seconds: float | None = None) -> None:
        """Store a JSON-serializable payload in both levels, for its own TTL if given."""
        if not self.enabled:
            return
        expires_at = time.time() + (self._ttl if ttl_seconds is None else ttl_seconds)
        self._remember(key, expires_at, payload)
        self._write_disk(key, expires_at, payload)

    def discard(self, key: str) -> None:
        """Forget one entry in both levels (a superseded data release)."""
        self._memory.pop(key, None)
        path = self._path(key)
        if path is not None:
            try:
                path.unlink(missing_ok=True)
            except OSError as exc:
                logger.warning("could not remove cache file %s: %s", path, exc)

    def _remember(self, key: str, expires_at: float, payload: Any) -> None:
        self._memory[key] = (expires_at, payload)
        self._memory.move_to_end(key)
        while len(self._memory) > self._max_memory_entries:
            self._memory.popitem(last=False)

    # -- disk level ------------------------------------------------------

    def _path(self, key: str) -> Path | None:
        if self._dir is None:
            return None
        return self._dir / f"{key}.json"

    def _read_disk(self, key: str, now: float) -> tuple[float, Any] | None:
        path = self._path(key)
        if path is None or not path.is_file():
            return None
        try:
            record = json.loads(path.read_text(encoding="utf-8"))
            expires_at = float(record["expires_at"])
            if expires_at <= now:
                path.unlink(missing_ok=True)
                return None
            return expires_at, record["payload"]
        except (OSError, ValueError, KeyError, TypeError) as exc:
            # Corrupt cache files are treated as a miss and removed; the
            # warning keeps the degradation visible instead of silent.
            logger.warning("discarding unreadable cache file %s: %s", path, exc)
            try:
                path.unlink(missing_ok=True)
            except OSError:
                logger.warning("could not remove corrupt cache file %s", path)
            return None

    def _write_disk(self, key: str, expires_at: float, payload: Any) -> None:
        path = self._path(key)
        if path is None:
            return
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            record = {"expires_at": expires_at, "payload": payload}
            path.write_text(json.dumps(record, ensure_ascii=False), encoding="utf-8")
        except (OSError, TypeError, ValueError) as exc:
            logger.warning("disk cache write failed for %s: %s", path, exc)
