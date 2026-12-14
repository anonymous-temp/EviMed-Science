"""Check an archive manifest for PubMed publication notices and freeze the findings."""

import argparse
from collections import Counter, defaultdict
from datetime import date, datetime, timezone
import fcntl
from hashlib import sha256
from pathlib import Path
import re
import subprocess
import time
from urllib.parse import urlencode
from xml.etree import ElementTree as ET

from extract import json_line, read_rows, strict_json
from knowledge import PMCID, card_items, replace_bytes, replace_lines

EFETCH = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi"
BATCH_SIZE = 200
REQUEST_LIMIT = 99
RESPONSE_LIMIT = 16 * 1024**2
NOTICE_TYPES = {
    "RetractionIn": "retracted",
    "ErratumIn": "corrected",
    "ExpressionOfConcernIn": "concern",
}
# RefSource is a PubMed citation. Store only its leading publication date, at
# the precision supplied. Neither the notice body nor citation text is retained.
CITATION_DATE = re.compile(r"\. ([0-9]{4})(?: ([A-Z][a-z]{2})(?: ([0-9]{1,2}))?)?(?=[;.]|$)")
MONTHS = dict(zip("Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(), range(1, 13)))
STATUS_ORDER = ("retracted", "concern", "corrected")


class SourceNotices:
    """Link notices to the complete set of reports behind a condensed object."""

    def __init__(self, path):
        receipt = strict_json(path.with_suffix(".meta.json").read_bytes())
        payload = path.read_bytes()
        digest = sha256(payload).hexdigest()
        if receipt["sha256"] != digest or (payload and not payload.endswith(b"\n")):
            raise ValueError("invalid_notice_digest")
        self.checked = set(receipt["pmcids"])
        self.meta = dict(notices_sha256=digest, notices_checked_at=receipt["checkedAt"],
                         notices_checked_from=receipt["checkedFrom"])
        self.by_article = defaultdict(list)
        self.by_variant = defaultdict(set)
        for line in payload.splitlines():
            row = strict_json(line)
            pmcid = row["pmcid"]
            if pmcid not in self.checked or row["kind"] not in STATUS_ORDER:
                raise ValueError("invalid_source_notice")
            self.by_article[pmcid].append(row)

    def add_card(self, row):
        pmcid = row["pmcid"]
        if pmcid not in self.checked:
            raise ValueError("card_missing_pubmed_check")
        if pmcid in self.by_article:
            for kind, variant, _, _ in card_items((row,)):
                self.by_variant[kind, variant].add(pmcid)

    def status(self, obj, variants):
        pmcids = {source["pmcid"] for source in obj["evidence"] if source["pmcid"] in self.by_article}
        for variant in variants:
            pmcids.update(self.by_variant.get((obj["kind"], variant), ()))
        if not pmcids:
            return None
        notices = [row for pmcid in sorted(pmcids) for row in self.by_article[pmcid]]
        kinds = {row["kind"] for row in notices}
        return dict(status=next(kind for kind in STATUS_ORDER if kind in kinds), notices=notices)


def pmid_string(value):
    if type(value) is int:
        value = str(value)
    if not isinstance(value, str) or not re.fullmatch(r"[1-9][0-9]{0,15}", value):
        raise ValueError("invalid_pmid")
    return value


def manifest_articles(path):
    if not path.is_file():
        raise ValueError("missing_manifest")
    articles = {}
    pmcids = set()
    for row in read_rows(path):
        pmid = pmid_string(row["pmid"])
        pmcid = row["pmcid"]
        if not PMCID.fullmatch(pmcid) or pmid in articles or pmcid in pmcids:
            raise ValueError("invalid_or_duplicate_manifest_identity")
        articles[pmid] = pmcid
        pmcids.add(pmcid)
    if not articles:
        raise ValueError("empty_manifest")
    return articles


def notice_date(citation):
    match = CITATION_DATE.search(citation)
    if match is None:
        return None
    year, month, day = match.groups()
    if month is None or month not in MONTHS:
        return year
    month_number = MONTHS[month]
    if day is None:
        return f"{year}-{month_number:02}"
    try:
        return date(int(year), month_number, int(day)).isoformat()
    except ValueError:
        return f"{year}-{month_number:02}"


def parse_batch(xml, requested, fetched_at):
    root = ET.fromstring(xml)
    if root.tag != "PubmedArticleSet" or root.find("ERROR") is not None:
        raise ValueError("invalid_pubmed_response")
    checked = {}
    for article in root:
        if article.tag == "PubmedArticle":
            record = article.find("MedlineCitation")
            pubtypes_path = "Article/PublicationTypeList/PublicationType"
        elif article.tag == "PubmedBookArticle":
            record = article.find("BookDocument")
            pubtypes_path = "PublicationType"
        else:
            raise ValueError("unexpected_pubmed_record")
        pmid = pmid_string(record.findtext("PMID"))
        if pmid not in requested or pmid in checked:
            raise ValueError("unexpected_pubmed_identity")
        links = []
        for link in record.findall("CommentsCorrectionsList/CommentsCorrections"):
            kind = NOTICE_TYPES.get(link.get("RefType"))
            if kind:
                ident = link.findtext("PMID")
                links.append(dict(kind=kind, noticePmid=pmid_string(ident) if ident else None,
                                  noticeDate=notice_date(link.findtext("RefSource", ""))))
        if ("Retracted Publication" in {entry.text for entry in record.findall(pubtypes_path)}
                and not any(entry["kind"] == "retracted" for entry in links)):
            links.append(dict(kind="retracted", noticePmid=None, noticeDate=None))
        checked[pmid] = links
    if checked.keys() != requested:
        raise ValueError("incomplete_pubmed_batch")
    return dict(fetchedAt=fetched_at, checked=checked)


def fetch_xml(pmids):
    params = urlencode(dict(db="pubmed", id=",".join(pmids), retmode="xml", tool="evimed-research-lab"))
    result = subprocess.run(
        ["curl", "--disable", "--silent", "--show-error", "--fail", "--compressed",
         "--connect-timeout", "8", "--max-time", "25", "--max-filesize", str(RESPONSE_LIMIT),
         f"{EFETCH}?{params}"],
        capture_output=True, timeout=27, check=False,
    )
    if result.returncode or len(result.stdout) > RESPONSE_LIMIT:
        raise ValueError(f"pubmed_transport_{result.returncode or 'oversize'}")
    return result.stdout


def write_notices(out, articles, batches):
    """Publish the JSONL and its coverage receipt from complete, cached batches."""
    out.mkdir(parents=True, exist_ok=True)
    rows = {}
    checked = set()
    fetch_times = []
    for batch in batches:
        fetched = batch["fetchedAt"]
        fetch_times.append(fetched)
        for pmid, links in batch["checked"].items():
            if pmid in checked or pmid not in articles:
                raise ValueError("invalid_cached_coverage")
            checked.add(pmid)
            for link in links:
                row = dict(pmid=pmid, pmcid=articles[pmid], **link, fetchedAt=fetched)
                rows[json_line(row)] = row
    if not fetch_times or checked != articles.keys():
        raise ValueError("incomplete_cached_coverage")
    path = out / "notices.jsonl"
    ordered = sorted(rows)
    digest = sha256()
    for line in ordered:
        digest.update(line)
    receipt = dict(sha256=digest.hexdigest(), checkedAt=max(fetch_times), checkedFrom=min(fetch_times),
                   pmcids=sorted(articles.values()))
    replace_bytes(path, ordered)
    replace_lines(path.with_suffix(".meta.json"), [receipt])
    counts = Counter(kind for _, kind in {(row["pmcid"], row["kind"]) for row in rows.values()})
    return {key: receipt[key] for key in ("sha256", "checkedAt", "checkedFrom")} | {
        "articles": len(checked), "notices": len(rows), **dict.fromkeys(NOTICE_TYPES.values(), 0), **counts}


def scan(manifest, cache, out):
    articles = manifest_articles(manifest)
    pmids = sorted(articles, key=int)
    cache.mkdir(parents=True, exist_ok=True)
    with (cache / "scan.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        # Reserve every attempt on disk before dispatch. After interruption, a
        # spent reservation stays spent even when the response was not saved.
        budget = cache / "requests.json"
        attempted = strict_json(budget.read_bytes()) if budget.exists() else 0
        batches = []
        for offset in range(0, len(pmids), BATCH_SIZE):
            batch = pmids[offset:offset + BATCH_SIZE]
            key = sha256(json_line(batch)).hexdigest()
            saved = cache / f"{key}.json"
            if saved.is_file():
                result = strict_json(saved.read_bytes())
                if result["checked"].keys() != set(batch):
                    raise ValueError("wrong_cached_batch_identity")
            else:
                for attempt in range(3):
                    if attempted >= REQUEST_LIMIT:
                        raise ValueError("pubmed_request_budget_exhausted")
                    attempted += 1
                    replace_lines(budget, [attempted])
                    time.sleep(0.4 + attempt)
                    try:
                        xml = fetch_xml(batch)
                        fetched = datetime.now(timezone.utc).isoformat(timespec="seconds")
                        result = parse_batch(xml, set(batch), fetched)
                    except (ET.ParseError, subprocess.TimeoutExpired, ValueError, AttributeError) as error:
                        if attempt == 2:
                            raise ValueError(f"pubmed_batch_failed_at_offset_{offset}") from error
                    else:
                        replace_lines(saved, [result])
                        break
            batches.append(result)
        return write_notices(out, articles, batches) | {"requestsReserved": attempted}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    print(json_line(scan(**vars(parser.parse_args()))).decode().rstrip())


if __name__ == "__main__":
    main()
