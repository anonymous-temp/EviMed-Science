"""Trace publication notices to knowledge objects without rebuilding the snapshot."""

import argparse
from collections import Counter
from contextlib import closing
import json
from pathlib import Path
import sqlite3

from corrections import SourceNotices, STATUS_ORDER, manifest_articles
from extract import json_line, read_rows, strict_json
from index import searchable_objects
from knowledge import card_items


def scan_cards(path, notices, target=None):
    variants = set()
    family = None
    if not path.is_file():
        raise ValueError("missing_cards")
    for row in read_rows(path):
        if row["status"] != "ok" or not row["card"]:
            continue
        notices.add_card(row)
        if row["pmcid"] == target:
            family = row.get("family")
            variants.update((kind, raw) for kind, raw, _, _ in card_items((row,)))
    return variants, family


def disposition(status):
    if status is None:
        return "in"
    if status["status"] == "retracted":
        return "excluded"
    return "flagged"


def summarize(cards, objects, notices):
    scan_cards(cards, notices)
    articles = Counter(kind for rows in notices.by_article.values() for kind in {row["kind"] for row in rows})
    affected = Counter()
    outcomes = Counter()
    total = 0
    for obj, _, _, variants in searchable_objects(objects):
        total += 1
        status = notices.status(obj, variants)
        if status:
            affected.update({row["kind"] for row in status["notices"]})
        outcomes[disposition(status)] += 1
    return dict(archiveArticlesChecked=len(notices.checked),
                articlesByNotice={kind: articles[kind] for kind in STATUS_ORDER},
                totalObjects=total, objectsByNotice={kind: affected[kind] for kind in STATUS_ORDER},
                expectedDisposition={key: outcomes[key] for key in ("in", "flagged", "excluded")})


def bundle_items(path, ids):
    with closing(sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro&immutable=1", uri=True)) as db:
        digest = None
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='source_notice_check'").fetchone():
            digest, = db.execute("SELECT notices_sha256 FROM source_notice_check").fetchone()
        if not ids:
            return {}, digest
        items = {}
        for item_id, item in db.execute("""
            SELECT json_extract(item, '$.id'), item FROM knowledge
            WHERE json_extract(item, '$.id') IN (SELECT value FROM json_each(?))
        """, (json.dumps(sorted(ids)),)):
            items[item_id] = json.loads(item)
        return items, digest


def trace(source, manifest, cards, objects, notices, bundle=None, families=None):
    articles = manifest_articles(manifest)
    pmid = source if source in articles else next(
        (key for key, pmcid in articles.items() if pmcid == source.upper()), None)
    if pmid is None:
        raise ValueError("source_not_in_manifest")
    pmcid = articles[pmid]
    if pmcid not in notices.checked:
        raise ValueError("source_missing_pubmed_check")
    variants, family = scan_cards(cards, notices, pmcid)
    if variants and families is not None:
        family = strict_json(families.read_bytes())[pmcid]
    results = []
    for obj, _, _, names in searchable_objects(objects):
        kind = obj["kind"]
        if (any((kind, name) in variants for name in names)
                or any(quote["pmcid"] == pmcid for quote in obj["evidence"])):
            status = notices.status(obj, names)
            results.append(dict(id=obj["id"], kind=kind, sourceFamily=family, familyCount=obj["support"],
                                expectedDisposition=disposition(status)))
    if bundle is not None:
        found, digest = bundle_items(bundle, {row["id"] for row in results})
        same_check = digest == notices.meta["notices_sha256"]
        for row in results:
            item = found.get(row["id"])
            if item is None:
                excluded = same_check and row["expectedDisposition"] == "excluded"
                row["bundleDisposition"] = "excluded" if excluded else "missing"
            else:
                row["bundleDisposition"] = "flagged" if item.get("sourceStatus") else "in"
                if item.get("sourceStatus"):
                    row["bundleSourceStatus"] = item["sourceStatus"]
    return dict(pmid=pmid, pmcid=pmcid, notices=notices.by_article.get(pmcid, []),
                check=notices.meta, objects=results)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", nargs="?", help="PMCID or PMID")
    parser.add_argument("--counts", action="store_true", help="Count notices and expected disposition for the archive")
    parser.add_argument("--manifest", type=Path)
    parser.add_argument("--cards", type=Path, required=True)
    parser.add_argument("--objects", type=Path, required=True)
    parser.add_argument("--notices", type=Path, required=True)
    parser.add_argument("--bundle", type=Path, help="Inspect this snapshot's actual contents")
    parser.add_argument("--families", type=Path, help="Use the family map passed to condensation")
    args = parser.parse_args()
    if not args.objects.is_file():
        parser.error("missing objects")
    notices = SourceNotices(args.notices)
    if args.counts and not any((args.source, args.bundle, args.manifest, args.families)):
        result = summarize(args.cards, args.objects, notices)
    elif not args.counts and args.source and args.manifest:
        result = trace(args.source, args.manifest, args.cards, args.objects, notices, args.bundle, args.families)
    else:
        parser.error("supply --counts, or supply a source and --manifest")
    print(json_line(result).decode().rstrip())


if __name__ == "__main__":
    main()
