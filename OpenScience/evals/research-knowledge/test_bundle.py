"""Reproducibility, complete report support and atomic publication of the FTS snapshot."""

from contextlib import closing
import gzip
from hashlib import sha256
import json
from pathlib import Path
import random
import sqlite3
import subprocess
import sys

import pytest

from bundle import build_bundle
from condense import condense
from extract import json_line
from knowledge import records

CARDS = Path(__file__).parent / "fixtures/cards.jsonl"
# Tool-independent builder with structured problem scope, SQLite 3.45.1, SOURCE_DATE_EPOCH=1797120000.
FIXTURE_SHA256 = "5be06835890e2fa09bd74ddcdf3ac4c3990edd5b66dc6c57f49570e988847ac3"


def test_fixture_bytes_under_independent_permutations(tmp_path, monkeypatch):
    monkeypatch.setenv("SOURCE_DATE_EPOCH", "1797120000")
    assert condense(CARDS, tmp_path) == {"cards": 40, "objects": 28}
    objects = tmp_path / "objects.jsonl"
    bundle = tmp_path / "bundle.sqlite"
    meta = build_bundle(CARDS, objects, bundle)
    assert meta["object_count"] == 28 and len(meta["archive_digest"]) == 64
    reference = bundle.read_bytes()
    assert sha256(reference).hexdigest() == FIXTURE_SHA256
    assert not list(tmp_path.glob(".bundle.sqlite.*"))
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
        assert len(items) == len({item["id"] for item in items}) == 28
        assert all(1 <= len(item["evidence"]) <= 8 for item in items)
        validation = next(item for item in items if "meta-analysis" in item["suggested_tools"]
                          and item["name"].startswith("External validation"))
        assert (validation["family_count"], validation["report_count"], len(validation["evidence"])) == (30, 40, 8)
    objects.write_text(objects.read_text().replace("PMC900000001", "PMC99"))
    with pytest.raises(ValueError, match="unmatched_exemplar"):
        build_bundle(cards, objects, bundle)
    assert bundle.read_bytes() == reference
    assert not list(tmp_path.glob(".bundle.sqlite.*"))


def test_empty_snapshot_is_queryable_and_missing_input_is_distinct(tmp_path):
    cards, objects, out = (tmp_path / name for name in ("cards.jsonl", "objects.jsonl", "bundle.sqlite"))
    cards.touch()
    with pytest.raises(ValueError, match="missing_input"):
        build_bundle(cards, objects, out)
    assert not out.exists()
    objects.touch()
    with pytest.raises(ValueError, match="output_is_input"):
        build_bundle(cards, objects, objects)
    build_bundle(cards, objects, out)
    with closing(sqlite3.connect(out)) as db:
        assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert db.execute("SELECT object_count FROM meta").fetchone() == (0,)
        assert db.execute("SELECT item FROM knowledge WHERE knowledge MATCH 'bias'").fetchall() == []


def test_card_duplicates_and_missing_exemplar_preserve_snapshot(tmp_path, monkeypatch):
    monkeypatch.setenv("SOURCE_DATE_EPOCH", "1797120000")
    condense(CARDS, tmp_path)
    cards, objects, out = (tmp_path / name for name in ("cards.jsonl", "objects.jsonl", "bundle.sqlite"))
    reference = build_bundle(CARDS, objects, out)
    snapshot = out.read_bytes()
    card = records(CARDS)[0]
    cards.write_bytes(CARDS.read_bytes() + json_line(card))
    assert build_bundle(cards, objects, out) == reference
    assert out.read_bytes() == snapshot
    with cards.open("ab") as stream:
        stream.write(json_line(dict(card, sha="different")))
    with pytest.raises(ValueError, match="conflicting_verified_cards"):
        build_bundle(cards, objects, out)
    obj = json.loads(objects.read_bytes().splitlines()[0])
    bad_source = dict(obj["evidence"][0], pmcid="PMC99")
    objects.write_bytes(json_line(dict(obj, id="b", evidence=[bad_source]))
                        + json_line(dict(obj, id="a", evidence=[])))
    with pytest.raises(ValueError, match="missing_exemplar"):
        build_bundle(CARDS, objects, out)
    assert out.read_bytes() == snapshot
    assert not list(tmp_path.glob(".bundle.sqlite.*"))


def test_bundle_peak_memory_stays_bounded_when_object_count_doubles(tmp_path):
    # Compress the repeated 1 KiB padding on disk. Exercise the same full JSONL
    # parser, report matching, FTS builder and independent RSS probes.
    cards = tmp_path / "cards.jsonl"
    source = dict(pmcid="PMC1", quote="Used A.", section="Methods", background=False, suggested_tools=[])
    cards.write_bytes(json_line(dict(pmcid="PMC1", status="ok", sha="test", card=dict(
        methods=[dict(name="A", quote=source["quote"], section="Methods")],
        limitations=[], pitfalls=[], openProblems=[], tools=[]))))
    obj = dict(kind="method", suggested_tools={}, name="A", variants=["A"], purposes=[], conditions=[], topics=[],
               support=1, years=[2020, 2020], evidence=[source], padding="x" * 1024)
    objects = tmp_path / "objects.jsonl.gz"
    out = tmp_path / "bundle.sqlite"
    probe = """
from pathlib import Path
import resource
import sys
from bundle import build_bundle

meta = build_bundle(*(Path(arg) for arg in sys.argv[1:]))
rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
print(meta["object_count"], rss if sys.platform == "darwin" else rss * 1024)
"""
    measurements = []
    for start in (0, 50_000):
        with gzip.open(objects, "ab", compresslevel=1) as stream:
            for i in range(start, start + 50_000):
                stream.write(json_line(dict(obj, id=f"{100_000 - i:064x}")))
        result = subprocess.check_output(
            [sys.executable, "-B", "-c", probe, str(cards.resolve()), str(objects), str(out)],
            cwd=Path(__file__).resolve().parent,
            text=True,
            timeout=120,
        )
        count, peak = map(int, result.split())
        assert count == start + 50_000
        measurements.append(peak)
        out.unlink()
    assert max(measurements) < 100 * 1024**2, measurements
    assert measurements[1] - measurements[0] < 12 * 1024**2, measurements
