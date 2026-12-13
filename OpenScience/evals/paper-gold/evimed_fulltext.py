"""Reconcile an offline EviMed intake with its pinned PMC deposits and Crossref observations.

Operator-only. This emits exposure identifiers and a review queue. No prose,
medical conclusions, eligibility grants or blind assignments are produced.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
from pathlib import Path
from xml.etree import ElementTree as ET


def read(path):
    return json.loads(path.read_bytes())


def index(rows, key):
    result = {}
    for row in rows:
        identity = row[key]
        if not identity or identity in result:
            raise ValueError(f"missing or duplicate {key}")
        result[identity] = row
    if not result:
        raise ValueError(f"empty {key} inventory")
    return result


def pinned(path, expected):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 6_000_000:
        raise ValueError("file unavailable")
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError("checksum mismatch")
    return data


def check_body(folder, record, version, notice):
    key = record["pmcid"]
    if not key.startswith("PMC") or not key[3:].isascii() or not key[3:].isdigit():
        return "invalid-pmcid"
    if version.get("status") != "recorded" or version.get("versions") != [1]:
        return "version-review"
    if notice.get("status") != "none-found" or notice.get("total") != 0 or notice.get("notices") != []:
        return "notice-review"
    try:
        xml = pinned(folder / (key + ".xml"), record["sha256"])
        metadata = json.loads(pinned(folder / "nlm" / (key + ".json"), record["nlmMetadataDigest"]))
        listing = pinned(folder / "nlm" / (key + "-versions.xml"), version["versionListSha256"])
        if b"<!ENTITY" in xml.upper() or b"<!ENTITY" in listing.upper():
            return "xml-review"
        versions = ET.fromstring(listing)
        if (versions.findtext("{*}IsTruncated") != "false" or
                [n.text for n in versions.findall("{*}CommonPrefixes/{*}Prefix")] != [key + ".1/"]):
            return "version-review"
        article = ET.fromstring(xml)
        ids = article.findall("front/article-meta/article-id")
        for field in ("pmid", "pmcid", "doi"):
            values = {(node.text or "").strip().lower() for node in ids
                      if node.get("pub-id-type") in ({"pmc", "pmcid"} if field == "pmcid" else {field})}
            if field == "pmcid":
                values = {"pmc" + value.removeprefix("pmc") for value in values}
            expected = record[field].lower()
            if values != {expected} or str(metadata[field]).lower() != expected:
                return "identity-review"
        if metadata["version"] != 1 or metadata["is_retracted"] is not False or metadata["is_manuscript"] is not False:
            return "version-review"
        if (metadata["license_code"] != "CC BY" or metadata["is_pmc_openaccess"] is not True or
                article.find("front/article-meta/permissions/license") is None):
            return "rights-review"
        if not any("".join(node.itertext()).strip() for node in article.iterfind("body//p")):
            return "body-missing"
    except (OSError, ValueError, TypeError, AttributeError, KeyError, ET.ParseError):
        return "source-unverified"
    return "review-candidate"


def reconcile(screened, queue, records, versions, updates, folder, development, round_id):
    candidates, inventory = index(screened, "pmid"), index(queue, "pmid")
    bodies, deposits = index(records, "pmcid"), index(versions, "pmcid")
    index(records, "pmid")
    if not round_id.strip() or set(candidates) != set(inventory) or set(bodies) != set(deposits):
        raise ValueError("round or inventory mismatch")
    if not development or not development <= bodies.keys():
        raise ValueError("empty or unknown development references")
    selected = {bodies[k]["pmid"] for k in development}
    exposed = selected | {pmid for pmid, item in inventory.items() if item["titleInPilot"] == "True"}
    groups = {candidates[i]["reviewGroup"] for i in exposed}
    entries = []
    for pmid, item in sorted(candidates.items()):
        if item["reviewGroup"] in groups:
            ids = [f"pmid:{pmid}"]
            if item["pmc"]:
                ids.append("pmcid:" + item["pmc"])
            if item["doi"]:
                ids.append("doi:" + item["doi"])
            entries.append({"source": "development or linked pilot exposure", "identifiers": ids})
    rows = []
    for key, body in sorted(bodies.items()):
        pmid = body["pmid"]
        source, order = candidates[pmid], inventory[pmid]
        if (source["status"] != "awaiting-family-and-rights-review" or source["reasons"] or
                source["pmc"] != key or order["pmcid"] != key or body["track"] not in source["tracks"] or
                source["doi"] != body["doi"] or order["doi"] != body["doi"] or
                order["titleInPilot"] != "False" or order["quarantineReason"]):
            raise ValueError(f"discovery conflict for {key}")
        status = check_body(folder, body, deposits[key], updates.get(body["doi"], {}))
        rows.append({"pmcid": key, "track": body["track"], "review": status, "sha256": body.get("sha256"),
                     "exposed": source["reviewGroup"] in groups, "usedForDevelopment": pmid in selected,
                     "eligibleForPromotion": False, "blind": False})
    return {"schema": "transfer-exposure/1", "round": round_id, "entries": entries, "intake": rows}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("screened", type=Path)
    parser.add_argument("queue", type=Path)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--round", required=True)
    parser.add_argument("--development", nargs="+", required=True)
    args = parser.parse_args()
    with args.queue.open(encoding="utf-8", newline="") as handle:
        result = reconcile(read(args.screened)["candidates"], list(csv.DictReader(handle)),
                           read(args.folder / "manifest.json"), read(args.folder / "versions.json"),
                           read(args.folder / "crossref-updates.json"), args.folder, set(args.development), args.round)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
