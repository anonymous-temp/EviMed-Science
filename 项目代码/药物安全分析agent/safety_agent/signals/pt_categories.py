"""PT categories: which reaction PTs are clinical reactions and which are not.

FAERS reaction fields hold more than adverse reactions: product problems,
medication errors, off-label use, "drug ineffective", seriousness outcomes
such as death, and the course of the disease the drug treats. Against an
all-FAERS background the disproportionality rule flags nearly all of them
(a count of 456 "death" reports for darolutamide is not a safety signal for
darolutamide). ``data/pt_categories.json`` is the closed, editable table of
exact PT strings (lower case) that are not reactions; every PT not in it is
``reaction``. This is a lookup in data, never a rule over language.
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

from safety_agent.core.logging import get_logger

logger = get_logger(__name__)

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

#: How the report names each category.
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


def is_reaction(pt: str) -> bool:
    return pt_category(pt) == REACTION
