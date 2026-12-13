"""Common source records, identity and serialization for the offline knowledge lab."""

from hashlib import sha256
from pathlib import Path
import os
import re
from tempfile import NamedTemporaryFile

from article import normalize
from extract import json_line, read_rows, sync_directory

KINDS = ("method", "pitfall", "problem")
UNTAGGED = "_untagged"
PMCID = re.compile(r"PMC[0-9]+")
# A minus sign, decimals, grouping commas and exponents are part of the number.
NUMBER = re.compile(r"[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?")
SPELLINGS = {
    "metaanalysis": "meta analysis", "metaanalyses": "meta analysis",
    "randomised": "randomized",
    "standardised": "standardized", "modelling": "modeling",
}
# Keep plural stripping closed so singular technical terms such as odds and bias survive.
PLURALS = {"models": "model", "tests": "test", "estimators": "estimator",
           "ratios": "ratio", "scores": "score", "analyses": "analysis",
           "weights": "weight", "trials": "trial", "studies": "study",
           "effects": "effect", "methods": "method", "regressions": "regression"}


def lexical(text):
    original = normalize(text).casefold()
    # Normalize textual punctuation while keeping signs, numeric punctuation and symbols.
    # A hyphen between letters is a word separator; elsewhere it can change the meaning.
    text = re.sub(r"(?<=[^\W\d_])[-_](?=[^\W\d_])", " ", original)
    text = " ".join(text.strip(" \t.!?;:\"'").split())
    tokens = text.split()
    for index, token in enumerate(tokens):
        spelling = SPELLINGS.get(token, token)
        tokens[index] = PLURALS.get(spelling, spelling)
    return " ".join(tokens) or original


def numbers(text):
    return set(NUMBER.findall(normalize(text)))


def numbers_supported(summary, quotes):
    missing = numbers(summary)
    for quote in quotes:
        if not missing:
            break
        missing.difference_update(numbers(quote))
    return not missing


def tool_key(tool):
    return tool if tool is not None else UNTAGGED


def stable_id(*parts):
    return sha256(json_line(parts)).hexdigest()


def records(path):
    cards = {}
    for row in read_rows(path):
        if row["status"] != "ok" or not row["card"]:
            continue
        pmcid = row["pmcid"]
        if not PMCID.fullmatch(pmcid):
            raise ValueError("invalid_pmcid")
        if pmcid in cards and cards[pmcid] != row:
            raise ValueError("conflicting_verified_cards")
        cards[pmcid] = row
    if not cards:
        raise ValueError("zero_cards")
    return [cards[key] for key in sorted(cards)]


def card_items(rows):
    """Yield (kind, tool, text, source row, source item) for condensation and aliases."""
    for row in rows:
        card = row["card"]
        tools = tuple(sorted(entry["tool"] for entry in card["tools"]))
        for tool in tools:
            for item in card["methods"]:
                yield "method", tool, item["name"], row, item
            for field in ("limitations", "pitfalls"):
                for item in card[field]:
                    yield "pitfall", tool, item["statement"], row, item
        for tool in tools or (None,):
            for item in card["openProblems"]:
                yield "problem", tool, item["statement"], row, item


def year_of(row):
    year = (row["pubdate"] or "")[:4]
    return int(year) if re.fullmatch(r"[1-9][0-9]{3}", year) else None


def evidence(row, item):
    return dict(pmcid=row["pmcid"], journal=row["journal"], year=year_of(row),
                design=row["card"]["design"], quote=item["quote"], section=item.get("section"))


def by_support(groups):
    return [{"text": name, "support": len(families)}
            for name, families in sorted(groups.items(), key=lambda pair: (-len(pair[1]), pair[0]))]


def replace_lines(path, rows):
    replace_bytes(path, map(json_line, rows))


def replace_bytes(path, chunks):
    """Publish a complete file; a failed rebuild leaves the preceding version readable."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, prefix=f".{path.name}.", delete=False) as stream:
        temp = Path(stream.name)
        try:
            for chunk in chunks:
                stream.write(chunk)
            stream.flush()
            os.fsync(stream.fileno())
            stream.close()
            temp.replace(path)
            sync_directory(path.parent)
        finally:
            temp.unlink(missing_ok=True)
