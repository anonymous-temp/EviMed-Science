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

from corrections import SourceNotices
from extract import json_line, strict_json, sync_directory
from index import searchable_objects, tokenize
from knowledge import PMCID, card_items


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


def index_cards(db, cards, notices=None):
    db.execute("CREATE TABLE cards(pmcid TEXT PRIMARY KEY, digest_pair BLOB, offset INTEGER) WITHOUT ROWID")
    db.execute("CREATE TABLE reports(key BLOB, pmcid TEXT, quote BLOB, "
               "PRIMARY KEY(key, pmcid, quote)) WITHOUT ROWID")
    # Condensation keeps at most eight quotes. Recover all reports by original
    # variant, including raw statements for open problems.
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
            if notices is not None:
                notices.add_card(row)
            for kind, raw, _, item in card_items((row,)):
                db.execute("INSERT OR IGNORE INTO reports VALUES (?,?,?)",
                           (json_line((kind, raw)), pmcid, packed((item["quote"], item.get("section")))))
    digest = sha256()
    if cards.stat().st_size and not db.execute("SELECT 1 FROM cards LIMIT 1").fetchone():
        raise ValueError("zero_cards")
    for pair, in db.execute("SELECT digest_pair FROM cards ORDER BY pmcid"):
        digest.update(pair)
    return digest.hexdigest()


def document(entry, work, notices=None):
    obj, name, statement, variants = entry
    kind = obj["kind"]
    work.execute("DELETE FROM matched_reports")
    work.executemany("INSERT OR IGNORE INTO matched_reports SELECT pmcid, quote FROM reports WHERE key = ?",
                     ((json_line((kind, key)),) for key in variants))
    evidence = []
    for source in obj["evidence"][:8]:
        pmcid = source["pmcid"]
        quote = packed((source["quote"], source.get("card_section", source["section"])))
        if not work.execute("SELECT 1 FROM matched_reports WHERE pmcid = ? AND quote = ?",
                            (pmcid, quote)).fetchone():
            raise ExemplarError("unmatched_exemplar")
        evidence.append(dict(pmcid=pmcid, quote=source["quote"], section=source["section"],
                             background=source["background"], suggested_tools=source["suggested_tools"],
                             url=f"https://pmc.ncbi.nlm.nih.gov/articles/{pmcid}/"))
    if not evidence:
        raise ExemplarError("missing_exemplar")
    source_status = notices.status(obj, variants) if notices and notices.by_article else None
    if source_status and source_status["status"] == "retracted":
        # The condensed statement and support still incorporate this source.
        # Removing a displayed quote alone would leave that contribution intact.
        return None
    report_count, = work.execute("SELECT count(DISTINCT pmcid) FROM matched_reports").fetchone()
    item = dict(id=obj["id"], kind=kind, suggested_tools=obj["suggested_tools"], name=name, statement=statement,
                topics=obj["topics"], family_count=obj["support"], report_count=report_count,
                years=obj["years"], evidence=evidence)
    if source_status:
        item["sourceStatus"] = source_status
    fields = [name, statement, *variants, *obj["topics"], *(row["quote"] for row in evidence)]
    terms = " ".join(term for field in dict.fromkeys(fields) for term in tokenize(field))
    slugs = json.dumps(sorted(obj["suggested_tools"]))
    return terms, slugs, kind, obj["years"][1], json.dumps(item, ensure_ascii=False, sort_keys=True)


def object_rows(objects, reports, notices=None):
    for position, entry in enumerate(searchable_objects(objects)):
        try:
            row = document(entry, reports, notices)
        except ExemplarError as error:
            # Report exemplar failures in the same ID order as the output rows.
            row = str(error)
        if row is not None:
            yield entry[0]["id"], position, packed(row)


def ordered_documents(work):
    # The primary key streams objects in stable ID order, including ties.
    for data, in work.execute("SELECT document FROM objects ORDER BY id, position"):
        row = json.loads(zlib.decompress(data))
        if isinstance(row, str):
            raise ValueError(row)
        yield row


def build_bundle(cards, objects, out, *, frozen_on=None, notices_path=None):
    if not cards.is_file() or not objects.is_file():
        raise ValueError("missing_input")
    inputs = [cards, objects]
    if notices_path is not None:
        inputs.extend((notices_path, notices_path.with_suffix(".meta.json")))
    if any(out.resolve() == path.resolve() for path in inputs):
        raise ValueError("output_is_input")
    notices = SourceNotices(notices_path) if notices_path is not None else None
    out.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=out.parent, prefix=f".{out.name}.") as temp:
        path = Path(temp) / "bundle.sqlite"
        path.touch(mode=0o600)
        with scratch_db(Path(temp) / "objects.sqlite") as work:
            work.execute("CREATE TABLE objects(id TEXT, position INTEGER, document BLOB, "
                         "PRIMARY KEY(id, position)) WITHOUT ROWID")
            reports_path = Path(temp) / "reports.sqlite"
            with scratch_db(reports_path) as reports:
                archive_digest = index_cards(reports, cards, notices)
                reports.execute("CREATE TABLE matched_reports(pmcid TEXT, quote BLOB, "
                                "PRIMARY KEY(pmcid, quote)) WITHOUT ROWID")
                work.executemany("INSERT INTO objects VALUES (?,?,?)", object_rows(objects, reports, notices))
            reports_path.unlink()
            epoch = os.environ.get("SOURCE_DATE_EPOCH")
            built = datetime.fromtimestamp(int(epoch), timezone.utc) if epoch else datetime.now(timezone.utc)
            object_count, = work.execute("SELECT count(*) FROM objects").fetchone()
            meta = dict(source_schema="research-knowledge/v2", archive_digest=archive_digest,
                        object_count=object_count, built_at=built.isoformat(), frozen_on=frozen_on)
            with closing(sqlite3.connect(path)) as db, db:
                db.execute("CREATE TABLE meta(source_schema TEXT, archive_digest TEXT, object_count INTEGER, "
                           "built_at TEXT, frozen_on TEXT)")
                db.execute("INSERT INTO meta VALUES (:source_schema,:archive_digest,:object_count,:built_at,:frozen_on)",
                           meta)
                if notices and notices.by_article:
                    db.execute("CREATE TABLE source_notice_check(notices_sha256 TEXT, notices_checked_at TEXT, "
                               "notices_checked_from TEXT)")
                    db.execute("INSERT INTO source_notice_check VALUES "
                               "(:notices_sha256,:notices_checked_at,:notices_checked_from)", notices.meta)
                    meta.update(notices.meta)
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
    parser.add_argument("--notices", type=Path, help="Publication notice JSONL with its adjacent coverage receipt")
    args = parser.parse_args()
    print(json.dumps(build_bundle(args.cards, args.objects, args.out,
                                  frozen_on=args.frozen_on.isoformat() if args.frozen_on else None,
                                  notices_path=args.notices)))
