"""Offline, development-only JATS evidence locators and source revisions.

This module has no network client, model, account, production mount or approval
path. Downloaders supply independently pinned NLM metadata and listing bytes.
An anchor establishes text location only. Human interpretation is a separate
review. A source change invalidates the whole dependent statement until review.
"""
from __future__ import annotations

from datetime import date
import hashlib
import json
from xml.etree import ElementTree as ET


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def text(node):
    return " ".join("".join(node.itertext()).split())


def xml(data):
    require(0 < len(data) <= 6_500_000 and b"\x00" not in data and b"<!ENTITY" not in data.upper(), "xml-review")
    return ET.fromstring(data)


def inspect_article(row, body, metadata, listing):
    """Accept only a pinned single version, unambiguous identity and explicit BY link."""
    key = row["pmcid"]
    require(key.startswith("PMC") and key[3:].isascii() and key[3:].isdigit(), "identifier")
    require(row.get("state") == "development", "not-development")
    for data, field in ((body, "sha256"), (metadata, "metaSha256"), (listing, "versionSha256")):
        require(digest(data) == row[field], "changed-" + field)
    version = xml(listing)
    require(version.findtext("{*}IsTruncated") == "false" and version.findtext("{*}Prefix") == key + "."
            and [x.text for x in version.findall("{*}CommonPrefixes/{*}Prefix")] == [key + ".1/"], "version-review")
    meta = json.loads(metadata)
    require(meta.get("license_code") == "CC BY" and meta.get("is_pmc_openaccess") is True, "rights-review")
    require(meta.get("is_retracted") is False and meta.get("version") == 1, "version-review")
    require(meta.get("xml_url") == "s3://pmc-oa-opendata/{0}.1/{0}.1.xml?md5=".format(key)
            + hashlib.md5(body, usedforsecurity=False).hexdigest(), "asset")
    doc = xml(body)
    front = doc.find("front/article-meta")
    require(doc.tag == "article" and front is not None and
            doc.get("article-type") in ("research-article", "review-article"), "article-type")
    for field in ("doi", "pmid", "pmcid"):
        ids = {(n.text or "").strip().casefold() for n in front.findall("article-id")
               if n.get("pub-id-type") == field}
        expected = str(row[field] or "").casefold()
        require(expected and ids == {expected} and str(meta.get(field) or "").casefold() == expected, "identity-" + field)
    links, mining = set(), set()
    for license_node in front.findall("permissions/license"):
        for node in license_node.iter():
            for value in (node.text, node.get("{http://www.w3.org/1999/xlink}href")):
                if value:
                    url = value.strip().replace("http://", "https://", 1).rstrip("/") + "/"
                    if url.startswith("https://creativecommons.org/"):
                        links.add(url)
                        if (node.tag == "{http://www.niso.org/schemas/ali/1.0/}license_ref"
                                and node.get("specific-use") == "textmining"):
                            mining.add(url)
    # Some publishers link a separate CC0 data waiver in the prose. Only
    # an explicit sole BY mining grant can disambiguate that combination.
    if len(mining) == 1 and mining <= BY:
        links.discard("https://creativecommons.org/publicdomain/zero/1.0/")
    require(len(links) == 1 and links.pop() in BY, "xml-rights")
    require(len(doc.findall("body")) == 1 and doc.find("body//p") is not None, "empty-body")
    return doc


BY = {"https://creativecommons.org/licenses/by/" + version + "/" for version in ("3.0", "4.0")}


def locate(doc):
    """Offsets are Unicode positions in newline-separated canonical paragraphs.

    Retain only author-supplied section paths and labels. Do not infer the
    purpose of an unlabelled paragraph. Tables have independent locators.
    """
    sections, pointers, parts = [], {}, []
    numbers = {"p": 0, "table-wrap": 0}
    end = 0

    def visit(node, parent):
        nonlocal end
        if node.tag == "sec":
            title = node.find("title")
            sections.append([parent, node.get("sec-type"), text(title) if title is not None else None])
            parent = len(sections) - 1
        if node.tag in numbers:
            numbers[node.tag] += 1
            ref = node.tag[0] + str(numbers[node.tag])
            content = text(node)
            if content:
                parts.append(content)
                pointers[ref] = (end, end + len(content), digest(content.encode()), parent)
                end += len(content) + 1
        for child in node:
            visit(child, parent)

    visit(doc.find("body"), None)
    require(numbers["p"] and any(k.startswith("p") for k in pointers), "empty-body")
    return "\n".join(parts), pointers, sections


def read_anchor(canonical, pointers, ref):
    start, end, sha, _ = pointers[ref]
    value = canonical[start:end]
    require(0 <= start < end <= len(canonical) and digest(value.encode()) == sha, "anchor-mismatch")
    return value


def review_statement(sources, statement, as_of):
    """All cited versions must remain current. Missing material never votes for the claim."""
    evidence = statement.get("evidence")
    if not evidence:
        return "unverified"
    for item in evidence:
        record = sources.get(item["pmcid"])
        if record and record.get("notice") == "retracted":
            return "withdrawn"
    for item in evidence:
        record = sources.get(item["pmcid"])
        if not record:
            return "missing"
        if record.get("notice") != "none-found":
            return "review"
        if not record.get("checked") or not 0 <= (date.fromisoformat(as_of) - date.fromisoformat(record["checked"])).days < 30:
            return "stale"
        if not item.get("sha256") or item["sha256"] != record.get("sha256"):
            return "revised"
        if not item.get("anchors"):
            return "unverified"
        for ref, expected in item["anchors"].items():
            target = record.get("pointers", {}).get(ref)
            if not target or not expected or expected != target[2]:
                return "unverified"
    return "located"


def participant_union(comparisons, *, enrolled=None):
    """Deduplicate known allocation cells across reports of the same trial.

    A reviewer defines disjoint cells from the trial flow and maps each
    comparison. Neither a shared trial ID nor equal arm names establish
    participant overlap. Unknown overlaps cannot be resolved from totals.
    When available, the separately recorded parent enrollment is an upper
    bound. It cannot prove that a particular participant map is correct.
    """
    if enrolled is not None:
        require(type(enrolled) is int and enrolled > 0, "invalid-enrollment")
    counts = {}
    total = 0
    n = 0
    for reported, cells in comparisons:
        n += 1
        require(type(reported) is int and reported > 0 and bool(cells), "unknown-overlap")
        for key, size in cells.items():
            require(isinstance(key, str) and key.strip() and type(size) is int and size > 0, "invalid-cell")
            require(counts.setdefault(key, size) == size, "conflicting-cell")
        require(sum(cells.values()) == reported, "wrong-denominator")
        total += reported
    require(n > 0, "missing-comparisons")
    participants = sum(counts.values())
    require(enrolled is None or participants <= enrolled, "exceeds-enrollment")
    return {"participants": participants, "duplicateAssignments": total - participants,
            "comparisons": n}


def figure_asset(doc, figure_id):
    """Resolve one JATS graphic. Refuse an ambiguous figure without reading a URL."""
    figures = [node for node in doc.iter("fig") if node.get("id") == figure_id]
    require(figure_id and len(figures) == 1, "unknown-figure")
    hrefs = [node.get("{http://www.w3.org/1999/xlink}href") for node in figures[0].iter("graphic")]
    require(len(hrefs) == 1 and hrefs[0], "ambiguous-graphic")
    return hrefs[0]
