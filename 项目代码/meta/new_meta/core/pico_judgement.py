"""Whether a study's population and intervention are the protocol's.

That a trial enrolled the review's population, or tests the review's intervention, is a
clinical judgement across languages, abbreviations, drug classes and combinations. The
extraction model makes it while it reads the paper, with the protocol's Population and
Intervention in front of it, and records it on the study (``population_match``,
``intervention_match``: match / mismatch / uncertain, with the passage that supports it).
Code does what code can do and nothing else: it checks that the quoted passage occurs in
the paper (``verify_judgements``), and it counts every study in each state so that none is
left out of a pool without being listed with its reason. No population or intervention
text is compared with another here, by word list, synonym table or edit distance.

States: ``match``, ``uncertain``, ``mismatch`` (a mismatch whose passage occurs in the
paper), ``unverified_mismatch`` (a mismatch whose passage is not in the paper: it is
reported and does not move the study), ``unjudged`` (no judgement - a study extracted
before the fields existed, or an answer left empty). Only ``mismatch`` moves a study out
of the direct evidence; ``unjudged`` and ``unverified_mismatch`` are listed, never acted on.
"""
from __future__ import annotations

from collections.abc import Callable
from typing import Any

DIMENSIONS = ("population", "intervention")

MATCH = "match"
UNCERTAIN = "uncertain"
MISMATCH = "mismatch"
UNVERIFIED_MISMATCH = "unverified_mismatch"
UNJUDGED = "unjudged"


def judgement_state(characteristics: Any, dimension: str) -> str:
    """The state of one dimension of one study (see the module docstring)."""
    if dimension not in DIMENSIONS:
        raise ValueError(f"unknown dimension {dimension!r}")
    status = str(getattr(characteristics, f"{dimension}_match", "") or "").strip().lower()
    if status == MISMATCH:
        verified = getattr(characteristics, f"{dimension}_match_verified", None)
        return MISMATCH if verified is True else UNVERIFIED_MISMATCH
    if status in (MATCH, UNCERTAIN):
        return status
    return UNJUDGED


def verify_judgements(characteristics: Any, paper_text: str, find_quote: Callable[[str, str], tuple[int, str]]) -> None:
    """Record whether each quoted passage occurs in the paper (``<dimension>_match_verified``)."""
    for dimension in DIMENSIONS:
        if not getattr(characteristics, f"{dimension}_match", ""):
            continue
        quote = str(getattr(characteristics, f"{dimension}_match_quote", "") or "").strip()
        verified = False
        if quote:
            position, _ = find_quote(str(paper_text or ""), quote)
            verified = position >= 0
        setattr(characteristics, f"{dimension}_match_verified", verified)


def judgement_summary(studies: list[Any], *, label: Callable[[Any], str]) -> dict[str, Any]:
    """Every study in each state, per dimension, with its label, and the counts.

    ``studies`` are the ones the gate looked at; ``label`` names one for a reader. The result
    is what the gate stores and the run reports, so a study that is not moved, or is moved,
    or could not be judged is always visible and always counted.
    """
    summary: dict[str, Any] = {"studies": len(studies)}
    for dimension in DIMENSIONS:
        states: dict[str, list[str]] = {
            MATCH: [], UNCERTAIN: [], MISMATCH: [], UNVERIFIED_MISMATCH: [], UNJUDGED: [],
        }
        for study in studies:
            states[judgement_state(study.characteristics, dimension)].append(label(study))
        summary[dimension] = {
            "counts": {state: len(items) for state, items in states.items()},
            "studies": {state: items for state, items in states.items() if items and state != MATCH},
        }
    return summary


def judgement_warnings(summary: dict[str, Any]) -> list[str]:
    """One plain sentence per state that needs a reader's eye (unjudged, unverified mismatch, moved)."""
    sentences: list[str] = []
    for dimension in DIMENSIONS:
        block = summary.get(dimension) or {}
        studies = block.get("studies") or {}
        for state, text in (
            (MISMATCH, "were moved out of the direct evidence because the extraction model judged their {d} "
                       "not to be the protocol's, with a quoted passage found in the paper"),
            (UNVERIFIED_MISMATCH, "were judged a {d} mismatch but the quoted passage is not in the paper; "
                                  "they were not moved"),
            (UNJUDGED, "carry no {d} judgement (extracted before it existed); they were not moved"),
        ):
            names = studies.get(state) or []
            if names:
                sentences.append(f"{len(names)} stud{'y' if len(names) == 1 else 'ies'} ({', '.join(names)}) "
                                 + text.format(d=dimension))
    return sentences
