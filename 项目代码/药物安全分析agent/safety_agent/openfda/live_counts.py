"""Live openFDA counting that every live entry point shares.

The pipeline's signal step and the lightweight ``/signals`` endpoint used to
count the 2x2 cells separately; one of them forgot the ``.exact`` reaction
field and the two entry points disagreed on the same drug and PT (pain for
darolutamide: a=728 tokenized, a=160 exact). Both now call
:func:`count_reaction`, which is the only place a live reaction count is
composed, so the joint count, the event total and the trace URLs always use
the same field.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from urllib.parse import quote

from .queries import (
    DRUG_FIELD_UNION,
    LiveDrugScope,
    indication_clause,
    reaction_clause,
)

#: ``count(search) -> total``; a valid empty answer (openFDA 404) must already
#: be mapped to 0 by the caller's function.
CountFn = Callable[["str | None"], Awaitable[int]]


@dataclass(frozen=True)
class LiveReactionCounts:
    joint: int
    event_total: int
    joint_search: str
    event_search: str


def reaction_searches(
    drug_search: str, reaction: str, background_search: str | None
) -> tuple[str, str]:
    """(joint search, event-total search) for one PT.

    ``.exact`` on purpose, matching how the top-PT candidates are counted:
    tokenized, "pain" also matches "back pain" and "chest pain".
    """
    clause = reaction_clause(reaction, exact=True)
    joint = f"({drug_search}) AND ({clause})"
    event = f"({clause}) AND ({background_search})" if background_search else clause
    return joint, event


async def count_reaction(
    count: CountFn,
    drug_search: str,
    reaction: str,
    background_search: str | None,
) -> LiveReactionCounts:
    """Joint and event counts of one PT; the drug and grand totals come from the caller."""
    joint_search, event_search = reaction_searches(drug_search, reaction, background_search)
    joint, event_total = await asyncio.gather(count(joint_search), count(event_search))
    return LiveReactionCounts(joint, event_total, joint_search, event_search)


def event_url(base_url: str, search: str | None) -> str:
    base = f"{base_url.rstrip('/')}/drug/event.json?limit=1"
    return base if not search else base + "&search=" + quote(search)


# -- exposure coverage -----------------------------------------------------------


@dataclass(frozen=True)
class DrugCoverage:
    """Reports each name field caught, and their union (the exposure set)."""

    fields: dict[str, int] = field(default_factory=dict)
    union: int = 0

    def as_dict(self) -> dict:
        shares = {
            name: (round(count / self.union, 4) if self.union else None)
            for name, count in self.fields.items()
        }
        return {"fields": dict(self.fields), "union": self.union, "share_of_union": shares}


async def drug_coverage(count: CountFn, scope: LiveDrugScope) -> DrugCoverage:
    """Per-field and union report counts under the scope's role/route/date filters."""
    searches = scope.coverage_searches()
    totals = {name: await count(search) for name, search in searches.items()}
    union = totals.pop(DRUG_FIELD_UNION, 0)
    return DrugCoverage(fields=totals, union=union)


# -- same-indication stratum -------------------------------------------------------


@dataclass(frozen=True)
class IndicationStratum:
    """Drug set and background both restricted to reports listing one indication."""

    indication: str
    drug_search: str
    background_search: str
    drug_total: int
    grand_total: int

    def as_dict(self) -> dict:
        return {
            "indication": self.indication,
            "drug_total": self.drug_total,
            "grand_total": self.grand_total,
            "basis": "report-level: some drug entry in the report lists this indication",
        }


async def indication_stratum(
    count: CountFn,
    drug_search: str,
    indication: str,
    background_window_search: str | None,
) -> IndicationStratum:
    clause = indication_clause(indication)
    stratum_drug = f"({drug_search}) AND ({clause})"
    stratum_background = (
        f"({clause}) AND ({background_window_search})" if background_window_search else clause
    )
    return IndicationStratum(
        indication=indication,
        drug_search=stratum_drug,
        background_search=stratum_background,
        drug_total=await count(stratum_drug),
        grand_total=await count(stratum_background),
    )
