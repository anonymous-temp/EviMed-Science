"""Read-only lookup in a local PMC development archive. No general-purpose service."""
import argparse
import json
from pathlib import Path
import sqlite3
from time import monotonic
import zlib

from oa_evidence import digest, inspect_article, locate, read_anchor, require


def search(db, words, limit=5):
    """Literal single-token intersections in the article index. No semantic ranking."""
    require(0 < len(words) <= 16 and all(0 < len(w) <= 80 and w.isalnum() for w in words), "use literal words")
    require(type(limit) is int and 1 <= limit <= 100, "limit")
    query = " AND ".join('"' + w + '"' for w in words)
    return [dict(r) for r in db.execute(
        """SELECT pmcid, doi, journal, pubdate, title, family FROM terms JOIN docs ON docs.id=terms.rowid
           WHERE terms MATCH ? ORDER BY pubdate DESC, pmcid LIMIT ?""", (query, limit))]


def read_record(db, directory, pmcid, ref):
    """Verify the deposited bytes again before returning any source evidence."""
    import zstandard  # Only original-article readback needs the archive codec.
    row = db.execute("SELECT * FROM docs WHERE pmcid=?", (pmcid,)).fetchone()
    require(row is not None, "outside-archive")
    require(pmcid.startswith("PMC") and pmcid[3:].isascii() and pmcid[3:].isdigit(), "invalid-id")
    meta = json.loads(row["receipts"])
    require(meta.get("eligibleForPromotion") is False and meta.get("blind") is False, "scope")
    pin = dict(pmcid=pmcid, pmid=row["pmid"], doi=row["doi"], sha256=row["sha"], state="development",
               metaSha256=meta["metaSha256"], versionSha256=meta["versionSha256"])
    blobs = []
    for kind in ("xml", "json", "versions"):
        file = directory / "bodies" / (pmcid + "." + kind + ".zst")
        require(file.stat().st_size <= 7_000_000, "size")
        raw = file.read_bytes()
        require(0 <= zstandard.frame_content_size(raw) <= 6_500_000, "frame-size")
        blobs.append(zstandard.ZstdDecompressor().decompress(raw, max_output_size=6_500_000))
    article = inspect_article(pin, *blobs)
    body, pointers, sections = locate(article)
    stored = json.loads(zlib.decompress(row["locators"]))
    require(digest(body.encode()) == meta["indexSha"], "canonical-changed")
    require(stored["sections"] == sections and
            stored["pointers"] == {k: list(v) for k, v in pointers.items()}, "locator-changed")
    result = dict(pmcid=pmcid, doi=row["doi"], license=meta["license"], source=meta["source"],
                  checkedAt=meta["dateChecked"], sha256=row["sha"], eligibleForPromotion=False)
    if ref:
        require(ref in pointers, "missing-ref")
        result.update(ref=ref, locator=pointers[ref], text=read_anchor(body, pointers, ref))
    else:
        result.update(sections=sections, anchors=list(pointers))
    return result


def linked_reservations(db, reserved, previously_seen=()):
    """Find exact development links to reserved records, then exclude their full components.

    Missing registration metadata or an unmatched identifier never establishes
    independence. A citation alone does not imply participant overlap.
    """
    from collections import defaultdict

    require(reserved, "empty-reserve")
    paper_ids, trials = defaultdict(set), defaultdict(set)
    for key, item in reserved.items():
        require(key and item["family"] and item["pmid"] and item["doi"], "incomplete-identity")
        for kind, value in (("doi", item["doi"]), ("pmid", item["pmid"]), ("pmcid", key)):
            paper_ids[kind + ":" + value.lower()].add(key)
        for trial in item["trials"]:
            require(trial.isascii() and trial.isalnum(), "unresolved-registration")
            trials[trial.upper()].add(key)
    evidence = defaultdict(set)
    for identifier in previously_seen:
        keys = (trials.get(identifier[6:].upper(), ()) if identifier.lower().startswith("trial:")
                else paper_ids.get(identifier.lower(), ()))
        for key in keys:
            evidence[key].add(("prior-or-direct", identifier, "ledger"))
    articles = 0
    for paper, blob in db.execute("SELECT pmcid, locators FROM docs"):
        articles += 1
        require(paper not in reserved, "reserved-body")
        for ref in json.loads(zlib.decompress(blob))["refs"]:
            for key in paper_ids.get(ref.lower(), ()):
                evidence[key].add(("reference", ref, paper))
    require(articles, "no-development-articles")
    for trial, keys in trials.items():
        for (paper,) in db.execute("SELECT pmcid FROM docs JOIN terms ON terms.rowid=docs.id "
                                   "WHERE terms MATCH ?", ('"' + trial + '"',)):
            for key in keys:
                evidence[key].add(("trial-mention", trial, paper))
    linked = {reserved[key]["family"] for key in evidence}
    return {key: {"linked": item["family"] in linked,
                  "matches": sorted(evidence.get(key, ())), "blind": False}
            for key, item in reserved.items()}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("directory", type=Path)
    group = p.add_mutually_exclusive_group(required=True)
    group.add_argument("--search", nargs="+")
    group.add_argument("--pmcid")
    p.add_argument("--anchor")
    p.add_argument("--limit", type=int, default=5)
    args = p.parse_args()
    if args.anchor and not args.pmcid:
        p.error("an anchor needs a PMCID")
    path = (args.directory / "archive.db").resolve()
    db = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=2)
    db.row_factory = sqlite3.Row
    deadline = monotonic() + 10
    db.set_progress_handler(lambda: int(monotonic() > deadline), 10000)
    try:
        if args.search:
            hits = search(db, args.search, args.limit)
            result = {"status": "hits" if hits else "no_matches_in_snapshot", "items": hits}
        else:
            result = read_record(db, args.directory, args.pmcid, args.anchor)
        print(json.dumps({"scope": "development-only", "result": result}, ensure_ascii=False, indent=2))
    finally:
        db.close()


if __name__ == "__main__":
    main()
