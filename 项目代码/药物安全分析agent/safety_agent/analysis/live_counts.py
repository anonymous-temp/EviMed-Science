"""One report set for the four cells of a live 2x2 table.

A signal row compares reports that carry the target drug **in the study
window** with every other report **in the background window**. The
background window contains the study window, so the target drug's own reports
that fall outside the study window are in the background counts but belong to
neither side of the comparison: left in, they land in the "other drugs"
cells and deflate the ratio (round-2 finding W2-6 / D1-1).

The report set is therefore ``U = exposed ∪ comparators`` with

    exposed     = reports with the drug in the study window
    comparators = reports in the background window without the drug

and every cell is counted over ``U``. openFDA cannot express "without the
drug", so the comparator counts are the background counts minus the drug's own
background counts:

    N      = N_background - drug_background + drug_study
    event  = event_background - (drug & event)_background + (drug & event)_study

When the two windows are the same the correction is zero and no extra query is
sent. The standalone service and the full pipeline both build their live rows
here, so the two cannot disagree about the universe.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass

from safety_agent.signals import ContingencyTable2x2, build_table_from_counts

Count = Callable[[str | None], Awaitable[int]]


@dataclass(frozen=True)
class LiveUniverse:
    """The counts shared by every row of one live run."""

    drug_search: str  # the exposed reports: target drug, role, route, study window
    drug_total: int  # exposed reports
    background_search: str | None  # receivedate clause of the background window; None = all FAERS
    grand_total: int  # every report in the background window
    background_drug_search: str | None  # the same drug predicate over the background window;
    #                                     None when the two windows are the same
    background_drug_total: int  # reports with the drug in the background window

    @property
    def windows_differ(self) -> bool:
        return self.background_drug_search is not None

    @property
    def n(self) -> int:
        """Size of the report set U the table is built over."""
        return self.grand_total - self.background_drug_total + self.drug_total

    def event_search(self, reaction_clause: str) -> str:
        """Reports with the reaction in the background window."""
        if self.background_search:
            return f"({reaction_clause}) AND ({self.background_search})"
        return reaction_clause

    async def table(
        self, count: Count, reaction_clause: str
    ) -> tuple[ContingencyTable2x2 | None, int]:
        """The 2x2 table over U for one reaction clause, and the raw event count.

        The table is None when the reaction matched no report in the background
        window at all (not a MedDRA PT as spelled): a row there would be
        zero-cell-corrected into ROR = d/b, which reads as an enormous signal.
        """
        joint = await count(f"({self.drug_search}) AND ({reaction_clause})")
        event_background = await count(self.event_search(reaction_clause))
        if event_background == 0:
            return None, 0
        if not self.windows_differ:
            event_total = event_background
        else:
            drug_event_background = await count(
                f"({self.background_drug_search}) AND ({reaction_clause})"
            )
            event_total = event_background - drug_event_background + joint
        return build_table_from_counts(joint, self.drug_total, event_total, self.n), event_background


async def build_live_universe(
    count: Count,
    *,
    drug_search: str,
    drug_total: int,
    background_search: str | None,
    background_drug_search: str | None,
) -> LiveUniverse:
    """Count the run-wide cells once: N, and the drug's own background reports."""
    grand_total = await count(background_search)
    if background_drug_search is None:
        background_drug_total = drug_total
    else:
        background_drug_total = await count(background_drug_search)
    return LiveUniverse(
        drug_search=drug_search,
        drug_total=drug_total,
        background_search=background_search,
        grand_total=grand_total,
        background_drug_search=background_drug_search,
        background_drug_total=background_drug_total,
    )
