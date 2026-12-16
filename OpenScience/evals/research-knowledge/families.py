"""Link archived reports by registration fields without changing the source archive."""

import argparse
from collections import defaultdict
from contextlib import closing
from hashlib import sha256
import json
from pathlib import Path
import re
import sqlite3

from article import SECTION_TYPES, normalize, parse_article, read_xml
from extract import strict_json
from knowledge import PMCID, replace_lines

REGISTRATION = re.compile(
    r"\b(?:NCT\d{8}|ISRCTN\d{8}|ChiCTR[-\w]{0,16}\d{6,12}|UMIN\d{9}|ACTRN\d{14}|CRD\d{11}|"
    r"\d{4}-\d{6}-\d{2}|DRKS\d{8}|jRCT\w{0,12}\d{6,12}|CTRI/\d{4}/\d{2}/\d{5,6})\b", re.I | re.ASCII)
# Registry + identifier pairs also appear inline without a dedicated JATS field.
REGISTRY_PAIR = re.compile(r"\b(?:ClinicalTrials\.gov|PROSPERO|EudraCT|ISRCTN|UMIN)[\s:#,().-]+$",
                           re.I | re.ASCII)
# Exact JATS field labels, including publisher variants of the registration block.
FIELDS = {"registration", "trial registration", "trial registration number", "clinical trial registration",
          "pre-registered clinical trial number", "clinical trial registration number", "registration number",
          "systematic review registration", "review registration", "prospero registration number",
          "study registration", "protocol registration", "trial-registration", "clinical-trial",
          "prospero", "eudract", "clinicaltrials.gov"}


def identifiers(node):
    text = " ".join(node.itertext())
    links = (n.get(attr, "") for n in node.iter()
             for attr in ("{http://www.w3.org/1999/xlink}href", "source-id"))
    return {i.upper() for i in REGISTRATION.findall(normalize(" ".join((text, *links))))}


def registrations(root):
    """Return candidate own registrations and IDs seen only in discussion/references."""
    own, citations, linked = set(), set(), set()
    for node in root.findall("back//ref-list"):
        citations.update(identifiers(node))
    for node in root.findall("front/article-meta/*"):
        if (node.tag in {"article-id", "clinical-trial-registry", "trial-reg"}
                or node.get("document-type") == "clinical-trial"):
            own.update(identifiers(node))
        if node.tag == "custom-meta-group":
            for field in node.findall("custom-meta"):
                if normalize(field.findtext("meta-name", "")).casefold() in FIELDS:
                    own.update(identifiers(field))

    def visit(node, eligible=False, field=False):
        if node.tag == "sec":
            title = normalize(node.findtext("title", "")).casefold().rstrip(":.")
            types = set(node.get("sec-type", "").casefold().split("|")) | {title}
            if "discussion" in types:
                citations.update(identifiers(node))
                return
            if types & {"intro", "background", "results", "conclusions"}:
                return
            eligible = eligible or any(SECTION_TYPES.get(t, t) == "methods" for t in types)
            field = field or (eligible and bool(types & FIELDS))
        for child in node:
            if child.tag == "sec":
                visit(child, eligible, field)
            elif child.tag == "p" and (field or eligible):
                if child.find(".//xref[@ref-type='bibr']") is not None:
                    continue
                ids = identifiers(child)
                if not ids:
                    continue
                text = normalize("".join(child.itertext()))
                label = text.partition(":")[0].casefold()
                if field or label in FIELDS or REGISTRATION.fullmatch(text.rstrip(".")):
                    own.update(ids)
                elif len(ids) == 1:
                    match = REGISTRATION.search(text)
                    if (child.find(".//ext-link[@ext-link-type='pmc:clinical-trial']") is not None
                            or (match and REGISTRY_PAIR.search(text[:match.start()]))):
                        linked.update(ids)

    for abstract in root.findall("front/article-meta/abstract"):
        visit(abstract, eligible=True)
    body = root.find("body")
    if body is not None:
        visit(body)
    # Publishers also auto-link cited trials. Do not select among competing
    # linked registrations, or add them to an explicit registration field.
    if not own and len(linked) == 1:
        own.update(linked)
    return own, citations - own


def family_map(base, registrations_by_report):
    """Union existing families, choosing the lexical minimum independently of input order."""
    parent = {f: f for f in base.values()}
    if not parent or not all(f and f.strip() for f in parent):
        raise ValueError("missing_family")

    def find(family):
        while parent[family] != family:
            parent[family] = parent[parent[family]]
            family = parent[family]
        return family

    owners = {}
    for pmcid, ids in registrations_by_report.items():
        for key in ids:
            a, b = find(base[pmcid]), find(owners.setdefault(key, base[pmcid]))
            parent[max(a, b)] = min(a, b)
    return {p: find(base[p]) for p in sorted(base)}


def load_families(path, docs):
    """Require full coverage and never allow a supplied map to split an archive family."""
    result = strict_json(path.read_bytes()) if path else {p: doc["family"] for p, doc in docs.items()}
    existing = {}
    for p, doc in docs.items():
        family = result.get(p)
        if not isinstance(family, str) or not family.strip():
            raise ValueError(f"Unknown family for {p}")
        if doc["family"] and existing.setdefault(doc["family"], family) != family:
            raise ValueError("split_archive_family")
    return result


def verified_xml(archive, pmcid, digest):
    if not PMCID.fullmatch(pmcid):
        raise ValueError("invalid_pmcid")
    xml = read_xml(archive / "bodies" / f"{pmcid}.xml.zst")
    if sha256(xml).hexdigest() != digest:
        raise ValueError("archive_hash_mismatch")
    return xml


def build(archive, out):
    base, own, cited = {}, {}, {}
    uri = (archive / "archive.db").resolve().as_uri() + "?mode=ro&immutable=1"
    with closing(sqlite3.connect(uri, uri=True)) as db:
        for p, family, digest in db.execute("SELECT pmcid, family, sha FROM docs"):
            base[p] = family
            own[p], cited[p] = registrations(parse_article(verified_xml(archive, p, digest)))
    linked = family_map(base, own)
    broad = family_map(base, {p: own[p] | cited[p] for p in base})
    owners = defaultdict(set)
    for p, ids in own.items():
        for key in ids:
            owners[key].add(linked[p])
    replace_lines(out / "families.json", [linked])
    return dict(reports=len(base), before=len(set(base.values())), after=len(set(linked.values())),
                registered=sum(map(bool, own.values())), cited_only=sum(map(bool, cited.values())),
                cited_to_other_owner=sum(any(owners[key] - {linked[p]} for key in ids)
                                         for p, ids in cited.items()),
                extra_merges_including_citations=len(set(linked.values())) - len(set(broad.values())))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(build(args.archive, args.out)))
