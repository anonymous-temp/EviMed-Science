"""The study design of a retrieved record: closed rules first, the judge for what they leave open.

A record's publication types (PubMed) or design field (the internal index) name its design when
they name one of a closed vocabulary; that is decided at parse time and is code. What is left
open goes to the design judge (site J19), and the judge is asked once, here, for the records
that stay in the evidence set after de-duplication and the relevance screen - not one record at
a time inside a parse loop and not for a record about to be dropped.

``settle`` is the one place a verdict becomes a design: the judge's label if it gave a closed
one, else the MeSH check-tag rule (PubMed only), else "Other". The design is never read off words
of the title or abstract.
"""
from __future__ import annotations

import logging
import threading
from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Optional, Sequence

from config.settings import settings
from services.judge_pool import run_judge_calls

try:
    from evimed_judge import ask as judge_ask
except ImportError:
    def judge_ask(*args, **kwargs):
        return None

logger = logging.getLogger(__name__)

JUDGE_SITE = "J19"
#: The judge's closed labels and the design each one stands for.
LABELS: Dict[str, str] = {
    "RCT": "RCT", "meta-analysis": "Meta-analysis", "review": "Review",
    "case-report": "Case Report", "observational": "Cohort", "other": "Other",
}
CLINICAL_DESIGNS = frozenset({
    "RCT", "Cohort", "Case-Control", "Meta-analysis", "Systematic Review",
    "Clinical Trial", "Clinical Study", "Cross-sectional", "Comparative Study",
    "Quasi-experimental",
})


@dataclass(frozen=True)
class DesignRequest:
    """What a parsed record still needs from the judge, kept with the record until it is asked."""

    payload: dict
    #: PubMed: the MeSH check tags name animals without humans, so a judge that says nothing leaves "Animal Study".
    animal_only: bool = False
    #: The internal index states ``is_clinical`` itself; the design then does not decide it.
    clinical_given: Optional[bool] = None


def _labelled(verdict: Any) -> Optional[str]:
    """The design a verdict names, when it names one of the closed labels."""
    if isinstance(verdict, dict):
        label = verdict.get("studyType")
        if isinstance(label, str) and label in LABELS:
            return LABELS[label]
    return None


def settle(verdict: Any, *, animal_only: bool = False) -> str:
    """The design for a judge verdict (None when it gave none)."""
    return _labelled(verdict) or ("Animal Study" if animal_only else "Other")


def resolve_designs(
    records: Sequence[Any],
    *,
    workers: Optional[int] = None,
    cancel: Optional[threading.Event] = None,
    ask: Optional[Callable[[str, dict], Any]] = None,
) -> List[Dict[str, str]]:
    """Ask the judge for every record that still waits for it; set its design and ``is_clinical``.

    Returns the records whose design was settled without a judge verdict, each ``{"id", "reason"}``
    (``no_verdict``: the judge was unavailable or not sure; ``error:<Name>``: the call failed after
    its bounded retries; ``cancelled``: the job was being stopped). Their design is the fallback
    ("Other" / "Animal Study") and the failure of one never touches another.
    """
    pending = [(index, record) for index, record in enumerate(records) if record._design_request is not None]
    if not pending:
        return []
    outcomes = run_judge_calls(
        ask or judge_ask,
        [(index, JUDGE_SITE, record._design_request.payload) for index, record in pending],
        workers=workers or settings.LLM_MAX_CONCURRENT,
        cancel=cancel,
    )
    unjudged: List[Dict[str, str]] = []
    for index, record in pending:
        request, outcome = record._design_request, outcomes[index]
        record.study_design = settle(outcome.verdict, animal_only=request.animal_only)
        record.is_clinical = (
            request.clinical_given if request.clinical_given is not None
            else record.study_design in CLINICAL_DESIGNS
        )
        record._design_request = None
        if outcome.failure or _labelled(outcome.verdict) is None:
            unjudged.append({"id": record.id, "reason": outcome.failure or "no_verdict"})
    if unjudged:
        logger.info("[研究设计] %d/%d 篇未取得判定，设计记为未知/回退值", len(unjudged), len(pending))
    return unjudged
