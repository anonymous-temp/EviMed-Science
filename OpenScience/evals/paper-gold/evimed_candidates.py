"""Offline discovery from EviMed literature batches and PubMed EFetch XML.

Only bibliographic identifiers leave this stage. A PubMed match, a PMC
identifier and a journal metric grant neither a licence nor eligibility
for training. No output here can be imported as gold or as a method card.
"""
import argparse
import hashlib
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path
from xml.etree import ElementTree

_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))

from source_hygiene import (  # noqa: E402
    PUBMED_REVIEW_LINKS as REVIEW_LINKS,
    PUBMED_REVIEW_TYPES as REVIEW_TYPES,
    extract_registration_ids,
    normalize_doi,
    normalize_pmid,
    union_find_components,
)

REGISTRATION = Path(__file__).with_name("replication") / "registration.json"


def pubmed_records(path):
    for article in ElementTree.parse(path).findall("PubmedArticle"):
        ids = {node.get("IdType"): node.text for node in article.findall("PubmedData/ArticleIdList/ArticleId")}
        accessions = [node.text for node in article.findall(".//AccessionNumber") if node.text]
        yield {
            "pmid": article.findtext("MedlineCitation/PMID"),
            "doi": normalize_doi(ids.get("doi")) or "",
            "pmc": ids.get("pmc"),
            "types": {node.text for node in article.findall(".//PublicationType")},
            "links": [(node.get("RefType"), node.findtext("PMID")) for node in article.findall(".//CommentsCorrections")],
            "trials": extract_registration_ids(accessions),
        }


def screen(batches, records, registration):
    roles = {key.lower(): value for key, value in registration["roles"].items()}
    if not roles or "confirmation" not in roles.values():
        raise ValueError("missing frozen confirmation families")
    tracks = defaultdict(set)
    counts = Counter()
    for batch in batches:
        if batch.get("failed") or not isinstance(batch.get("items"), list):
            counts["failedBatches"] += 1
            continue
        if not batch["items"]:
            counts["emptyBatches"] += 1
        for row in batch["items"]:
            counts["records"] += 1
            pmid = normalize_pmid(row.get("pmid"))
            if not pmid:
                counts["missingIdentity"] += 1
                continue
            tracks[pmid].add(batch["track"])
    if not tracks:
        raise ValueError("no identifiable candidates")
    index = {}
    linked = defaultdict(set)
    reasons = defaultdict(set)
    for record in records:
        key = normalize_pmid(record.get("pmid"))
        if not key or key not in tracks:
            continue
        if key in index and index[key] != record:
            reasons[key].add("conflicting-metadata")
        index[key] = record
        trials = extract_registration_ids(record.get("trials") or ())
        families = {"pmid:" + key, *("trial:" + trial.lower() for trial in trials)}
        doi = normalize_doi(record.get("doi"))
        if doi:
            families.add("doi:" + doi)
        for overlap in record.get("overlapIds") or ():
            if isinstance(overlap, str) and overlap.strip():
                families.add("overlap:" + overlap.strip().lower())
        for kind, related in record.get("links") or ():
            if kind in REVIEW_LINKS:
                reasons[key].add("version-review")
            rel_pmid = normalize_pmid(related)
            if rel_pmid:
                families.add("pmid:" + rel_pmid)
        if set(record.get("types") or ()) & REVIEW_TYPES:
            reasons[key].add("publication-review")
        for family in families:
            linked[family].add(key)
            if family in roles:
                reasons[key].add("registered-" + roles[family])
    for pmid in tracks:
        linked["pmid:" + pmid].add(pmid)
        if pmid not in index:
            reasons[pmid].add("not-verified")
    # Quarantine all neighbours of a reserved or disputed item, including
    # transitive links. Do not equate a publication with an independent study.
    for family, members in linked.items():
        if family.startswith("doi:") and len(members) > 1:
            for key in members:
                reasons[key].add("ambiguous-doi")
    rows = []
    for component in union_find_components(tracks.keys(), linked.values()):
        review_group = component[0]
        flags = sorted(set().union(*(reasons[k] for k in component)))
        for key in component:
            row = index.get(key, {})
            rows.append({"pmid": key, "doi": normalize_doi(row.get("doi")), "pmc": row.get("pmc"),
                         "tracks": sorted(tracks[key]), "reviewGroup": review_group, "reasons": flags,
                         "status": "quarantine" if flags else "awaiting-family-and-rights-review"})
    counts.update({"distinctPMIDs": len(tracks), "verified": len(index),
                   "quarantined": sum(row["status"] == "quarantine" for row in rows)})
    return {"schema": "evimed-discovery/1", "counts": dict(counts), "candidates": rows}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("batches", type=Path)
    parser.add_argument("pubmed", nargs="+", type=Path)
    args = parser.parse_args()
    result = screen([json.loads(line) for line in args.batches.read_text().splitlines() if line.strip()],
                    (record for path in args.pubmed for record in pubmed_records(path)), json.loads(REGISTRATION.read_text()))
    result["inputDigests"] = [hashlib.sha256(path.read_bytes()).hexdigest() for path in [REGISTRATION, args.batches, *sorted(args.pubmed)]]
    print(json.dumps(result, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
