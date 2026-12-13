"""Reproducibility, complete report support and atomic publication of the FTS snapshot."""

from contextlib import closing
import json
from pathlib import Path
import random
import sqlite3

import pytest

from bundle import build_bundle
from condense import condense

CARDS = Path(__file__).parent / "fixtures/cards.jsonl"


def test_fixture_bytes_under_independent_permutations(tmp_path, monkeypatch):
    monkeypatch.setenv("SOURCE_DATE_EPOCH", "1797120000")
    assert condense(CARDS, tmp_path) == {"cards": 40, "objects": 41}
    objects = tmp_path / "objects.jsonl"
    bundle = tmp_path / "bundle.sqlite"
    meta = build_bundle(CARDS, objects, bundle)
    assert meta["object_count"] == 41 and len(meta["archive_digest"]) == 64
    reference = bundle.read_bytes()
    cards = tmp_path / "cards.jsonl"
    for seed in range(12):
        rng = random.Random(seed)
        for source, dest in ((CARDS, cards), (objects, objects)):
            rows = source.read_bytes().splitlines(keepends=True)
            rng.shuffle(rows)
            dest.write_bytes(b"".join(rows))
        assert build_bundle(cards, objects, bundle) == meta
        assert bundle.read_bytes() == reference

    with closing(sqlite3.connect(bundle)) as db:
        items = [json.loads(row[0]) for row in db.execute("SELECT item FROM knowledge ORDER BY rowid")]
        assert len(items) == len({item["id"] for item in items}) == 41
        assert all(1 <= len(item["evidence"]) <= 8 for item in items)
        validation = next(item for item in items if item["tool"] == "meta-analysis"
                          and item["name"].startswith("External validation"))
        assert (validation["family_count"], validation["report_count"], len(validation["evidence"])) == (12, 16, 8)
    objects.write_text(objects.read_text().replace("PMC900000001", "PMC99"))
    with pytest.raises(ValueError, match="unmatched_exemplar"):
        build_bundle(cards, objects, bundle)
    assert bundle.read_bytes() == reference


def test_empty_snapshot_is_queryable_and_missing_input_is_distinct(tmp_path):
    cards, objects, out = (tmp_path / name for name in ("cards.jsonl", "objects.jsonl", "bundle.sqlite"))
    cards.touch()
    with pytest.raises(ValueError, match="missing_input"):
        build_bundle(cards, objects, out)
    assert not out.exists()
    objects.touch()
    build_bundle(cards, objects, out)
    with closing(sqlite3.connect(out)) as db:
        assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert db.execute("SELECT object_count FROM meta").fetchone() == (0,)
        assert db.execute("SELECT item FROM knowledge WHERE knowledge MATCH 'bias'").fetchall() == []
