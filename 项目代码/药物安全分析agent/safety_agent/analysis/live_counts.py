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

Same-indication stratum (optional, only when a caller names an indication):
``U_I = U ∩ I`` where ``I`` is the report-level indication clause. Every
search of the stratum, its grand total included, ANDs ``I`` in, so no cell or
margin of the stratum comes from the unrestricted universe. The stratum is a
subset of ``U`` by construction, which gives deterministic consistency checks:
each stratum margin and cell count is at most its main counterpart. A stratum
that breaks them (live counts drifting between queries, a release change
mid-run) is reported as inconsistent and dropped, never clamped.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, Literal

from safety_agent.signals import ContingencyTable2x2, build_table_from_counts

Count = Callable[[str | None], Awaitable[int]]


async def gather_all(*awaitables: Awaitable[Any]) -> list[Any]:
    """``asyncio.gather`` that cancels its siblings when one fails.

    Plain ``gather`` leaves the other requests running after the first error,
    still spending openFDA quota for an answer nobody will read. The first
    exception is raised once every sibling has stopped.
    """
    tasks = [asyncio.ensure_future(item) for item in awaitables]
    try:
        return list(await asyncio.gather(*tasks))
    except BaseException:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        raise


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
        # The two (three, when the windows differ) counts are independent reads: one
        # round trip instead of two or three. A reaction with no report at all makes
        # the third count wasted, which is the rare case.
        requests = [
            count(f"({self.drug_search}) AND ({reaction_clause})"),
            count(self.event_search(reaction_clause)),
        ]
        if self.windows_differ:
            requests.append(count(f"({self.background_drug_search}) AND ({reaction_clause})"))
        joint, event_background, *drug_event = await gather_all(*requests)
        if event_background == 0:
            return None, 0
        if not self.windows_differ:
            event_total = event_background
        else:
            event_total = event_background - drug_event[0] + joint
        return build_table_from_counts(joint, self.drug_total, event_total, self.n), event_background

    async def within(self, count: Count, clause: str) -> "LiveUniverse":
        """This universe restricted to reports matching ``clause`` (``U ∩ I``).

        The drug set, the background, the drug's own background reports and
        therefore N all carry the clause; with no background window the
        stratum's background is the clause itself, never all of FAERS.
        """

        def restrict(search: str) -> str:
            return f"({search}) AND ({clause})"

        drug_search = restrict(self.drug_search)
        return await build_live_universe(
            count,
            drug_search=drug_search,
            drug_total=await count(drug_search),
            background_search=(
                restrict(self.background_search) if self.background_search else clause
            ),
            background_drug_search=(
                restrict(self.background_drug_search) if self.background_drug_search else None
            ),
        )


def stratum_scope_problems(main: LiveUniverse, stratum: LiveUniverse) -> list[str]:
    """Why ``stratum`` cannot be a subset of ``main``; empty when it can.

    ``U_I ⊆ U`` and, inside each, the study-window drug reports are a subset of
    the background-window drug reports, which are a subset of the background.
    """
    problems = [
        f"{name}: stratum {getattr(stratum, name)} > main {getattr(main, name)}"
        for name in ("drug_total", "grand_total", "background_drug_total", "n")
        if getattr(stratum, name) > getattr(main, name)
    ]
    if stratum.background_drug_total < stratum.drug_total:
        problems.append(
            f"background drug reports {stratum.background_drug_total} < study-window drug reports"
            f" {stratum.drug_total}"
        )
    if stratum.grand_total < stratum.background_drug_total:
        problems.append(
            f"background {stratum.grand_total} < background drug reports {stratum.background_drug_total}"
        )
    return problems


StratumRowStatus = Literal["ok", "not_estimable", "inconsistent"]


@dataclass(frozen=True)
class StratumRow:
    """One PT's table inside a stratum, or why there is none."""

    status: StratumRowStatus
    table: ContingencyTable2x2 | None = None
    reason: str = ""


async def stratum_row(
    count: Count,
    stratum: LiveUniverse,
    reaction_clause: str,
    main_table: ContingencyTable2x2,
) -> StratumRow:
    """The PT's 2x2 over ``U_I``, checked against the same PT's table over ``U``.

    Not estimable when no report in the stratum carries the PT (a = c = 0: any
    ratio would be the continuity correction talking). Inconsistent when a
    stratum count exceeds its counterpart over ``U`` or the four counts do not
    form a table.
    """
    try:
        table, _ = await stratum.table(count, reaction_clause)
    except ValueError as error:  # build_table_from_counts refuses impossible counts
        return StratumRow("inconsistent", reason=str(error))
    if table is None or table.a + table.c == 0:
        return StratumRow(
            "not_estimable", reason="no report in the indication stratum carries this PT"
        )
    exceeded = [
        name
        for name, stratum_value, main_value in (
            ("a", table.a, main_table.a),
            ("a+b", table.a + table.b, main_table.a + main_table.b),
            ("a+c", table.a + table.c, main_table.a + main_table.c),
            ("N", table.n, main_table.n),
        )
        if stratum_value > main_value
    ]
    if exceeded:
        return StratumRow(
            "inconsistent",
            reason="stratum count exceeds the main analysis: " + ", ".join(exceeded),
        )
    return StratumRow("ok", table=table)


async def build_live_universe(
    count: Count,
    *,
    drug_search: str,
    drug_total: int,
    background_search: str | None,
    background_drug_search: str | None,
    grand_total: int | None = None,
) -> LiveUniverse:
    """Count the run-wide cells once: N, and the drug's own background reports.

    The two counts are independent and read together; a caller that already
    holds the background total passes it as ``grand_total``.
    """
    if background_drug_search is None:
        if grand_total is None:
            grand_total = await count(background_search)
        background_drug_total = drug_total
    elif grand_total is None:
        grand_total, background_drug_total = await gather_all(
            count(background_search), count(background_drug_search)
        )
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
