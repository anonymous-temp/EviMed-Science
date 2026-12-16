"""Offline discovery from EviMed literature batches and PubMed EFetch XML.

Only bibliographic identifiers leave this stage. A PubMed match, a PMC
identifier and a journal metric grant neither a licence nor eligibility
for training. No output here can be imported as gold or as a method card.
"""
import argparse
import hashlib
import json
from collections import Counter, defaultdict
from pathlib import Path
from xml.etree import ElementTree

REGISTRATION = Path(__file__).with_name("replication") / "registration.json"
REVIEW_LINKS = frozenset({"RetractionIn", "RetractionOf", "ErratumIn", "ErratumFor",
                          "ExpressionOfConcernIn", "ExpressionOfConcernFor", "UpdateIn", "UpdateOf",
                          "CorrectedandRepublishedIn", "CorrectedandRepublishedFrom"})
REVIEW_TYPES = frozenset({"Retracted Publication", "Retraction of Publication", "Published Erratum",
                          "Expression of Concern", "Preprint", "Comment"})


def pubmed_records(path):
    for article in ElementTree.parse(path).findall("PubmedArticle"):
        ids = {node.get("IdType"): node.text for node in article.findall("PubmedData/ArticleIdList/ArticleId")}
        yield {
            "pmid": article.findtext("MedlineCitation/PMID"),
            "doi": (ids.get("doi") or "").lower().strip(),
            "pmc": ids.get("pmc"),
            "types": {node.text for node in article.findall(".//PublicationType")},
            "links": [(node.get("RefType"), node.findtext("PMID")) for node in article.findall(".//CommentsCorrections")],
            "trials": {node.text for node in article.findall(".//AccessionNumber") if node.text and node.text.startswith("NCT")},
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
            pmid = str(row.get("pmid") or "")
            if not pmid.isascii() or not pmid.isdigit() or not 0 < len(pmid) <= 9 or pmid.startswith("0"):
                counts["missingIdentity"] += 1
                continue
            tracks[pmid].add(batch["track"])
    if not tracks:
        raise ValueError("no identifiable candidates")
    index = {}
    linked = defaultdict(set)
    reasons = defaultdict(set)
    for record in records:
        key = record["pmid"]
        if key not in tracks:
            continue
        if key in index and index[key] != record:
            reasons[key].add("conflicting-metadata")
        index[key] = record
        families = {"pmid:" + key, *("trial:" + trial.lower() for trial in record["trials"])}
        if record["doi"]:
            families.add("doi:" + record["doi"])
        for kind, related in record["links"]:
            if kind in REVIEW_LINKS:
                reasons[key].add("version-review")
            if related:
                families.add("pmid:" + related)
        if record["types"] & REVIEW_TYPES:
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
    neighbours = defaultdict(set)
    for family, members in linked.items():
        if family.startswith("doi:") and len(members) > 1:
            for key in members:
                reasons[key].add("ambiguous-doi")
        anchor = min(members)
        neighbours[anchor].update(members)
        for key in members:
            neighbours[key].add(anchor)
    rows, visited = [], set()
    for pmid in sorted(tracks):
        if pmid in visited:
            continue
        component, frontier = set(), [pmid]
        while frontier:
            key = frontier.pop()
            if key in component:
                continue
            component.add(key)
            frontier.extend(neighbours[key] - component)
        visited.update(component)
        flags = sorted(set().union(*(reasons[k] for k in component)))
        for key in sorted(component):
            row = index.get(key, {})
            rows.append({"pmid": key, "doi": row.get("doi") or None, "pmc": row.get("pmc"),
                         "tracks": sorted(tracks[key]), "reviewGroup": pmid, "reasons": flags,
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
