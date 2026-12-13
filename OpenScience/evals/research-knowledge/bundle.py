"""Publish a read-only FTS5 snapshot of the frozen research knowledge objects."""

import argparse
from contextlib import closing, contextmanager
from datetime import date, datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import zlib

from extract import json_line, strict_json, sync_directory
from index import searchable_objects, tokenize
from knowledge import PMCID, card_items, lexical


def packed(row):
    return zlib.compress(json_line(row), level=1)


@contextmanager
def scratch_db(path):
    with closing(sqlite3.connect(path)) as db:
        # Scratch data is disposable, so it needs no rollback journal.
        db.execute("PRAGMA journal_mode=OFF")
        db.execute("PRAGMA cache_size=-8192")
        yield db


class ExemplarError(ValueError):
    pass


def index_cards(db, cards):
    db.execute("CREATE TABLE cards(pmcid TEXT PRIMARY KEY, digest_pair BLOB, offset INTEGER) WITHOUT ROWID")
    db.execute("CREATE TABLE reports(key BLOB, pmcid TEXT, PRIMARY KEY(key, pmcid)) WITHOUT ROWID")
    db.execute("CREATE TABLE quotes(pmcid TEXT, exemplar BLOB, PRIMARY KEY(pmcid, exemplar)) WITHOUT ROWID")
    # Condensation keeps at most eight quotes. Recover all reports by original
    # variant (aliases may join many), or by the problem's lexical topic.
    # Retain offsets so duplicate cards can be compared without storing their payloads.
    with cards.open("rb") as stream, cards.open("rb") as prior:
        for line in iter(stream.readline, b""):
            if not line.endswith(b"\n"):
                raise ValueError("partial_jsonl_record")
            row = strict_json(line)
            if row["status"] != "ok" or not row["card"]:
                continue
            pmcid = row["pmcid"]
            if not PMCID.fullmatch(pmcid):
                raise ValueError("invalid_pmcid")
            offset = stream.tell() - len(line)
            inserted = db.execute("INSERT OR IGNORE INTO cards VALUES (?,?,?)",
                                  (pmcid, json_line((pmcid, row["sha"])), offset))
            if not inserted.rowcount:
                prior.seek(db.execute("SELECT offset FROM cards WHERE pmcid = ?", (pmcid,)).fetchone()[0])
                if strict_json(prior.readline()) != row:
                    raise ValueError("conflicting_verified_cards")
                continue
            for kind, tool, raw, _, item in card_items((row,)):
                keys = [raw]
                if kind == "problem":
                    keys = [lexical(topic) for topic in row["card"]["topics"]] or [None]
                db.executemany("INSERT OR IGNORE INTO reports VALUES (?,?)",
                               ((json_line((kind, tool, key)), pmcid) for key in keys))
                db.execute("INSERT OR IGNORE INTO quotes VALUES (?,?)",
                           (pmcid, packed((item["quote"], item.get("section")))))
    digest = sha256()
    if cards.stat().st_size and not db.execute("SELECT 1 FROM cards LIMIT 1").fetchone():
        raise ValueError("zero_cards")
    for pair, in db.execute("SELECT digest_pair FROM cards ORDER BY pmcid"):
        digest.update(pair)
    return digest.hexdigest()


def document(entry, work):
    obj, name, statement, variants = entry
    kind, tool = obj["kind"], obj["tool"]
    keys = variants if kind != "problem" else [lexical(name) if obj["topics"] else None]
    work.execute("DELETE FROM matched_reports")
    work.executemany("INSERT OR IGNORE INTO matched_reports SELECT pmcid FROM reports WHERE key = ?",
                     ((json_line((kind, tool, key)),) for key in keys))
    evidence = []
    for source in obj["evidence"][:8]:
        pmcid = source["pmcid"]
        exemplar = packed((source["quote"], source["section"]))
        if not work.execute(
            "SELECT 1 FROM matched_reports JOIN quotes USING(pmcid) WHERE pmcid = ? AND exemplar = ?",
            (pmcid, exemplar),
        ).fetchone():
            raise ExemplarError("unmatched_exemplar")
        evidence.append(dict(pmcid=pmcid, quote=source["quote"], section=source["section"],
                             url=f"https://pmc.ncbi.nlm.nih.gov/articles/{pmcid}/"))
    if not evidence:
        raise ExemplarError("missing_exemplar")
    report_count, = work.execute("SELECT count(*) FROM matched_reports").fetchone()
    item = dict(id=obj["id"], kind=kind, tool=tool, name=name, statement=statement,
                topics=obj["topics"], family_count=obj["support"], report_count=report_count,
                years=obj["years"], evidence=evidence)
    fields = [name, statement, *variants, *obj["topics"], *(row["quote"] for row in evidence)]
    terms = " ".join(term for field in dict.fromkeys(fields) for term in tokenize(field))
    return terms, tool, kind, obj["years"][1], json.dumps(item, ensure_ascii=False, sort_keys=True)


def object_rows(objects, reports):
    for position, entry in enumerate(searchable_objects(objects)):
        try:
            row = document(entry, reports)
        except ExemplarError as error:
            # Report exemplar failures in the same ID order as the output rows.
            row = str(error)
        yield entry[0]["id"], position, packed(row)


def ordered_documents(work):
    # The primary key streams objects in stable ID order, including ties.
    for data, in work.execute("SELECT document FROM objects ORDER BY id, position"):
        row = json.loads(zlib.decompress(data))
        if isinstance(row, str):
            raise ValueError(row)
        yield row


def build_bundle(cards, objects, out, *, frozen_on=None):
    if not cards.is_file() or not objects.is_file():
        raise ValueError("missing_input")
    if out.resolve() in (cards.resolve(), objects.resolve()):
        raise ValueError("output_is_input")
    out.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=out.parent, prefix=f".{out.name}.") as temp:
        path = Path(temp) / "bundle.sqlite"
        path.touch(mode=0o600)
        with scratch_db(Path(temp) / "objects.sqlite") as work:
            work.execute("CREATE TABLE objects(id TEXT, position INTEGER, document BLOB, "
                         "PRIMARY KEY(id, position)) WITHOUT ROWID")
            reports_path = Path(temp) / "reports.sqlite"
            with scratch_db(reports_path) as reports:
                archive_digest = index_cards(reports, cards)
                reports.execute("CREATE TABLE matched_reports(pmcid TEXT PRIMARY KEY) WITHOUT ROWID")
                work.executemany("INSERT INTO objects VALUES (?,?,?)", object_rows(objects, reports))
            reports_path.unlink()
            epoch = os.environ.get("SOURCE_DATE_EPOCH")
            built = datetime.fromtimestamp(int(epoch), timezone.utc) if epoch else datetime.now(timezone.utc)
            object_count, = work.execute("SELECT count(*) FROM objects").fetchone()
            meta = dict(source_schema="research-knowledge/v1", archive_digest=archive_digest,
                        object_count=object_count, built_at=built.isoformat(), frozen_on=frozen_on)
            with closing(sqlite3.connect(path)) as db, db:
                db.execute("CREATE TABLE meta(source_schema TEXT, archive_digest TEXT, object_count INTEGER, "
                           "built_at TEXT, frozen_on TEXT)")
                db.execute("INSERT INTO meta VALUES (:source_schema,:archive_digest,:object_count,:built_at,:frozen_on)",
                           meta)
                db.execute("CREATE VIRTUAL TABLE knowledge USING fts5(terms, tool UNINDEXED, kind UNINDEXED, "
                           "latest UNINDEXED, item UNINDEXED)")
                db.executemany("INSERT INTO knowledge VALUES (?,?,?,?,?)", ordered_documents(work))
        path.replace(out)
        sync_directory(out.parent)
    return meta


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cards", type=Path, required=True)
    parser.add_argument("--objects", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--frozen-on", type=date.fromisoformat)
    args = parser.parse_args()
    print(json.dumps(build_bundle(args.cards, args.objects, args.out,
                                  frozen_on=args.frozen_on.isoformat() if args.frozen_on else None)))
