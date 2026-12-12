"""PT categories: which reaction terms are adverse reactions and which are not.

FAERS reaction fields hold more than adverse reactions: product problems,
medication errors, off-label use, "drug ineffective", seriousness outcomes
such as death, and the course of the disease the drug treats. Against an
all-FAERS background the disproportionality rule flags many of them (a count
of 456 "death" reports for darolutamide is not a safety signal for
darolutamide), and handed to the narrative as focus ADRs they read as findings.

``data/pt_categories.json`` is the closed, editable table of exact PT strings
(lower case) that are not reactions, by category; every PT it does not list is
``reaction`` (principle 5: a lookup in data, never a pattern over language).
It decides two things only: a listed PT is skipped when the automatic panel is
filled (and named in the report), and a listed PT's row is never a *clinical*
signal. A term the person asked for is always computed and shown.
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

PT_CATEGORIES_PATH = Path(__file__).resolve().parents[1] / "data" / "pt_categories.json"

REACTION = "reaction"
NON_REACTION_CATEGORIES = (
    "product_issue",
    "medication_error",
    "use_issue",
    "lack_of_efficacy",
    "outcome",
    "disease_course",
)
CATEGORIES = (REACTION, *NON_REACTION_CATEGORIES)

#: How a report names each category.
CATEGORY_LABELS_ZH = {
    "reaction": "反应",
    "product_issue": "产品问题",
    "medication_error": "用药错误",
    "use_issue": "使用情形",
    "lack_of_efficacy": "疗效不佳",
    "outcome": "结局",
    "disease_course": "疾病进程",
}


def _key(pt: str) -> str:
    return " ".join((pt or "").casefold().split())


@lru_cache(maxsize=1)
def load_pt_categories() -> dict[str, str]:
    """The shipped table; a missing or malformed file fails loudly at first use."""
    document = json.loads(PT_CATEGORIES_PATH.read_text(encoding="utf-8"))
    terms = document.get("terms")
    if not isinstance(terms, dict):
        raise ValueError("pt_categories.json: 'terms' must be an object")
    table: dict[str, str] = {}
    for term, category in terms.items():
        if category not in NON_REACTION_CATEGORIES:
            raise ValueError(f"pt_categories.json: {term!r} has unknown category {category!r}")
        table[_key(term)] = category
    return table


def pt_category(pt: str) -> str:
    """The category of one PT; anything the table does not list is a reaction."""
    return load_pt_categories().get(_key(pt), REACTION)


def is_non_adr(term: str) -> bool:
    return pt_category(term) != REACTION


#: Every PT the table lists (kept for callers that enumerate it).
NON_ADR_PTS: frozenset[str] = frozenset(load_pt_categories())
