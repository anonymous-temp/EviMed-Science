"""Common source records, identity and serialization for the offline knowledge lab."""

from hashlib import sha256
from pathlib import Path
import os
import re
from tempfile import NamedTemporaryFile

from article import normalize
from extract import json_line, read_rows, strict_json, sync_directory

KINDS = ("method", "pitfall", "problem")
PROBLEM_PICO_FIELDS = ("population", "exposure", "intervention", "outcome")
# Reviewed complete (slug, rationale) pairs from the frozen archive. No inference
# about new prose, including cautions about when a method does not apply.
EXCLUDED = {tuple(pair) for pair in strict_json(Path(__file__).with_name("reviewed_exclusions.json").read_bytes())}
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


def stable_id(*parts):
    return sha256(json_line(parts)).hexdigest()


def _clean_structured(value):
    if not isinstance(value, str) or not value.strip():
        return None
    normalized = lexical(value)
    return None if not normalized or normalized == "unknown" else normalized


def problem_scope(row, item):
    """Structured question scope for open-problem merging; None when any required field is unknown."""
    card = row["card"]
    has_pico = "design" in item or any(key in item or key in card for key in PROBLEM_PICO_FIELDS)
    design = _clean_structured(item["design"] if "design" in item else card.get("design"))
    if design is None:
        return None
    if has_pico:
        population = _clean_structured(item["population"] if "population" in item else card.get("population"))
        outcome = _clean_structured(item["outcome"] if "outcome" in item else card.get("outcome"))
        if population is None or outcome is None:
            return None
        exposures = []
        for key in ("exposure", "intervention"):
            if key in item or key in card:
                raw = item[key] if key in item else card.get(key)
                if raw is not None and (not isinstance(raw, str) or (raw.strip() and _clean_structured(raw) is None)):
                    return None
                cleaned = _clean_structured(raw)
                if cleaned is not None:
                    exposures.append(cleaned)
        exposure_axis = tuple(sorted(set(exposures)))
        if not exposure_axis:
            return None
        return ("pico", population, exposure_axis, outcome, design)
    raw_topics = card.get("topics")
    if not isinstance(raw_topics, (list, tuple)) or not raw_topics:
        return None
    topics = []
    for topic in raw_topics:
        cleaned = _clean_structured(topic)
        if cleaned is None:
            return None
        topics.append(cleaned)
    return ("card", design, tuple(sorted(set(topics))))


def problem_key(raw, row, item, ordinal=0):
    statement = lexical(raw)
    scope = problem_scope(row, item)
    if scope is None:
        return (statement, ("unmerged", row["pmcid"], ordinal))
    return (statement, scope)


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


def suggestions(card):
    return sorted((entry for entry in card["tools"] if (entry["tool"], entry["why"]) not in EXCLUDED),
                  key=lambda entry: entry["tool"])


def card_items(rows):
    """Emit each source item once, including items from articles without tool suggestions."""
    for row in rows:
        card = row["card"]
        for item in card["methods"]:
            yield "method", item["name"], row, item
        for field in ("limitations", "pitfalls"):
            for item in card[field]:
                yield "pitfall", item["statement"], row, item
        for item in card["openProblems"]:
            yield "problem", item["statement"], row, item


def year_of(row):
    year = (row["pubdate"] or "")[:4]
    return int(year) if re.fullmatch(r"[1-9][0-9]{3}", year) else None


def evidence(row, item):
    return dict(pmcid=row["pmcid"], journal=row["journal"], year=year_of(row),
                design=row["card"]["design"], quote=item["quote"], section=item.get("section"),
                background=item.get("background"), suggested_tools=suggestions(row["card"]),
                **({"card_section": item["card_section"]} if "card_section" in item else {}))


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
