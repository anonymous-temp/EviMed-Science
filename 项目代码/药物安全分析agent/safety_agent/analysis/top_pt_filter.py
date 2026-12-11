"""Reaction terms that are not adverse reactions, kept out of the automatic panel.

The automatic panel takes the drug's most frequent PTs. Most of them, for most
drugs, are not toxicity: product-use and medication-error terms, "drug
ineffective", the disease's own progression and the outcome "death". Scored
as signals and handed to the narrative as focus ADRs they read as findings.

The list is a closed vocabulary of MedDRA PTs (principle 5: a closed list, not
a pattern over language). A term the person asked for is never filtered: the
list applies to the automatic panel only, and the report names every term it
removed.
"""

from __future__ import annotations

NON_ADR_PTS: frozenset[str] = frozenset({
    # product use / medication errors
    "off label use",
    "product use in unapproved indication",
    "product use issue",
    "intentional product misuse",
    "intentional product use issue",
    "incorrect dose administered",
    "inappropriate schedule of product administration",
    "wrong technique in product usage process",
    "product dose omission issue",
    "dose omission",
    "drug dose omission",
    "medication error",
    "incorrect route of product administration",
    "product administration error",
    "no adverse event",
    # efficacy / indication
    "drug ineffective",
    "drug ineffective for unapproved indication",
    "therapeutic response decreased",
    "treatment failure",
    "therapy non-responder",
    "condition aggravated",
    "disease progression",
    "malignant neoplasm progression",
    "underlying disease",
    # outcome, not an event
    "death",
})


def is_non_adr(term: str) -> bool:
    return " ".join(term.split()).casefold() in NON_ADR_PTS
