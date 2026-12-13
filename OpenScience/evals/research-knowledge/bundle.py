"""Publish a read-only FTS5 snapshot of the frozen research knowledge objects."""

import argparse
from collections import defaultdict
from contextlib import closing
from datetime import date, datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import sqlite3
from tempfile import NamedTemporaryFile

from extract import json_line, sync_directory
from index import searchable_objects, tokenize
from knowledge import card_items, lexical, records


def report_index(cards):
    # Condensation keeps at most eight quotes. Recover all reports by original
    # variant (aliases may join many), or by the problem's lexical topic.
    reports = defaultdict(set)
    quotes = defaultdict(set)
    for kind, tool, raw, row, item in card_items(cards):
        keys = [raw]
        if kind == "problem":
            keys = [lexical(topic) for topic in row["card"]["topics"]] or [None]
        for key in keys:
            reports[kind, tool, key].add(row["pmcid"])
        quotes[row["pmcid"]].add((item["quote"], item.get("section")))
    return reports, quotes


def document(entry, reports, quotes):
    obj, name, statement, variants = entry
    kind, tool = obj["kind"], obj["tool"]
    keys = variants if kind != "problem" else [lexical(name) if obj["topics"] else None]
    pmcids = set().union(*(reports[kind, tool, key] for key in keys))
    evidence = []
    for source in obj["evidence"][:8]:
        pmcid = source["pmcid"]
        if pmcid not in pmcids or (source["quote"], source["section"]) not in quotes[pmcid]:
            raise ValueError("unmatched_exemplar")
        evidence.append(dict(pmcid=pmcid, quote=source["quote"], section=source["section"],
                             url=f"https://pmc.ncbi.nlm.nih.gov/articles/{pmcid}/"))
    if not evidence:
        raise ValueError("missing_exemplar")
    item = dict(id=obj["id"], kind=kind, tool=tool, name=name, statement=statement,
                topics=obj["topics"], family_count=obj["support"], report_count=len(pmcids),
                years=obj["years"], evidence=evidence)
    fields = [name, statement, *variants, *obj["topics"], *(row["quote"] for row in evidence)]
    terms = " ".join(term for field in dict.fromkeys(fields) for term in tokenize(field))
    return terms, tool, kind, obj["years"][1], json.dumps(item, ensure_ascii=False, sort_keys=True)


def build_bundle(cards, objects, out, *, frozen_on=None):
    if not cards.is_file() or not objects.is_file():
        raise ValueError("missing_input")
    if out.resolve() in (cards.resolve(), objects.resolve()):
        raise ValueError("output_is_input")
    rows = records(cards) if cards.stat().st_size else []
    digest = sha256()
    for row in rows:
        digest.update(json_line([row["pmcid"], row["sha"]]))
    reports, quotes = report_index(rows)
    del rows
    entries = sorted(searchable_objects(objects), key=lambda entry: entry[0]["id"])
    epoch = os.environ.get("SOURCE_DATE_EPOCH")
    built = datetime.fromtimestamp(int(epoch), timezone.utc) if epoch else datetime.now(timezone.utc)
    meta = dict(source_schema="research-knowledge/v1", archive_digest=digest.hexdigest(),
                object_count=len(entries), built_at=built.isoformat(), frozen_on=frozen_on)
    out.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=out.parent, prefix=f".{out.name}.", delete=False) as temp:
        path = Path(temp.name)
    try:
        with closing(sqlite3.connect(path)) as db, db:
            db.execute("CREATE TABLE meta(source_schema TEXT, archive_digest TEXT, object_count INTEGER, "
                       "built_at TEXT, frozen_on TEXT)")
            db.execute("INSERT INTO meta VALUES (:source_schema,:archive_digest,:object_count,:built_at,:frozen_on)", meta)
            db.execute("CREATE VIRTUAL TABLE knowledge USING fts5(terms, tool UNINDEXED, kind UNINDEXED, "
                       "latest UNINDEXED, item UNINDEXED)")
            db.executemany("INSERT INTO knowledge VALUES (?,?,?,?,?)",
                           (document(entry, reports, quotes) for entry in entries))
        path.replace(out)
        sync_directory(out.parent)
    finally:
        path.unlink(missing_ok=True)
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
