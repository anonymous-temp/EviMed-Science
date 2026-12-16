"""Split a frozen paper-card ledger by publication date and archive family."""

import argparse
from contextlib import closing
from datetime import date
import json
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from families import load_families

CUTOFF = date(2026, 7, 1)


def archive_rows(database):
    uri = database.resolve().as_uri() + "?mode=ro&immutable=1"
    with closing(sqlite3.connect(uri, uri=True)) as db:
        db.row_factory = sqlite3.Row
        return {row["pmcid"]: row for row in db.execute("""
            SELECT d.pmcid, family, journal, pubdate, sha, receipts, h.pmcid IS NOT NULL AS held
            FROM docs d LEFT JOIN holds h USING (pmcid)
        """)}


def verify(row, doc):
    if not doc["family"] or not doc["family"].strip():
        raise ValueError(f"Unknown family for {row['pmcid']}")
    if any(row[k] != doc[k] for k in ("family", "journal", "pubdate", "sha")):
        raise ValueError(f"Archive mismatch for {row['pmcid']}")
    if row["status"] == "ok" and row["license"] != json.loads(doc["receipts"])["license"]:
        raise ValueError(f"License mismatch for {row['pmcid']}")


def split(cards, database, out, families=None):
    docs = archive_rows(database)
    linked = load_families(families, docs)
    # Store only byte positions, keeping retries and large quote payloads out of memory.
    latest = {}
    out.mkdir(parents=True, exist_ok=True)
    names = ("dev-cards.jsonl", "blind-pool.jsonl")
    if cards.resolve() in {(out / name).resolve() for name in names}:
        raise ValueError("Keep source and split outputs separate")
    with cards.open("rb") as source, TemporaryDirectory(dir=out) as stage:
        while (line := source.readline()):
            latest[json.loads(line)["pmcid"]] = source.tell() - len(line)
        early = {p for p in latest if date.fromisoformat(docs[p]["pubdate"]) < CUTOFF}
        reserved = {linked[p] for p, doc in docs.items() if date.fromisoformat(doc["pubdate"]) < CUTOFF}
        counts = dict(dev=0, blind=0, overlap=0, held=0, unavailable=0)
        paths = [Path(stage) / name for name in names]
        with paths[0].open("wb") as dev, paths[1].open("wb") as pool:
            for pmcid, position in latest.items():
                doc = docs[pmcid]
                if doc["held"]:
                    counts["held"] += 1
                    continue
                source.seek(position)
                line = source.readline()
                row = json.loads(line)
                verify(row, doc)
                if row["status"] != "ok":
                    counts["unavailable"] += 1
                elif pmcid in early:
                    dev.write(line.rstrip(b"\r\n") + b"\n")
                    counts["dev"] += 1
                elif linked[pmcid] in reserved:
                    counts["overlap"] += 1
                else:
                    pool.write(line.rstrip(b"\r\n") + b"\n")
                    counts["blind"] += 1
        for path in paths:
            path.replace(out / path.name)
    return counts


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("cards", "database", "out"):
        parser.add_argument("--" + name, required=True, type=Path)
    parser.add_argument("--families", type=Path)
    args = parser.parse_args()
    print(json.dumps(split(**vars(args))))
